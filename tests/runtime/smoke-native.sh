#!/usr/bin/env bash
# Run on a disposable Linux host with Bubblewrap and Docker. Use a dedicated test account.
set -euo pipefail
[[ $# -ge 2 && $# -le 3 && $(id -u) == 0 ]] || { printf 'Usage (as root): OMA_TEST_AGENT_USER=user bash tests/runtime/smoke-native.sh OMA FIRST_BUNDLE [SECOND_BUNDLE]\n' >&2; exit 2; }
site=$(cd "$(dirname "$0")" && pwd -P)
oma=$(realpath "$1")
first=$(realpath "$2")
second=
if [[ $# == 3 ]]; then second=$(realpath "$3"); fi
export OMA_AGENT_USER=${OMA_TEST_AGENT_USER:?Use a dedicated test account outside production}
# Ubuntu runners may make /opt writable by non-root users. Use a direct child
# of / so the fixture meets OMA's production ownership and traversal checks.
test_root=${OMA_TEST_ROOT:-/}
project=$(mktemp -d "${test_root%/}/oma-native-smoke.XXXXXX")
chmod 0755 "$project"
cd "$project"
mkdir -m 0700 .oma
project_id=$(printf %s "$project" | sha256sum | cut -c 1-16)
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
import socket
sockets = [socket.socket() for _ in range(5)]
for socket_ in sockets:
    socket_.bind(('127.0.0.1', 0))
names = ('GATEWAY', 'WORKSPACE', 'DASHBOARD', 'CONSOLE', 'CAMOFOX')
Path('.oma/.env').write_text(''.join(f'OMA_{name}_PORT={srv.getsockname()[1]}\n' for name, srv in zip(names, sockets)))
PY
compose=(docker compose --project-name "oma-native-$project_id" --project-directory "$project" --env-file /dev/null -f .oma/compose.native.yaml)
version() { tar --occurrence -xOzf "$1" oma-native-stack.json | python3 -c 'import sys,json; print(json.load(sys.stdin)["version"])'; }
check_status() {
  "$oma" status --output json | python3 -c 'import sys,json; s=json.load(sys.stdin); assert s["version"]==sys.argv[1] and s["ready"]==bool(int(sys.argv[2])), s' "$1" "$2"
}
first_version=$(version "$first")

"$oma" install --bundle "$first"
check_status "$first_version" 0
test "$("${compose[@]}" config --services)" = console
"$oma" start
check_status "$first_version" 1
test -S .oma/agent.sock
test "$(stat -c '%a %u' .oma/agent.sock)" = '600 0'
agent_ids=$(id -u "$OMA_AGENT_USER"):$(id -g "$OMA_AGENT_USER")
install -d -m 0700 -o "${agent_ids%:*}" -g "${agent_ids#*:}" .oma/agent/oma/brands .oma/agent/oma/brands/qa-native
printf 'id: qa-native\nname: Before edit\ndescription: Fixture\nknowledge_base: Before edit\n' > .oma/agent/oma/brands/qa-native/config.yaml
chown "$agent_ids" .oma/agent/oma/brands/qa-native/config.yaml
"${compose[@]}" exec -T console node - < "$site/native-console-probe.cjs"
# Confirm credentials are in different files and the console has no route to the writable originals.
cmp .oma/agent/.oma/workspace.key .oma/keys/workspace.key
before=$(sha256sum .oma/keys/*.key .oma/console/.signing-key .oma/console/.integration-key)
"$oma" stop
test ! -e .oma/agent.sock
rm .oma/keys/workspace.key
if "$oma" doctor --output json > doctor.json; then exit 1; fi
python3 -c 'import json; assert json.load(open("doctor.json"))["credentials"]["workspace"] == "missing-copy"'
"$oma" setup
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
test "$before" = "$(sha256sum .oma/keys/*.key .oma/console/.signing-key .oma/console/.integration-key)"
"${compose[@]}" exec -T console node - < "$site/native-console-probe.cjs"
"$oma" stop
test ! -e .oma/agent.sock
if "$oma" doctor --output json >/dev/null; then exit 1; fi
printf 'OMA native stack smoke passed\n'
