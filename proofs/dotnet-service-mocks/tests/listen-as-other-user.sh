#!/usr/bin/env bash
# CI only: leaves a listener running as the user nobody.
set -euo pipefail
[[ -n "${GITHUB_ACTIONS:-}" ]] || { echo "runs only on a GitHub runner" >&2; exit 1; }
dir=$(mktemp -d); chmod 755 "$dir"; sudo chown nobody "$dir"
sudo -u nobody python3 -c '
import os, socket, sys, time
os.umask(0)
s = socket.socket(socket.AF_UNIX); s.bind(sys.argv[1] + "/s.sock"); s.listen(8)
open(sys.argv[1] + "/ready", "w").close()
time.sleep(900)' "$dir" >/dev/null 2>&1 &
timeout 30 bash -c 'until [[ -e "$1/ready" ]]; do sleep 0.1; done' _ "$dir"
echo "AGNT_PROOF_OTHER_USER_SOCKET=$dir/s.sock" >> "$GITHUB_ENV"
