#!/usr/bin/env bash
# Build the image (timed) and run the pipeline benchmark. Results land in tests/openscreen/results/<stamp>/.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
stamp="$(date +%Y%m%d-%H%M%S)"
out="$here/results/$stamp"
mkdir -p "$out"
image="oma-openscreen-bench:latest"

t0=$(date +%s)
docker build --platform linux/amd64 -t "$image" "$here" 2>&1 | tee "$out/docker-build.log"
build_s=$(( $(date +%s) - t0 ))
size=$(docker image inspect "$image" --format '{{.Size}}')

t1=$(date +%s)
set +e
docker run --rm --platform linux/amd64 --shm-size=2g -v "$out:/out" "$image" "$@" 2>&1 | tee "$out/run.log"
status=${PIPESTATUS[0]}
set -e
run_s=$(( $(date +%s) - t1 ))

jq -n --argjson build "$build_s" --argjson run "$run_s" --argjson size "$size" --argjson status "$status" \
  '{dockerBuildSeconds:$build, containerRunSeconds:$run, imageSizeMB:($size/1e6|floor), exitStatus:$status}' \
  > "$out/host.json"
echo "results: $out"
exit "$status"
