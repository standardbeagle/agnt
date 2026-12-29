#!/usr/bin/env bash
# Builds the helper, the comparison recorder and both apps into artifacts/app. Works on any system; running them needs Windows.
set -euo pipefail
cd "$(dirname "$0")"
for p in src/Agnt.AppHelper src/OutsideRecorder samples/WinFormsEntry samples/WpfEntry; do
  dotnet build "$p" -c Release -r win-x64 --self-contained false -o "artifacts/app/$(basename "$p")" --nologo -v q
done
