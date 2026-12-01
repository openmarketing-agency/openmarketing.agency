#!/usr/bin/env bash
# One long-running Xvfb for OpenScreen's Electron (never xvfb-run: it merges stderr into stdout,
# which would corrupt `openscreen mcp`'s JSON-RPC), then the bridge in the foreground.
set -euo pipefail
Xvfb "${DISPLAY}" -screen 0 1920x1080x24 -nolisten tcp >/tmp/xvfb.log 2>&1 &
for _ in $(seq 50); do [ -e "/tmp/.X11-unix/X${DISPLAY#:}" ] && break; sleep 0.1; done
exec node /opt/openscreen-bridge/bridge.mjs
