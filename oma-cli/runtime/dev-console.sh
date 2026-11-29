#!/bin/sh
set -eu
cd /app
# Only Docker-managed caches are changed here; never chown the source checkout.
chown "$OMA_DEV_UID:$OMA_DEV_GID" node_modules .next
export HOME=/tmp
exec setpriv --reuid="$OMA_DEV_UID" --regid="$OMA_DEV_GID" --keep-groups sh -eu -c '
  fingerprint=$(sha256sum package-lock.json package.json | sha256sum | cut -d " " -f 1)
  if [ "$(cat node_modules/.oma-lock 2>/dev/null || true)" != "$fingerprint" ] || [ ! -f node_modules/next/dist/bin/next ]; then
    npm ci --no-audit --no-fund
    printf "%s\n" "$fingerprint" > node_modules/.oma-lock
  fi
  exec node --require ./scripts/compose-startup.cjs node_modules/next/dist/bin/next dev --webpack --hostname 0.0.0.0
'
