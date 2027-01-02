#!/usr/bin/env bash
#
# demo-publish.sh — publish a rendered demo into the site.
#
#   make demo-publish NAME=<x>
#   scripts/demo-publish.sh <x>
#
# Reads the assembled demo at site/screenshots/demos/<x>/out/<x>.webm (the
# output of `make demo NAME=<x>`, which is gitignored) and produces the assets
# <ModeVideo/> references, at fixed site paths. All are committed except the
# clip, which goes to the site-media branch (site/scripts/media.mjs):
#
#   site/static/video/<x>.webm        — the clip itself
#   site/static/video/<x>.vtt         — captions, only when a sidecar exists
#   site/static/img/<x>-poster.webp   — 960-wide still (the poster): at 2 s, or "poster" in demo.json
#   site/static/img/<x>-demo.webp     — 8fps 720-wide looping animation, only with "animation": true in demo.json
#
# The work is done by the demo engine's --publish path
# (site/screenshots/engine/lib/publish.mjs) so this target, the engine CLI
# and the MCP `demo {action:"publish"}` tool share one implementation: a missing
# source or a missing ffmpeg exits nonzero having written nothing, and every
# artifact is staged in a temp dir and moved into place only after all renders
# succeed, so a mid-run ffmpeg failure never leaves a partial poster/webp behind.
set -euo pipefail

NAME="${1:-${NAME:-}}"
if [[ -z "$NAME" ]]; then
  echo "demo-publish: NAME is required (usage: make demo-publish NAME=<x>)" >&2
  exit 2
fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [[ ! -f "$ROOT/site/screenshots/demos/$NAME/demo.json" ]]; then
  echo "demo-publish: no demo named '$NAME' under $ROOT/site/screenshots/demos" >&2
  exit 1
fi

exec node "$ROOT/site/screenshots/engine/demo.mjs" "demos/$NAME" --publish
