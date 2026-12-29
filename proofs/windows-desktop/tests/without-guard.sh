#!/usr/bin/env bash
# Takes one guard out of the source, so that the workflow can expect the test
# that names it to fail. Changes the checkout: throwaway CI machines only.
set -euo pipefail
[[ -n "${GITHUB_ACTIONS:-}" ]] || { echo "this breaks the code on purpose; it runs only on a GitHub runner" >&2; exit 1; }
cd "$(dirname "$0")/../src/Agnt.AppHelper"
case "$1" in
  address) file=AgntLink.cs; cut='PeerCheck.Path(path);'; put='' ;;
  peer) file=AgntLink.cs; cut='PeerCheck.SameUser(socket);'; put='' ;;
  token) file=AgntLink.cs; cut="if (!CryptographicOperations.FixedTimeEquals(got.AsSpan(0, want.Length), want) || got[^1] != (byte)'\\n')"; put='if (false)' ;;
  password) file=AgntLink.cs; cut='value = secret ? null : value is null'; put='value = value is null' ;;
  before) file=WinFormsWatch.cs; cut='_before = _editing?.Text ?? "";'; put='' ;;
  asked) file=AgntLink.cs; cut='if (_recording) Say('; put='Say(' ;;
  *) echo "no guard $1" >&2; exit 2 ;;
esac
CUT="$cut" PUT="$put" python3 -c '
import os, sys
s = open(sys.argv[1], encoding="utf-8").read(); cut = os.environ["CUT"]
assert s.count(cut) == 1, "the guard is not where this script looks for it"
open(sys.argv[1], "w", encoding="utf-8").write(s.replace(cut, os.environ["PUT"]))' "$file"
