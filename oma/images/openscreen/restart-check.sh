#!/usr/bin/env bash
# Checks that an oma-openscreen image becomes healthy again, without help, after each kind of stop:
# a restart, a hard kill, OpenScreen exiting, and Xvfb exiting. Run it before you publish an image:
#   oma/images/openscreen/restart-check.sh oma-openscreen:local
# It uses its own container (never the stack's) and removes it at the end.
set -euo pipefail
image=${1:?Usage: restart-check.sh IMAGE}
name=oma-openscreen-restart-check-$$
trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT

ok() { docker exec "$name" node -e "fetch('http://127.0.0.1:8931/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" >/dev/null 2>&1; }
count() { docker logs "$name" 2>&1 | grep -c "\"event\":\"$1\"" || true; }
restarts() { docker inspect -f '{{.RestartCount}}' "$name"; }
pid_of() {  # The first process whose command line matches the pattern; Electron's helpers are skipped.
    docker exec "$name" sh -c 'for p in /proc/[0-9]*; do c=$(tr "\0" " " < "$p/cmdline" 2>/dev/null) || continue
        case "$c" in *--type=*) ;; $1) echo "${p#/proc/}"; exit;; esac; done' sh "$1"
}
expect() {  # expect LABEL CONDITION...: wait up to 120 s for the condition and for /health to answer 200
    local label=$1 t0
    shift
    t0=$(date +%s)
    while (( $(date +%s) - t0 < 120 )); do
        if "$@" && ok; then printf 'ok    %-28s healthy after %ss\n' "$label" "$(( $(date +%s) - t0 ))"; return; fi
        sleep 1
    done
    printf 'FAIL  %-28s not healthy after 120s\n' "$label"
    docker logs --tail 30 "$name" 2>&1 | sed 's/^/      /'
    exit 1
}
more() { [ "$($1 "${@:3}")" -gt "$2" ]; }  # more FUNCTION BEFORE [ARG]: the value went up

docker run -d --name "$name" --platform linux/amd64 --init --restart unless-stopped --shm-size 2g \
    -e OPENSCREEN_API_KEY="$(openssl rand -hex 32)" "$image" >/dev/null
expect "first start" true
for i in 1 2 3; do
    docker restart -t 10 "$name" >/dev/null
    expect "restart $i" true
done
docker kill -s KILL "$name" >/dev/null
docker start "$name" >/dev/null 2>&1 || true
expect "start after a hard kill" true

before=$(count upstream_connected)
docker exec "$name" kill -TERM "$(pid_of '* mcp *')"
expect "OpenScreen exits" more count "$before" upstream_connected

before=$(restarts)
docker exec "$name" kill -KILL "$(pid_of 'Xvfb *')"
expect "Xvfb exits" more restarts "$before"

if docker logs "$name" 2>&1 | grep -q "Tini is not running as PID 1"; then
    echo "FAIL  tini warns that it is not a subreaper"
    exit 1
fi
echo "All checks passed for $image"
