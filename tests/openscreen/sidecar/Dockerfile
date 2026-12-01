# Experiment sidecar: the pipeline image (OpenScreen, Xvfb, lavapipe, ffmpeg, Node, Playwright
# + Chromium) plus the HTTP MCP bridge. Step 2 turns this into OMA's pinned oma-openscreen image.
FROM oma-openscreen-bench:latest
COPY vendor/skills/openscreen-capture/scripts/capture.mjs /opt/openscreen-capture/capture.mjs
COPY sidecar/bridge.mjs /opt/openscreen-bridge/bridge.mjs
COPY sidecar/entrypoint.sh /opt/openscreen-bridge/entrypoint.sh
# The bridge imports the MCP SDK installed in /bench.
RUN ln -s /bench/node_modules /opt/openscreen-bridge/node_modules && mkdir -p /srv/oma-media
ENV DISPLAY=:99 MEDIA_ROOT=/srv/oma-media PORT=8931
EXPOSE 8931
HEALTHCHECK --interval=5s --timeout=3s --start-period=60s --retries=30 \
  CMD node -e "fetch('http://127.0.0.1:8931/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/opt/openscreen-bridge/entrypoint.sh"]
# For the bench container only (run with --entrypoint): the client side of the experiment.
COPY sidecar/bench-http.mjs /opt/openscreen-bridge/bench-http.mjs
COPY storyboard.mjs /opt/storyboard.mjs
