#!/usr/bin/env bash
# Two-container experiment: OpenScreen sidecar behind HTTP MCP, driven by a scripted client and
# by a Hermes agent that has no OpenScreen or browser. Results: results/sidecar-<stamp>/.
#   ./run-sidecar.sh                         # bench only
#   OPENROUTER_API_KEY=... ./run-sidecar.sh  # bench + agent
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
stamp="$(date +%Y%m%d-%H%M%S)"
out="$here/results/sidecar-$stamp"
mkdir -p "$out"
export MEDIA_DIR="$out/media" OPENSCREEN_API_KEY="$(openssl rand -hex 32)"
mkdir -p "$MEDIA_DIR"
compose=(docker compose -f "$here/sidecar/compose.yml")
timing() { jq -n --arg k "$1" --argjson v "$2" '{($k):$v}' >> "$out/timings.ndjson"; }

# The pipeline image is the sidecar's base.
docker image inspect oma-openscreen-bench:latest >/dev/null 2>&1 || docker build --platform linux/amd64 -t oma-openscreen-bench:latest "$here"

t=$(date +%s); docker build --platform linux/amd64 -f "$here/sidecar/Dockerfile" -t oma-openscreen-sidecar:latest "$here" >"$out/build-sidecar.log" 2>&1
timing sidecarBuildSeconds $(( $(date +%s) - t ))
git -C "$repo" archive --format=tar HEAD:oma-agent > "$here/oma-agent.tar"
trap 'rm -f "$here/oma-agent.tar"; "${compose[@]}" --profile bench --profile agent down -v --remove-orphans >/dev/null 2>&1 || true' EXIT
t=$(date +%s); docker build --platform linux/amd64 -f "$here/sidecar/agent.Dockerfile" -t oma-openscreen-agent-http:latest "$here" >"$out/build-agent.log" 2>&1
timing agentBuildSeconds $(( $(date +%s) - t ))
for i in oma-openscreen-sidecar oma-openscreen-agent-http; do
  timing "${i}ImageMB" "$(( $(docker image inspect $i:latest --format '{{.Size}}') / 1000000 ))"
done

# Sidecar start: container up -> bridge healthy (Xvfb + Electron + openscreen mcp connected).
t=$(python3 -c 'import time;print(int(time.time()*1000))')
"${compose[@]}" up -d --wait --wait-timeout 300 openscreen >"$out/up.log" 2>&1
t2=$(python3 -c 'import time;print(int(time.time()*1000))')
timing sidecarReadySeconds "$(python3 -c "print(round(($t2-$t)/1000,2))")"

status=0
"${compose[@]}" --profile bench run --rm bench 2>&1 | tee "$out/bench.log" || status=1
"${compose[@]}" exec -T openscreen ps -o rss=,comm= -A | awk '{s+=$1} END {print s/1024}' | xargs -I{} jq -n --argjson v {} '{sidecarRssMBAfterBench:$v}' >> "$out/timings.ndjson"

if [ -n "${OPENROUTER_API_KEY:-}" ]; then
  # Hermes connects at session start: no reload needed, the server is already healthy.
  hermes_check=$("${compose[@]}" --profile agent run --rm --entrypoint hermes agent mcp test openscreen 2>&1 | tail -4)
  printf '%s\n' "$hermes_check" > "$out/hermes-mcp-test.log"
  t=$(date +%s); "${compose[@]}" --profile agent run --rm agent 2>&1 | tee "$out/agent.log" || status=1
  timing agentContainerSeconds $(( $(date +%s) - t ))
fi
"${compose[@]}" logs openscreen >"$out/sidecar.log" 2>&1
jq -s add "$out/timings.ndjson" > "$out/timings.json"
echo "results: $out"
exit $status
