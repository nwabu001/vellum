#!/usr/bin/env bash
set -e
cd "$(dirname "$0")/.."
rm -rf dist && mkdir -p dist
cp public/* dist/ 2>/dev/null || true
V=$(date +%s)
bun build src/web/app.ts --outfile dist/app.js --minify --target browser
sed -i "s/__V__/$V/g" dist/index.html
echo "built dist ($V)"; ls -la dist
