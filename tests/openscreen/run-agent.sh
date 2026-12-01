#!/usr/bin/env bash
# Build the agent image on top of the pipeline image and run the user's prompt through an
# OMA/Hermes agent. Needs OPENROUTER_API_KEY in the environment (never written to disk).
set -euo pipefail
: "${OPENROUTER_API_KEY:?Set OPENROUTER_API_KEY}"
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
stamp="$(date +%Y%m%d-%H%M%S)"
out="$here/results/agent-$stamp"
mkdir -p "$out"

ctx="$(mktemp -d)"
trap 'rm -rf "$ctx"' EXIT
cp -R "$here/agent" "$here/agent.Dockerfile" "$ctx/"
git -C "$repo" archive --format=tar HEAD:oma-agent > "$ctx/oma-agent.tar"

t0=$(date +%s)
docker build --platform linux/amd64 -f "$ctx/agent.Dockerfile" -t oma-openscreen-agent:latest "$ctx" 2>&1 | tee "$out/docker-build.log"
build_s=$(( $(date +%s) - t0 ))

t1=$(date +%s)
set +e
docker run --rm --platform linux/amd64 --shm-size=2g -e OPENROUTER_API_KEY -e AGENT_MODEL -v "$out:/out" \
  oma-openscreen-agent:latest "$@" 2>&1 | tee "$out/run.log"
status=${PIPESTATUS[0]}
set -e
run_s=$(( $(date +%s) - t1 ))
jq -n --argjson build "$build_s" --argjson run "$run_s" --argjson status "$status" \
  '{dockerBuildSeconds:$build, containerRunSeconds:$run, exitStatus:$status}' > "$out/host.json"
echo "results: $out"
exit "$status"
