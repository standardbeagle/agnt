#!/usr/bin/env bash
# Takes one guard out of the source, so that the workflow can expect the test
# that names it to fail. Changes the checkout: throwaway CI machines only.
set -euo pipefail
[[ -n "${GITHUB_ACTIONS:-}" ]] || { echo "this breaks the code on purpose; it runs only on a GitHub runner" >&2; exit 1; }
cd "$(dirname "$0")/../../.."
here=proofs/windows-desktop-pointing/driver
case "$1" in
  route) file=internal/proxy/mocks.go; cut='if !ps.httpCallerTrusted(r) {'; put='if false {' ;;
  website) file=internal/proxy/ws_handler.go; cut='if strings.EqualFold(r.Header.Get("Sec-Fetch-Site"), "cross-site") {'; put='if false {' ;;
  socket) file=internal/proxy/ws_handler.go; cut='trusted := ps.controlCallerTrusted(r)'; put='trusted := true' ;;
  page-text) file=$here/page.html; cut="el.appendChild(document.createElement('span')).textContent = m.text;"; put="el.innerHTML = m.text;" ;;
  one-line) file=$here/window.go; cut="if r < ' ' ||"; put="if false ||" ;;
  drawing) file=$here/page.html; cut='if (busy || drawing() || document.hidden)'; put='if (busy || document.hidden)' ;;
  border) file=$here/origin.go; cut='return root.X + math.Floor(side), root.Y, nil'; put='return root.X, root.Y, nil' ;;
  *) echo "no guard $1" >&2; exit 2 ;;
esac
CUT="$cut" PUT="$put" python3 -c '
import os, sys
s = open(sys.argv[1], encoding="utf-8").read(); cut = os.environ["CUT"]
assert s.count(cut) == 1, "the guard is not where this script looks for it"
open(sys.argv[1], "w", encoding="utf-8").write(s.replace(cut, os.environ["PUT"]))' "$file"
