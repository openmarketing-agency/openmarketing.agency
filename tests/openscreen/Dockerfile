# Ubuntu cloud-host stand-in for OpenScreen: no GPU, no desktop session.
# Electron gets a display from Xvfb; OpenScreen's compositor renders through Vulkan on Mesa lavapipe.
# OpenScreen ships x86_64 Linux builds only, so this image is linux/amd64.
FROM --platform=linux/amd64 ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl gnupg xvfb xauth \
      mesa-vulkan-drivers libvulkan1 vulkan-tools \
      ffmpeg python3 jq procps \
    && curl -fsSL https://deb.nodesource.com/setup_22.x | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && rm -rf /var/lib/apt/lists/*

ARG OPENSCREEN_VERSION=2.4.0
RUN curl -fsSL -o /tmp/openscreen.deb \
      "https://github.com/getopenscreen/openscreen/releases/download/v${OPENSCREEN_VERSION}/Openscreen-Linux-${OPENSCREEN_VERSION}.deb" \
    && apt-get update && apt-get install -y --no-install-recommends /tmp/openscreen.deb \
    && rm -rf /tmp/openscreen.deb /var/lib/apt/lists/*

WORKDIR /bench
COPY package.json ./
RUN npm install --no-audit --no-fund && npx playwright install --with-deps chromium

COPY . .
ENV DISPLAY=:99 OUT=/out
ENTRYPOINT ["/bench/entrypoint.sh"]
CMD ["node", "bench.mjs"]
