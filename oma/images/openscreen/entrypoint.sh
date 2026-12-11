#!/usr/bin/env bash
# One long-running Xvfb for OpenScreen's Electron (never xvfb-run: it merges stderr into stdout,
# which would corrupt `openscreen mcp`'s JSON-RPC), and the bridge beside it. This script stays the
# parent of both: a stop reaches both, and if one of them ends, the container ends and Docker
# starts it again.
set -euo pipefail
display=${DISPLAY#:}
lock=/tmp/.X${display}-lock
socket=/tmp/.X11-unix/X${display}
log() { printf '{"ts":"%s","event":"%s","note":"%s"}\n' "$(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)" "$1" "$2" >&2; }

# A restarted container keeps its /tmp. When Xvfb is killed, its lock file stays there, and the
# lock names a process ID. After a restart, that ID belongs to a new process (often Xvfb itself),
# so Xvfb finds the display "in use" and refuses to start, on every restart. Nothing else in this
# container can use the display, so remove what an earlier run left.
rm -f "$lock" "$socket"

Xvfb "${DISPLAY}" -screen 0 1920x1080x24 -nolisten tcp >/tmp/xvfb.log 2>&1 &
xvfb=$!
# Xvfb makes its socket when it is ready for clients. Under amd64 emulation that can take seconds.
for _ in $(seq 300); do
    [ -S "$socket" ] && break
    kill -0 "$xvfb" 2>/dev/null || break
    sleep 0.1
done
if [ ! -S "$socket" ]; then
    log xvfb_failed "the virtual display did not start; the Xvfb log follows"
    cat /tmp/xvfb.log >&2
    exit 1
fi

node /opt/openscreen-bridge/bridge.mjs &
bridge=$!
asked=
stop() { kill -TERM "$bridge" "$xvfb" 2>/dev/null || true; }
trap 'asked=1; stop' TERM INT
status=0
wait -n "$xvfb" "$bridge" || status=$?
if [ -z "$asked" ]; then
    # One of them ended without a stop request. Say which, and end the container with an error.
    if ! kill -0 "$xvfb" 2>/dev/null; then
        log xvfb_exited "the virtual display stopped; the Xvfb log follows"
        cat /tmp/xvfb.log >&2
    fi
    [ "$status" != 0 ] || status=1
fi
# Xvfb removes its lock and socket when it gets TERM, so the next start is clean.
stop
wait || true
exit "$status"
