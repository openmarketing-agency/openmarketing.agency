# Hermes only: no OpenScreen, no Chromium, no Xvfb, no GPU stack. It reaches the sidecar over
# HTTP MCP and shares /srv/oma-media with it. Node and ffprobe are for the timing harness only.
FROM --platform=linux/amd64 ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git nodejs ffmpeg \
    && rm -rf /var/lib/apt/lists/*
COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv
ADD oma-agent.tar /opt/oma-agent
RUN cd /opt/oma-agent && uv venv /opt/venv --python 3.14 --managed-python \
    && VIRTUAL_ENV=/opt/venv uv pip install -e ".[mcp]" && ln -s /opt/venv/bin/hermes /usr/local/bin/hermes
ENV HERMES_HOME=/root/.hermes
# The skills arrive pre-installed, as OMA's bundle seeds them: no npx at run time.
COPY vendor/skills/openscreen-demo /root/.hermes/skills/video/openscreen-demo
COPY vendor/skills/openscreen-capture /root/.hermes/skills/video/openscreen-capture
COPY sidecar/agent-config.yaml /root/.hermes/config.yaml
COPY agent/run-agent.mjs /opt/harness/run-agent.mjs
COPY sidecar/agent-prompt.txt /opt/harness/prompt.txt
WORKDIR /work
CMD ["node", "/opt/harness/run-agent.mjs"]
