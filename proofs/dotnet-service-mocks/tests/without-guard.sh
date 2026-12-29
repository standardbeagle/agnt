#!/usr/bin/env bash
# Takes one guard out and expects the test that names it to fail. Changes the
# checkout, so it runs only on a throwaway CI machine.
set -euo pipefail
[[ -n "${GITHUB_ACTIONS:-}" ]] || { echo "this breaks the code on purpose; it runs only on a GitHub runner" >&2; exit 1; }
cd "$(dirname "$0")/.."
src=src/Agnt.ServiceMocks
configuration=Debug
case "$1" in
  peer) file=$src/AgntConnection.cs; cut='PeerCheck.SameUser(socket);'; test=A_socket_of_another_user_is_refused; says='belongs to another user' ;;
  address) file=$src/AgntConnection.cs; cut='PeerCheck.Path(path);'; test=An_address_off_this_machine_is_refused; says='must be a full path on this machine' ;;
  release) file=$src/ServiceMocksExtensions.cs; cut='[Conditional("DEBUG")]'; test=A_release_build_does_nothing_even_when_agnt_started_it; says='Assert.False() Failure'; configuration=Release ;;
  exception-type) file=$src/FaultSpec.cs; cut='if (!type.IsSubclassOf(typeof(Exception)) && type != typeof(Exception)) throw new MockException($"{name} is not an exception type");'
    test=A_fault_can_only_make_exceptions_the_app_has_loaded; says='is not an exception type' ;;
  *) echo "no guard $1" >&2; exit 2 ;;
esac
CUT="$cut" python -c '
import os, sys
s = open(sys.argv[1], encoding="utf-8").read(); cut = os.environ["CUT"]
assert s.count(cut) == 1, "the guard is not where this script looks for it"
open(sys.argv[1], "w", encoding="utf-8").write(s.replace(cut, ""))' "$file"
if dotnet test tests/Core.Tests -c "$configuration" --filter "FullyQualifiedName~$test" --logger "console;verbosity=normal" > out.txt 2>&1; then
  cat out.txt; echo "::error::$test passes without the $1 guard"; exit 1
fi
grep -q "$test.*\[FAIL\]" out.txt && grep -qF "$says" out.txt || { cat out.txt; echo "::error::it failed for another reason"; exit 1; }
echo "without the $1 guard, $test fails, as it should"
