#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
export COMPOSE_PROJECT_NAME=oma-dev-smoke-$$ COMPOSE_ENV_FILES=/dev/null OMA_DATA_VOLUME=
export OMA_IMAGE="oma-dev-smoke:$$"
export OMA_CONSOLE_PORT=${OMA_TEST_CONSOLE_PORT:-33950}
export OMA_GATEWAY_PORT=$((OMA_CONSOLE_PORT + 1)) OMA_DASHBOARD_PORT=$((OMA_CONSOLE_PORT + 2)) OMA_CATALOG_PORT=$((OMA_CONSOLE_PORT + 3))
export OMA_BIND_ADDRESS=127.0.0.1 OMA_APP_URL="http://localhost:$OMA_CONSOLE_PORT"
compose=(docker compose --project-directory . -f oma/compose.yaml -f oma/compose.dev.yaml)
fixture="oma-hmr-$$"
route="oma-console/app/api/v1/$fixture"
make_pid=
cleanup() {
    local result=$?
    if (( result != 0 )); then
        "${compose[@]}" logs --tail 60 oma || true
        "${compose[@]}" exec -T oma oma logs console || true
    fi
    "${compose[@]}" down -v >/dev/null 2>&1 || true
    if [[ -n $make_pid ]]; then wait "$make_pid" || true; fi
    docker image rm "$OMA_IMAGE" >/dev/null 2>&1 || true
    rm -rf -- "$route"
}
trap cleanup EXIT
make dev &
make_pid=$!
exec_oma() { "${compose[@]}" exec -T oma "$@"; }
wait_for() {
    local deadline=$((SECONDS+600))
    until "$@" >/dev/null 2>&1; do
        if (( SECONDS >= deadline )) || ! kill -0 "$make_pid" 2>/dev/null; then "$@"; return 1; fi
        sleep 1
    done
}
wait_for exec_oma oma doctor
check_startup_logs() {
    local logs service
    logs=$("${compose[@]}" logs --no-color oma 2>&1) || return 1
    [[ $logs == *'Starting private Docker engine'*'Private Docker engine ready'* ]] || return 1
    for service in Camofox 'Hermes gateway' 'Kanban API' 'Workspace API' Console; do
        [[ $logs == *"Starting $service"*"$service ready"* ]] || return 1
    done
    [[ $logs == *"OMA is ready: http://localhost:$OMA_CONSOLE_PORT"* ]]
}
wait_for check_startup_logs
docker inspect --format '{{json .Mounts}}' "$("${compose[@]}" ps -q oma)" | python3 -c 'import json,os,sys; mounts={m["Destination"]:m for m in json.load(sys.stdin)}; assert set(mounts)=={"/opt/data","/work/oma-console"}; assert mounts["/opt/data"]["Type"]=="volume" and mounts["/opt/data"]["Name"]==os.environ["COMPOSE_PROJECT_NAME"]; assert mounts["/work/oma-console"]["Type"]=="bind"'
test "$(exec_oma docker info --format '{{.DockerRootDir}}')" = /opt/data/.docker-engine
exec_oma test -f /opt/data/config.yaml
exec_oma test -f /opt/data/.oma-stack/console/oma.sqlite
exec_oma docker exec oma-console node -e 'const {DatabaseSync}=require("node:sqlite"); const db=new DatabaseSync("/app/data/oma.sqlite",{readOnly:true}); if (db.prepare("PRAGMA journal_mode").get().journal_mode!=="delete") process.exit(1)'
exec_oma oma doctor --output json
exec_oma test ! -e /opt/oma/bundle/console.tar
exec_oma docker image ls --format '{{.Repository}}' | python3 -c 'import sys; assert set(sys.stdin.read().split()) == {"node", "ghcr.io/jo-inc/camofox-browser"}'
exec_oma docker inspect oma-console --format '{{json .Mounts}}' | python3 -c 'import sys,json; x={m["Destination"]:m for m in json.load(sys.stdin)}; assert x["/app"]["Source"] == "/work/oma-console"; assert x["/app/node_modules"]["Type"] == x["/app/.next"]["Type"] == "volume"'
exec_oma docker inspect oma-console --format '{{json .Config.Env}}' | python3 -c 'import sys,json; assert not any(v.startswith("CAMOFOX_") for v in json.load(sys.stdin))'
test "$(exec_oma docker port oma-camofox)" = "9377/tcp -> 127.0.0.1:9377"
console_id=$(exec_oma docker inspect oma-console --format '{{.Id}}')
cache_stamp=$(exec_oma docker exec oma-console stat -c '%Y' /app/node_modules/.oma-lock)
mkdir "$route"
write_route() { printf 'export function GET() { return new Response("%s"); }\n' "$1" > "$route/route.ts"; }
check_route() { [[ $(curl -fsS --max-time 10 "http://127.0.0.1:$OMA_CONSOLE_PORT/api/v1/$fixture") == "$1" ]]; }
write_route source-before
wait_for check_route source-before
write_route source-after
wait_for check_route source-after
test "$console_id" = "$(exec_oma docker inspect oma-console --format '{{.Id}}')"
exec_oma oma restart console
wait_for check_route source-after
test "$cache_stamp" = "$(exec_oma docker exec oma-console stat -c '%Y' /app/node_modules/.oma-lock)"
printf 'Dev: host source edit rendered in the same generic Node container; npm cache reused on restart.\n'
