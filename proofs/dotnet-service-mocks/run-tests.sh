#!/usr/bin/env bash
# One part at a time, so that the parts can run side by side:
#   core Debug|Release      the package's tests, on any system
#   windows Debug|Release   builds the samples and window tests; running them needs Windows (see the workflow)
set -euo pipefail
cd "$(dirname "$0")"
case "$1" in
  core) dotnet test tests/Core.Tests -c "$2" --logger "console;verbosity=normal" ;;
  windows)
    if [[ "${OS:-}" == Windows_NT ]]; then dotnet test tests/Apps.Tests -c "$2" --logger "console;verbosity=normal"
    else dotnet build tests/Apps.Tests -c "$2"; fi ;;
  *) echo "usage: run-tests.sh core|windows Debug|Release" >&2; exit 2 ;;
esac
