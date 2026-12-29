#!/usr/bin/env bash
# Builds the sample apps into artifacts/app. Works on any system; running them needs Windows.
set -euo pipefail
cd "$(dirname "$0")"
for p in samples/*/ native/*/; do
  dotnet build "$p" -c Release -r win-x64 --self-contained false -o "artifacts/app/$(basename "$p")" --nologo -v q
done
