#!/usr/bin/env bash
# Builds the live demos' engine into site/static/live. The files are not
# committed: the docs deploy runs this before it builds the site.
set -euo pipefail
cd "$(dirname "$0")/../.."
out=site/static/live
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
GOOS=js GOARCH=wasm go build -trimpath -ldflags='-s -w' -o "$tmp/engine.wasm" ./site/live/engine
gzip -9 -n -c "$tmp/engine.wasm" > "$tmp/engine.gz"
hash=$(sha256sum "$tmp/engine.gz" | cut -c1-12)
# Named .bin: a server that sees .gz may unpack it on the way out.
cp "$tmp/engine.gz" "$out/engine.bin"
cp "$(go env GOROOT)/lib/wasm/wasm_exec.js" "$out/wasm_exec.js"
printf '{"file":"engine.bin?v=%s","size":%s}\n' "$hash" "$(stat -c %s "$tmp/engine.gz")" > "$out/engine.json"
echo "live engine: $(stat -c %s "$tmp/engine.gz") bytes, $hash"
