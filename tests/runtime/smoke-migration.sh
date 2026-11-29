#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
image=${1:?Pass the outer image tag}
project=oma-migration-smoke-$$
volumes=("$project-state" "$project-console" "$project-gateway")
cleanup() { docker volume rm "${volumes[@]}" >/dev/null 2>&1 || true; }
trap cleanup EXIT
for volume in "${volumes[@]}"; do docker volume create "$volume" >/dev/null; done
mounts=(--mount "type=volume,src=${volumes[0]},dst=/opt/data,volume-nocopy"
        --mount "type=volume,src=${volumes[1]},dst=/legacy/console,volume-nocopy"
        --mount "type=volume,src=${volumes[2]},dst=/legacy/gateway,volume-nocopy")
readonly_source=(--mount "type=volume,src=${volumes[0]},dst=/opt/data,volume-nocopy"
                 --mount "type=volume,src=${volumes[1]},dst=/legacy/console,volume-nocopy,readonly"
                 --mount "type=volume,src=${volumes[2]},dst=/legacy/gateway,volume-nocopy,readonly")
python_in() { docker run --rm -i --network none --entrypoint /opt/hermes/.venv/bin/python "${mounts[@]}" "$image" -; }
python_in <<'PY'
import base64, os, sqlite3
from pathlib import Path
console = Path('/legacy/console')
(console / '.signing-key').write_text('synthetic-signing-key-only-for-migration-fixture')
(console / '.integration-key').write_bytes(base64.urlsafe_b64encode(b'x' * 32))
Path('/legacy/gateway/gateway.key').write_text('synthetic-gateway-key')
Path('/opt/data/.env').write_text('API_SERVER_KEY=conflicting-fixture-key\n')
conn = sqlite3.connect(console / 'oma.sqlite3')
conn.execute('PRAGMA journal_mode=WAL')
conn.execute('PRAGMA wal_autocheckpoint=0')
conn.execute('CREATE TABLE fixture(value TEXT)')
conn.execute("INSERT INTO fixture VALUES ('committed-in-wal')")
conn.commit()
os._exit(0) # Leave a real committed, uncheckpointed WAL behind.
PY
migrate() { docker run --rm --network none "${readonly_source[@]}" "$image" migrate-legacy; }
if migrate; then printf 'Expected the conflicting key to refuse migration\n' >&2; exit 1; fi
python_in <<'PY'
from pathlib import Path
assert not Path('/opt/data/.oma-stack').exists()
Path('/opt/data/.env').unlink()
PY
migrate
if migrate; then printf 'Expected the second import to refuse an existing destination\n' >&2; exit 1; fi
python_in <<'PY'
import sqlite3
from pathlib import Path
source = Path('/legacy/console')
state = Path('/opt/data/.oma-stack')
target = state / 'console'
assert (source / 'oma.sqlite3-wal').stat().st_size > 0
for path in source.iterdir():
    assert path.read_bytes() == (target / path.name).read_bytes(), path.name
assert (state / 'legacy-gateway-key').read_text().strip() == Path('/legacy/gateway/gateway.key').read_text().strip()
assert not (target / 'workspace.sock').exists()
assert (target / '.signing-key').stat().st_uid == 1000
with sqlite3.connect(target / 'oma.sqlite3') as conn:
    assert conn.execute('SELECT value FROM fixture').fetchone() == ('committed-in-wal',)
print('Legacy import preserved committed WAL and exact keys; conflicting key and target refused.')
PY
