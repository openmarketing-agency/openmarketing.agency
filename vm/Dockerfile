ARG OMA_AGENT_IMAGE=ghcr.io/openmarketing-agency/oma-agent:v0.1.33

FROM ${OMA_AGENT_IMAGE} AS agent
USER root

FROM oven/bun:1.4.4 AS oma-cli
WORKDIR /build/oma-cli
COPY oma-cli/package.json oma-cli/bun.lock ./
RUN bun install --frozen-lockfile --production
COPY oma-cli/build.ts ./
COPY oma-cli/src ./src
COPY oma-cli/catalog ./catalog
RUN bun run build --current && test "$(dist/oma --version)" = "$(bun -p 'require("./package.json").version')"

FROM agent
# The base's /usr/bin/tini is a dispatcher to s6. Use the Debian init binary.
RUN apt-get update && apt-get install -y --no-install-recommends \
        tini docker.io docker-cli docker-compose iptables kmod \
    && usermod -aG docker hermes \
    && rm -rf /var/lib/apt/lists/*
COPY --from=oma-cli /build/oma-cli/dist/oma /usr/local/bin/oma
# Keep the legacy path and command for existing VM scripts; the executable is shared.
COPY --from=oma-cli /build/oma-cli/catalog /opt/omactl/catalog
COPY oma-cli/LICENSE oma-cli/LICENSE.omactl /opt/oma/licenses/
RUN printf '#!/bin/sh\nexec /usr/local/bin/oma apps "$@"\n' > /usr/local/bin/omactl \
    && chmod 0755 /usr/local/bin/omactl
COPY vm/bootstrap.py vm/campaign_activity.py vm/custom_mcp.py vm/register_campaign_suggestions.py vm/start.sh vm/sync_standalone.py vm/workspace.py /opt/oma/
RUN /opt/hermes/.venv/bin/python /opt/oma/register_campaign_suggestions.py \
    /opt/hermes/hermes_cli/oma_campaigns/schemas/campaign.schema.json
COPY vm/oma_chat_delivery.py /opt/hermes/gateway/oma_chat_delivery.py
COPY vm/install_chat_delivery.py /opt/oma/install_chat_delivery.py
RUN /opt/hermes/.venv/bin/python /opt/oma/install_chat_delivery.py /opt/hermes

ARG OMA_AGENT_IMAGE
ARG OMA_SOURCE_COMMIT=local
ARG OMA_VM_VERSION=local
LABEL org.opencontainers.image.source="https://github.com/openmarketing-agency/openmarketing.agency" \
      org.opencontainers.image.version="$OMA_VM_VERSION" \
      org.opencontainers.image.base.name="$OMA_AGENT_IMAGE" \
      agency.openmarketing.playbooks.revision="$OMA_SOURCE_COMMIT"
ENV HOME=/opt/data HERMES_HOME=/opt/data HERMES_DIR=/opt/hermes PYTHONPATH=/opt/hermes \
    GATEWAY_MULTIPLEX_PROFILES=true HERMES_DASHBOARD=1 \
    HERMES_DASHBOARD_HOST=0.0.0.0 HERMES_DASHBOARD_PORT=9119
WORKDIR /opt/oma
EXPOSE 8642 9119 9080
ENTRYPOINT ["/usr/bin/tini", "-s", "-g", "--", "/bin/bash", "/opt/oma/start.sh"]
CMD []
