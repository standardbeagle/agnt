#!/usr/bin/env bash
# Builds app/react.development.js and app/react.production.js: React and
# ReactDOM as window globals, from the npm packages. Run it to move to another
# React version: build-react.sh 19.3.1
set -euo pipefail
version=${1:?usage: build-react.sh <react version>}
app=$(cd "$(dirname "$0")/app" && pwd)
work=$(mktemp -d)
cd "$work"
npm init -y >/dev/null
npm install --ignore-scripts --no-audit --no-fund "react@$version" "react-dom@$version" esbuild@0.27 >/dev/null
cat > entry.js <<'JS'
import * as React from 'react';
import {createRoot} from 'react-dom/client';
window.React = React;
window.ReactDOM = {createRoot};
JS
build() {
  npx esbuild entry.js --bundle --format=iife --legal-comments=inline --log-level=warning \
    --define:process.env.NODE_ENV="\"$1\"" --outfile="$app/react.$1.js" "${@:2}"
}
build development --minify-whitespace
build production --minify
echo "built React $version in $app; temporary files: $work"
