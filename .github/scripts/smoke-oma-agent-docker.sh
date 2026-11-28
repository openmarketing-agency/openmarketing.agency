#!/usr/bin/env bash
# Run against a locally built image; the container has no host mounts or network access.
set -euo pipefail
image=${1:?Usage: smoke-oma-agent-docker.sh IMAGE}

docker run --rm --network none -i "$image" sh -eu - <<'CONTAINER'
hermes --version
hermes kanban --help >/dev/null
test -f /opt/hermes/node_modules/typescript/bin/tsc
for frontend in ui-tui apps/desktop web hermes_cli/web_dist; do
  test ! -e "/opt/hermes/$frontend"
done

# Keep the VM-style session token and all API traffic inside the container.
umask 077
token_file=$(mktemp "$HERMES_HOME/.oma-smoke-token.XXXXXX")
log_file=$(mktemp "$HERMES_HOME/.oma-smoke-log.XXXXXX")
python -c 'import secrets; print(secrets.token_urlsafe(32))' >"$token_file"
HERMES_DASHBOARD_SESSION_TOKEN="file:$token_file" \
  hermes dashboard --host 0.0.0.0 --port 9119 --no-open >"$log_file" 2>&1 &
server=$!
trap 'code=$?; kill "$server" 2>/dev/null || :; wait "$server" 2>/dev/null || :; if [ "$code" -ne 0 ]; then cat "$log_file" >&2; fi' EXIT

python - "$token_file" <<'PY'
import json
from pathlib import Path
import subprocess
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.request import ProxyHandler, Request, build_opener

base_url = "http://127.0.0.1:9119"
boards_path = "/api/plugins/kanban/boards"
token = Path(sys.argv[1]).read_text().strip()
http = build_opener(ProxyHandler({}))


def request(path, authenticated=False):
    headers = {"Authorization": f"Bearer {token}"} if authenticated else {}
    try:
        with http.open(Request(f"{base_url}{path}", headers=headers), timeout=2) as response:
            return response.status, response.read()
    except HTTPError as response:
        return response.code, response.read()


deadline = time.monotonic() + 45
while True:
    try:
        status, body = request(boards_path, authenticated=True)
        if status == 200:
            break
        raise AssertionError(f"Authenticated Kanban route returned HTTP {status}")
    except (URLError, TimeoutError) as exc:
        if time.monotonic() >= deadline:
            raise RuntimeError("Headless service did not start") from exc
        time.sleep(0.25)

assert isinstance(json.loads(body)["boards"], list)
assert request(boards_path)[0] == 401
status, body = request("/", authenticated=True)
assert status == 404 and b"__HERMES_SESSION_TOKEN__" not in body
print("Authenticated Kanban: 200; unauthenticated: 401; dashboard UI absent.")

# Start the local gateway and validate its attach response without logging the ticket.
grant = json.loads(subprocess.check_output(
    ["hermes", "gateway", "attach", "--start", "--timeout", "30", "--json"], text=True,
))
assert grant["state"] == "ready" and grant["url"] and grant["protocols"] and grant["ticket"]
print("Gateway started and minted a local attach ticket.")
PY
CONTAINER
