#!/usr/bin/env bash
# Set up and tear down disposable agnt Pro dev licenses on dev machines.
#
#   scripts/dev-license.sh setup    [--fleet] [--force] [--forever] [host...]
#   scripts/dev-license.sh teardown [--fleet] [host...]
#   scripts/dev-license.sh status   [--fleet] [host...]
#
# No host means this machine only. --fleet adds $AGNT_DEV_HOSTS (default:
# "build3 beagle-ab"). Hosts are reached with ssh in batch mode.
#
# Dev licenses are signed with the dev key committed in
# scripts/dev-license/dev-signing-key.b32. It is not a secret: only dev builds
# (make build / make install-local, tag agntdev) trust it. Release builds
# refuse dev licenses (internal/license TestReleaseBuildRejectsDevLicense).
#
# --forever issues a license that runs to the dev key's limit (2099-12-31)
# instead of AGNT_DEV_LICENSE_DAYS (default 90).
#
# setup never replaces a real (non-dev) license unless --force is given;
# teardown removes only dev licenses.
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
key_file="$here/dev-license/dev-signing-key.b32"
days=${AGNT_DEV_LICENSE_DAYS:-90}

usage() { sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }

[ $# -ge 1 ] || usage
cmd=$1; shift
force=0
hosts=()
include_local=1
for a in "$@"; do
	case "$a" in
	--fleet) read -r -a fleet <<<"${AGNT_DEV_HOSTS:-build3 beagle-ab}"; hosts+=("${fleet[@]}") ;;
	--force) force=1 ;;
	--forever) days=$(( ($(date -u -d 2099-12-31 +%s) - $(date -u +%s)) / 86400 )) ;;
	-h | --help) usage ;;
	-*) echo "unknown flag: $a" >&2; usage ;;
	*) hosts+=("$a") ;;
	esac
done

# on HOST CMD: run a shell command on a host ("local" = here), with
# ~/.local/bin on PATH, where make install-local puts agnt.
on() {
	local host=$1; shift
	if [ "$host" = local ]; then
		PATH="$HOME/.local/bin:$PATH" bash -c "$*"
	else
		ssh -o BatchMode=yes -o ConnectTimeout=10 "$host" "PATH=\$HOME/.local/bin:\$PATH; $*"
	fi
}

# kind HOST: prints none | dev | other | invalid for the installed license.
kind() {
	local out
	out=$(on "$1" 'agnt license status' 2>&1) || { echo "unreachable"; return; }
	case "$out" in
	*"No license installed"*) echo none ;;
	*"INVALID"*) echo invalid ;;
	*"Signed by:    the dev key"*) echo dev ;;
	*) echo other ;;
	esac
}

# dev_build HOST: captures first, then matches. Piping into grep -q under
# pipefail fails at random when grep exits before agnt finishes writing.
dev_build() {
	local out
	out=$(on "$1" 'agnt license status' 2>/dev/null) || return 1
	[[ "$out" == "Dev build:"* ]]
}

targets=()
[ "$include_local" = 1 ] && targets+=(local)
targets+=("${hosts[@]}")

rc=0
case "$cmd" in
setup)
	[ -r "$key_file" ] || { echo "missing $key_file" >&2; exit 1; }
	blob=$(AGNT_LICENSE_SIGNING_KEY="$(cat "$key_file")" PATH="$HOME/.local/bin:$PATH" \
		agnt license issue --email dev@agnt.local --plan dev --days "$days")
	for h in "${targets[@]}"; do
		k=$(kind "$h")
		if [ "$k" = unreachable ]; then echo "$h: unreachable or agnt missing"; rc=1; continue; fi
		if ! dev_build "$h"; then
			echo "$h: runs a release build of agnt, which refuses dev licenses. Run 'make install-local' there first."
			rc=1; continue
		fi
		if [ "$k" = other ] && [ "$force" = 0 ]; then
			echo "$h: has a real license installed; left alone (use --force to replace it)"
			continue
		fi
		if printf '%s\n' "$blob" | on "$h" 'agnt activate --replace - >/dev/null'; then
			echo "$h: dev license installed, $days days"
		else
			echo "$h: activation failed"; rc=1
		fi
	done
	;;
teardown)
	for h in "${targets[@]}"; do
		k=$(kind "$h")
		case "$k" in
		dev) on "$h" 'agnt license deactivate >/dev/null' && echo "$h: dev license removed" || { echo "$h: deactivate failed"; rc=1; } ;;
		none) echo "$h: no license" ;;
		unreachable) echo "$h: unreachable or agnt missing"; rc=1 ;;
		*) echo "$h: not a dev license ($k); left alone" ;;
		esac
	done
	;;
status)
	for h in "${targets[@]}"; do
		echo "== $h"
		on "$h" 'agnt license status' 2>&1 | sed 's/^/  /' || { echo "  unreachable or agnt missing"; rc=1; }
	done
	;;
*) usage ;;
esac
exit $rc
