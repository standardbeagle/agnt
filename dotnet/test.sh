#!/usr/bin/env bash
# The tests of Agnt.AppHelper. Debug and Release test different things: the public call
# exists only where DEBUG is defined.
#   ./test.sh [Debug|Release] [filter]
set -euo pipefail
cd "$(dirname "$0")"
dotnet test Agnt.AppHelper.Tests -c "${1:-Debug}" ${2:+--filter "$2"} --logger "console;verbosity=normal"
