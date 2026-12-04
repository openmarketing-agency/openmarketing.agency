#!/usr/bin/env bash
# Run from an existing non-root account on a disposable Linux or macOS host with Docker.
set -euo pipefail
operator_uid=$(id -u)
[[ $# -ge 2 && $# -le 3 ]] || { printf 'Usage (from an existing non-root account): [sudo] bash tests/runtime/smoke-native.sh OMA FIRST_BUNDLE [SECOND_BUNDLE]\n' >&2; exit 2; }
if [[ $operator_uid == 0 && ! ${SUDO_UID:-} =~ ^[1-9][0-9]*$ ]]; then
  printf 'Run the administrator-managed variant via sudo from the intended Agent account.\n' >&2
  exit 2
fi
site=$(cd "$(dirname "$0")" && pwd -P)
oma=$(realpath "$1")
first=$(realpath "$2")
second=
if [[ $# == 3 ]]; then second=$(realpath "$3"); fi
agent_ids=$(id -u):$(id -g)
if [[ $operator_uid == 0 ]]; then agent_ids=$(id -u "$SUDO_USER"):$(id -g "$SUDO_USER"); fi
# The directory must meet OMA's ownership checks and, on macOS, be shared
# with the Docker VM. The macOS system root is read-only.
if [[ $(uname -s) == Darwin ]]; then
  test_root=${OMA_TEST_ROOT:?Set OMA_TEST_ROOT to a Docker-shared directory trusted for the selected operator}
  docker=${OMA_DOCKER_BIN:-/usr/local/bin/docker}
  export DOCKER_HOST=${DOCKER_HOST:-unix:///var/run/docker.sock}
else
  if [[ $operator_uid == 0 ]]; then test_root=${OMA_TEST_ROOT:-/}; else test_root=${OMA_TEST_ROOT:-/tmp}; fi
  docker=/usr/bin/docker
fi
project=$(mktemp -d "${test_root%/}/oma-native-smoke.XXXXXX")
chmod 0755 "$project"
cd "$project"
mkdir -m 0700 .oma
project_id=$(printf %s "$(pwd -P)" | shasum -a 256 | cut -c 1-16)
cleanup() {
  result=$?
  trap - EXIT
  if (( result )); then "$oma" logs agent >&2 || true; fi
  "$oma" stop >/dev/null 2>&1 || true
  printf 'Native smoke fixture: %s (stopped; retained for inspection)\n' "$project" >&2
  exit "$result"
}
trap cleanup EXIT
python3 - <<'PY'
from pathlib import Path
import json
import socket
names = ('gateway', 'workspace', 'dashboard', 'console', 'camofox', 'appManager', 'consoleBackend', 'privatePort')
sockets = [socket.socket() for _ in names]
for socket_ in sockets:
    socket_.bind(('127.0.0.1', 0))
ports = {name: srv.getsockname()[1] for name, srv in zip(names, sockets)}
private_port = ports.pop('privatePort')
config = Path('.oma/config.yaml')
config.touch(mode=0o600)
config.write_text(json.dumps({'ports': ports, 'ingress': {'privatePort': private_port}}) + '\n')
PY
compose=("$docker" compose --project-name "oma-native-$project_id" --project-directory "$project" --env-file /dev/null -f .oma/compose.native.yaml)
version() { tar -xOzf "$1" oma-native-stack.json | python3 -c 'import sys,json; print(json.load(sys.stdin)["version"])'; }
check_status() {
  "$oma" status --output json | python3 -c 'import sys,json; s=json.load(sys.stdin); assert s["version"]==sys.argv[1] and s["ready"]==bool(int(sys.argv[2])), s' "$1" "$2"
}
check_ingress() {
  local port
  port=$(python3 -c 'import json; print(json.load(open(".oma/config.yaml"))["ports"]["console"])')
  curl --noproxy '*' -fsS --max-time 10 -H "Host: localhost:$port" "http://127.0.0.1:$port/health/ready" |
    python3 -c 'import json,sys; data=json.load(sys.stdin); assert data["status"] == data["database"] == "ok", data'
  test "$(curl --noproxy '*' -sS --max-time 10 -H 'Host: unconfigured.invalid' -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/health/ready")" = 404
}
first_version=$(version "$first")

"$oma" install --bundle "$first"
python3 - "$agent_ids" "$operator_uid" <<'PY'
import json, os, stat, sys
uid, gid = map(int, sys.argv[1].split(':'))
operator = int(sys.argv[2])
identity = {'uid': uid, 'gid': gid}
pin = json.load(open('.oma/native-install.json'))
state = os.stat('.oma')
assert state.st_uid == operator and stat.S_IMODE(state.st_mode) == (0o700 if operator else 0o710)
assert os.stat('.oma/agent').st_uid == uid and pin['identity'] == identity
assert pin['consoleIdentity'] == identity if operator else pin['consoleIdentity']['uid'] != uid
PY
check_status "$first_version" 0
services=console
if [[ $(uname -s) == Linux ]]; then services=$'console\nconsole-relay'; fi
test "$("${compose[@]}" config --services | LC_ALL=C sort)" = "$services"
"$oma" start
check_status "$first_version" 1
check_ingress
test -S .oma/agent.sock
python3 -c 'import os,stat,sys; s=os.stat(".oma/agent.sock"); assert stat.S_IMODE(s.st_mode)==0o600 and s.st_uid==int(sys.argv[1])' "$operator_uid"

identity_flags=()
if [[ $operator_uid == 0 ]]; then identity_flags=(-o "${agent_ids%:*}" -g "${agent_ids#*:}"); fi
install -d -m 0700 ${identity_flags[@]+"${identity_flags[@]}"} .oma/agent/oma/brands .oma/agent/oma/brands/qa-native
printf 'id: qa-native\nname: Before edit\ndescription: Fixture\nknowledge_base: Before edit\n' > .oma/agent/oma/brands/qa-native/config.yaml
if [[ $operator_uid == 0 ]]; then chown "$agent_ids" .oma/agent/oma/brands/qa-native/config.yaml; fi
"${compose[@]}" exec -T console node - < "$site/native-console-probe.cjs"
# Confirm credentials are in different files and the console has no route to the writable originals.
cmp .oma/agent/.oma/workspace.key .oma/keys/workspace.key
fingerprints() { shasum -a 256 .oma/keys/*.key .oma/console/.signing-key .oma/console/.integration-key; }
before=$(fingerprints)
"$oma" stop
test ! -e .oma/agent.sock
rm .oma/keys/workspace.key
if "$oma" doctor --output json > doctor.json; then exit 1; fi
python3 -c 'import json; assert json.load(open("doctor.json"))["credentials"]["workspace"] == "missing-copy"'
"$oma" reconfigure
check_status "$first_version" 0
cmp .oma/agent/.oma/workspace.key .oma/keys/workspace.key
"$oma" start
if [[ -n $second ]]; then
  next_version=$(version "$second")
  "$oma" upgrade --bundle "$second"
  check_status "$next_version" 1
else
  check_status "$first_version" 1
fi
check_ingress
test "$before" = "$(fingerprints)"
"${compose[@]}" exec -T console node - < "$site/native-console-probe.cjs"
"$oma" stop
test ! -e .oma/agent.sock
if "$oma" doctor --output json >/dev/null; then exit 1; fi
printf 'OMA native stack smoke passed\n'
