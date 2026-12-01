#!/usr/bin/env bash
# One long-running Xvfb for every Electron process, instead of xvfb-run: xvfb-run merges
# stderr into stdout, which would corrupt `openscreen mcp`'s JSON-RPC on stdout.
set -euo pipefail
Xvfb "${DISPLAY}" -screen 0 1920x1080x24 -nolisten tcp >/tmp/xvfb.log 2>&1 &
for _ in $(seq 50); do [ -e "/tmp/.X11-unix/X${DISPLAY#:}" ] && break; sleep 0.1; done
# The demo app the storyboard records.
python3 -m http.server 8765 --bind 127.0.0.1 --directory /bench/fixtures/demo-app >/tmp/http.log 2>&1 &
exec "$@"
