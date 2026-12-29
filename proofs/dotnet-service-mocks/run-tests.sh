#!/usr/bin/env bash
# Core tests in both configurations. The window tests need Windows: see the workflow.
set -euo pipefail
cd "$(dirname "$0")"
for c in Debug Release; do dotnet test tests/Core.Tests -c "$c" --logger "console;verbosity=normal"; done
if [[ "${1:-}" == --windows-build ]]; then for c in Debug Release; do dotnet build tests/Apps.Tests -c "$c"; done; fi
