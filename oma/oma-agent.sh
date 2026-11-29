#!/bin/sh
set -eu
export HERMES_HOME=/opt/data HOME=/opt/data
if [ "$(id -u)" = 0 ]; then
    export HOME="${HERMES_HOME:-/opt/data}"
    exec setpriv --reuid=hermes --regid=hermes --init-groups /opt/hermes/.venv/bin/hermes "$@"
fi
exec /opt/hermes/.venv/bin/hermes "$@"
