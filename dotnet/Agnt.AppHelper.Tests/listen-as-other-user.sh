#!/usr/bin/env bash
# CI only, Linux and macOS: leaves a listener running as the user nobody.
set -euo pipefail
[[ -n "${GITHUB_ACTIONS:-}" ]] || { echo "runs only on a GitHub runner" >&2; exit 1; }
dir=$(mktemp -d /tmp/agnt-other.XXXXXX); chmod 755 "$dir"; sudo chown nobody "$dir"
sudo -u nobody python3 -c '
import os, socket, sys, time
os.umask(0)
s = socket.socket(socket.AF_UNIX); s.bind(sys.argv[1] + "/s.sock"); s.listen(8)
open(sys.argv[1] + "/ready", "w").close()
time.sleep(900)' "$dir" >/dev/null 2>&1 &
for _ in $(seq 300); do [[ -e "$dir/ready" ]] && break; sleep 0.1; done
[[ -e "$dir/ready" ]] || { echo "the listener did not start" >&2; exit 1; }
echo "AGNT_TEST_OTHER_USER_SOCKET=$dir/s.sock" >> "$GITHUB_ENV"
