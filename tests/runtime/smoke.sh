#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
image=${1:?Pass the production outer image tag}
project="oma-outer-smoke-$$"
volume="$project-data"
network=none
if [[ ${OMA_TEST_CAMOFOX:-0} == 1 || ${OMA_TEST_CATALOG:-0} == 1 ]]; then network=bridge; fi
cleanup() {
    local result=$?
    if (( result != 0 )); then
        docker logs --tail 80 "$project" || true
        for service in agent console; do docker exec "$project" oma logs "$service" || true; done
    fi
    docker rm -f -v "$project" >/dev/null 2>&1 || true
    docker volume rm "$volume" >/dev/null 2>&1 || true
}
trap cleanup EXIT
docker volume create "$volume" >/dev/null
docker run -d --name "$project" --hostname "$project-vm" --privileged --network "$network" \
    --mount "type=volume,source=$volume,target=/opt/data,volume-nocopy" \
    -e HERMES_HOME=/nonexistent-test-home -e OPENROUTER_API_KEY=poison-test-only \
    -e OMA_HERMES_MODEL=poison-test-only -e OMA_HERMES_CLARIFY_TIMEOUT=0 \
    -e OMA_AGENT_URL=http://127.0.0.1:1 -e OMA_SECRET_KEY=poison-test-only \
    -e OMA_INTEGRATION_ENCRYPTION_KEY=poison-test-only "$image" serve --setup-only >/dev/null
docker inspect --format '{{json .Mounts}}' "$project" | python3 -c 'import json,sys; mounts=json.load(sys.stdin); assert len(mounts)==1 and mounts[0]["Type"]=="volume" and mounts[0]["Destination"]=="/opt/data"'
exec_oma() { docker exec "$project" "$@"; }
# Docker exec inherits the container's original environment, not PID 1's. The
# stack itself must ignore the poisoned mount variable; direct test tools use
# the same fixed home as the shipped oma-agent launcher.
guest() { docker exec -i --workdir /opt/oma/runtime --env HERMES_HOME=/opt/data --user hermes "$project" env -u OPENROUTER_API_KEY "$@"; }
wait_for() {
    local deadline=$((SECONDS+240))
    until "$@" >/dev/null 2>&1; do
        if (( SECONDS >= deadline )); then "$@"; return 1; fi
        sleep 1
    done
}
setup_complete() { exec_oma test -f /run/oma-stack/configured; }
wait_for setup_complete
console_id=$(exec_oma docker inspect -f '{{.Id}}' oma-console)
test "$(exec_oma docker inspect -f '{{.State.Status}}' oma-console)" = created
test "$(exec_oma docker inspect -f '{{.Image}}' oma-console)" = "$(exec_oma cat /opt/oma/bundle/console.id)"
! exec_oma docker inspect oma-camofox >/dev/null 2>&1 || exit 1
keys=$(exec_oma sha256sum /opt/data/.env /run/oma-console/gateway.key /opt/data/.oma-stack/console/.integration-key /opt/data/.oma-stack/console/.signing-key)
exec_oma oma setup
test "$console_id" = "$(exec_oma docker inspect -f '{{.Id}}' oma-console)"
test "$keys" = "$(exec_oma sha256sum /opt/data/.env /run/oma-console/gateway.key /opt/data/.oma-stack/console/.integration-key /opt/data/.oma-stack/console/.signing-key)"
test "$(exec_oma docker inspect -f '{{.State.Status}}' oma-console)" = created
! exec_oma oma doctor >/dev/null 2>&1 || exit 1
exec_oma oma start
wait_for exec_oma oma doctor
exec_oma oma doctor --output json
exec_oma curl -fsS --unix-socket /run/oma-console/workspace.sock http://localhost/health
exec_oma curl -fsS http://127.0.0.1:9119/ | python3 -c 'import sys; assert "<html" not in sys.stdin.read().lower()'
if [[ ${OMA_TEST_CAMOFOX:-0} == 1 ]]; then
    exec_oma oma camofox enable
    test "$(exec_oma docker inspect -f '{{.State.Status}}' oma-camofox)" = created
    ! exec_oma oma doctor >/dev/null 2>&1 || exit 1
    exec_oma oma start camofox
    wait_for exec_oma oma doctor
    exec_oma oma camofox status --output json | python3 -c 'import json,sys; x=json.load(sys.stdin); assert x["enabled"] and x["running"] and x["healthy"] and x["toolAccess"]=="not checked"'
    exec_oma oma camofox disable
    exec_oma oma setup
    exec_oma oma doctor
fi
if [[ ${OMA_TEST_CATALOG:-0} == 1 ]]; then
    guest oma apps init --channel pinned --http-port 9080
fi
guest env OMA_TEST_CATALOG="${OMA_TEST_CATALOG:-0}" /opt/hermes/.venv/bin/python - fresh < tests/runtime/smoke.py

for test in workspace custom_mcp tool_selections standalone_sync bundled_campaign_sync campaign_deploy analytics test_campaign_publications campaign_kanban campaign_activity campaign_pause_recovery; do
    guest /opt/hermes/.venv/bin/python - < "tests/runtime/$test.py"
done
guest bash -euo pipefail -c '
    test -x /usr/local/bin/omactl
    test "$(oma --version)" = "$(omactl version --json | python -c "import json, sys; print(json.load(sys.stdin)[\"data\"][\"version\"])")"
    test -s /opt/omactl/catalog/catalog.json
    oma apps doctor --output json
    docker compose version
    test "$(docker info --format "{{.DockerRootDir}}")" = /opt/data/.docker-engine
    docker volume create oma-smoke-persist
'
# Save an operator's later model edit and synthetic credential, then restart.
guest /opt/hermes/.venv/bin/python - <<'PY'
from pathlib import Path
from dotenv import set_key
from hermes_cli.config import atomic_config_replace, require_readable_config_before_write
root = Path('/opt/data')
path = root / 'config.yaml'
config = require_readable_config_before_write(path)
config.setdefault('clarify', {})['timeout'] = 90
config['model']['default'] = 'member-model'
atomic_config_replace(path, config)
set_key(root / '.env', 'OPENROUTER_API_KEY', 'synthetic-key-for-test-only')
PY
exec_oma oma stop
! exec_oma oma doctor >/dev/null 2>&1 || exit 1
exec_oma oma restart
wait_for exec_oma oma doctor
docker stop -t 60 "$project" >/dev/null
test "$(docker inspect -f '{{.State.ExitCode}}' "$project")" = 0
docker start "$project" >/dev/null
wait_for setup_complete
exec_oma oma start
wait_for exec_oma oma doctor
guest env OMA_TEST_CATALOG="${OMA_TEST_CATALOG:-0}" /opt/hermes/.venv/bin/python - restart < tests/runtime/smoke.py
exec_oma docker volume inspect oma-smoke-persist >/dev/null
test "$console_id" = "$(exec_oma docker inspect -f '{{.Id}}' oma-console)"
