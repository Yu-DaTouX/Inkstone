#!/usr/bin/env bash
# Build the Linux x64 bundle inside a node:24-bookworm container:
#   docker run --rm -v <repo>:/src:ro -v <out>:/out node:24-bookworm bash /src/integrations/harbor/build-linux.sh
# Produces /out/inkstone-linux-x64.tar.gz (linux-unpacked + resources/headless/inkstone-run).
# resources/pi-runtime must already be generated on the host (npm run vendor:pi); it is plain JavaScript.
set -euo pipefail

src=${SRC:-/src}
out=${OUT:-/out}
work=${WORK:-/work}

mkdir -p "$work" "$out"
tar -C "$src" \
  --exclude=./node_modules --exclude=./out --exclude=./release --exclude=./.git \
  --exclude=./.local-docs --exclude=./.tmp --exclude=./.codegraph --exclude=./.backup \
  --exclude=./debug/runs --exclude=./debug/data --exclude=./mobile --exclude=./website \
  --exclude=./vendor --exclude=./artifacts --exclude=./resources/search-tools \
  -cf - . | tar -C "$work" -xf -
cd "$work"

test -f resources/pi-runtime/current.json || test -f resources/pi-runtime/dist/bundle/cli.js || {
  echo "resources/pi-runtime is missing: run npm run vendor:pi on the host first" >&2
  exit 1
}

npm ci --no-audit --no-fund
node scripts/vendor-search-tools.mjs
npx electron-vite build
npx vite build --config vite.remote-web.config.ts
chmod +x resources/headless/inkstone-run
npx electron-builder --linux dir --x64 --publish never

bundle=release/linux-unpacked
test -x "$bundle/inkstone"
tar -C release -czf "$out/inkstone-linux-x64.tar.gz" --transform 's,^linux-unpacked,inkstone,' linux-unpacked
ls -l "$out/inkstone-linux-x64.tar.gz"
