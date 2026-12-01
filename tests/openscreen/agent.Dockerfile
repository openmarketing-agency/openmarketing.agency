# OMA/Hermes agent on top of the OpenScreen pipeline image, so the agent can follow the
# openscreen-demo skill end to end on a headless Ubuntu host.
FROM oma-openscreen-bench:latest

RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv git \
    && rm -rf /var/lib/apt/lists/*
COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv

# oma-agent from this checkout (git archive made by run-agent.sh).
ADD oma-agent.tar /opt/oma-agent
RUN cd /opt/oma-agent && uv venv /opt/venv --python 3.14 --managed-python && VIRTUAL_ENV=/opt/venv uv pip install -e ".[mcp]" \
    && ln -s /opt/venv/bin/hermes /usr/local/bin/hermes

ENV HERMES_HOME=/root/.hermes
COPY agent/config.yaml /root/.hermes/config.yaml
COPY agent/run-agent.mjs /bench/agent/run-agent.mjs
WORKDIR /work
CMD ["node", "/bench/agent/run-agent.mjs"]
# Fail the build, not the run, when the MCP server is unreachable.
RUN (Xvfb :99 -nolisten tcp >/dev/null 2>&1 &) && sleep 1 && hermes mcp test openscreen 2>&1 | tee /tmp/mcp-test.log && grep -q "✓" /tmp/mcp-test.log
