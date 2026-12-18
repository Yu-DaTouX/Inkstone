#!/usr/bin/env bash
# Smoke-test the Linux bundle with the debug fake model, inside a Debian container:
#   docker run --rm -v <repo>:/src:ro -v <dir with tar>:/bundle:ro node:24-bookworm bash /src/integrations/harbor/smoke-linux.sh [prompt]
# No real model is called. Exits non-zero unless the run completes and the fake model's files exist.
set -euo pipefail

prompt=${1:-WRITES}
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends \
  libnss3 libgbm1 libasound2 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 libgtk-3-0 \
  libxkbcommon0 libxcomposite1 libxdamage1 libxrandr2 libpango-1.0-0 libcairo2 >/dev/null

mkdir -p /opt/inkstone
tar -xzf /bundle/inkstone-linux-x64.tar.gz -C /opt/inkstone --strip-components=1

port=18080
node --input-type=module -e "const m = await import('/src/debug/lib/fake-model.mjs'); await m.startFakeModel($port); setInterval(() => {}, 1 << 30)" &
fake=$!
trap 'kill $fake 2>/dev/null || true' EXIT

state=/tmp/inkstone-state
mkdir -p "$state/pi-agent" /app
cat > "$state/pi-agent/models.json" <<JSON
{"providers":{"fake":{"baseUrl":"http://127.0.0.1:$port/v1","api":"openai-responses","apiKey":"fake-key","models":[{"id":"fake-model","name":"Fake","reasoning":false,"input":["text"],"contextWindow":400000,"maxTokens":32000,"cost":{"input":0,"output":0,"cacheRead":0,"cacheWrite":0}}]}}}
JSON
echo '{"defaultProvider":"fake","defaultModel":"fake-model"}' > "$state/pi-agent/settings.json"
(cd /app && git init -q && printf '# app\n' > README.md && git -c user.name=t -c user.email=t@t add -A && git -c user.name=t -c user.email=t@t commit -qm init)

mkdir -p /tmp/task
printf '%s' "$prompt" > /tmp/task/prompt.txt
echo '{"promptFile":"prompt.txt","cwd":"/app","model":"fake/fake-model","timeoutSec":300,"outDir":"out"}' > /tmp/task/task.json

set +e
started=$(date +%s)
INKSTONE_STATE_DIR=$state /opt/inkstone/resources/headless/inkstone-run /tmp/task/task.json
code=$?
set -e
echo "exit=$code seconds=$(( $(date +%s) - started ))"
cat /tmp/task/out/result.json
ls -R /app | head -20
test "$code" = 0
if [ "$prompt" = WRITES ]; then test -f /app/notes/a.md && test -f /app/notes/b.md; fi
echo "smoke ok"
