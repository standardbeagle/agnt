#!/bin/sh
# Runs a command with a Chrome the real-browser tests can find.
#
#   scripts/with-chrome.sh go test -tags=chromee2e ./internal/daemon/
#
# Those tests start the browser through PATH and skip when it has none, so on a
# machine whose only browser is Playwright's a run was green with every browser
# test skipped. This uses the browser on PATH, else Playwright's newest
# Chromium, and fails when there is neither. SKIP_BROWSER_TESTS still skips.
set -eu

[ "$#" -gt 0 ] || { echo "usage: $0 <command> [args...]" >&2; exit 2; }
[ -z "${SKIP_BROWSER_TESTS:-}" ] || exec "$@"

for name in google-chrome google-chrome-stable chromium chromium-browser; do
	if command -v "$name" >/dev/null 2>&1; then exec "$@"; fi
done

newest=''
newest_revision=-1
for chrome in "${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}"/chromium-*/chrome-linux*/chrome \
	"${PLAYWRIGHT_BROWSERS_PATH:-$HOME/Library/Caches/ms-playwright}"/chromium-*/chrome-mac*/*.app/Contents/MacOS/*; do
	[ -x "$chrome" ] || continue
	revision=${chrome##*/chromium-}
	revision=${revision%%/*}
	case $revision in '' | *[!0-9]*) continue ;; esac
	if [ "$revision" -gt "$newest_revision" ]; then
		newest=$chrome
		newest_revision=$revision
	fi
done
if [ -z "$newest" ]; then
	echo "$0: no Chrome or Chromium on PATH and none from Playwright: the browser tests would all skip." >&2
	echo "Install one (npx playwright install chromium), or set SKIP_BROWSER_TESTS=1 to skip them on purpose." >&2
	exit 1
fi

# A wrapper, not a link: Chrome loads its resources from beside the real binary.
bin=$(mktemp -d)
trap 'rm -rf -- "$bin"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
printf '#!/bin/sh\nexec "%s" "$@"\n' "$newest" >"$bin/google-chrome"
chmod +x "$bin/google-chrome"
echo "browser: $newest" >&2
status=0
PATH="$bin:$PATH" "$@" || status=$?
exit "$status"
