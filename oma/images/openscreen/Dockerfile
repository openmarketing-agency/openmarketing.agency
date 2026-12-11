# oma-openscreen: OpenScreen behind an HTTP MCP bridge, for OMA's `openscreen` catalog app.
#
# No GPU and no desktop: Electron gets a display from Xvfb, and OpenScreen's compositor renders
# through Vulkan on Mesa lavapipe. OpenScreen ships x86_64 Linux builds only, so this image is
# linux/amd64 only and the catalog app declares `platforms: [linux/amd64]`.
#
# Build with `oma/build.sh openscreen` (it stages capture.mjs from the bundled skill).
FROM ubuntu:24.04@sha256:562111b88caa79c71391c0c4d3c2114a7d5c35915c20561fd893cb1e07929e6b

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl gnupg xvfb xauth mesa-vulkan-drivers libvulkan1 ffmpeg tini \
    && curl -fsSL https://deb.nodesource.com/setup_22.x | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && rm -rf /var/lib/apt/lists/*

# OpenScreen itself, checked against the release's published SHA-256 before it is installed.
ARG OPENSCREEN_VERSION=2.4.0
ARG OPENSCREEN_DEB_SHA256=2d7b8946250227008e1fe4b854adc7b42135bc90d4a5d08c9f03753de684086f
RUN curl -fsSL -o /tmp/openscreen.deb \
      "https://github.com/getopenscreen/openscreen/releases/download/v${OPENSCREEN_VERSION}/Openscreen-Linux-${OPENSCREEN_VERSION}.deb" \
    && echo "${OPENSCREEN_DEB_SHA256}  /tmp/openscreen.deb" | sha256sum -c - \
    && apt-get update && apt-get install -y --no-install-recommends /tmp/openscreen.deb \
    && rm -rf /tmp/openscreen.deb /var/lib/apt/lists/*

# The bridge's dependencies (MCP SDK, Playwright) from the lockfile, and Playwright's Chromium.
WORKDIR /opt/openscreen-bridge
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund \
    && npx playwright install --with-deps chromium \
    && rm -rf /root/.npm /var/lib/apt/lists/*

COPY bridge.mjs entrypoint.sh ./
COPY capture.mjs /opt/openscreen-capture/capture.mjs

# Unprivileged runtime user. A new media volume starts owned by it (Docker copies this ownership).
RUN useradd --uid 10001 --create-home --shell /usr/sbin/nologin openscreen \
    && mkdir -p /srv/oma-media && chown openscreen:openscreen /srv/oma-media \
    && chmod 0755 /opt/openscreen-bridge/entrypoint.sh
USER openscreen

ENV DISPLAY=:99 MEDIA_ROOT=/srv/oma-media PORT=8931 PLAYWRIGHT_FROM=/opt/openscreen-bridge/package.json
EXPOSE 8931
# -s: the catalog's compose adds Docker's own init as PID 1, so tini is not PID 1 and must register as
# a subreaper to collect Electron's orphaned processes (and to start without a warning).
ENTRYPOINT ["/usr/bin/tini", "-s", "--", "/opt/openscreen-bridge/entrypoint.sh"]
