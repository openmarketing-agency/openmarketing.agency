ARG BUN_IMAGE
FROM ${BUN_IMAGE} AS cli
WORKDIR /build/oma-cli
COPY oma-cli/package.json oma-cli/bun.lock ./
RUN bun install --frozen-lockfile --production
COPY oma-cli/build.ts ./
COPY oma-cli/src ./src
COPY oma-cli/catalog ./catalog
COPY oma-cli/runtime ./runtime
ARG OMA_CLI_VERSION
RUN bun run build --current && test "$(dist/oma --version)" = "$OMA_CLI_VERSION"

FROM agent-source AS outer
USER root
RUN apt-get update && apt-get install -y --no-install-recommends \
        tini docker.io docker-cli docker-compose iptables kmod \
    && usermod -aG docker hermes \
    && ln -s /opt/hermes/bin/hermes /usr/local/bin/oma-agent \
    && rm -rf /var/lib/apt/lists/*
COPY --chmod=0755 oma/oma-agent.sh /opt/hermes/bin/hermes
COPY --from=cli /build/oma-cli/dist/oma /usr/local/bin/oma
COPY --from=cli /build/oma-cli/runtime /opt/oma/runtime
COPY --from=cli /build/oma-cli/catalog /opt/omactl/catalog
COPY oma-cli/LICENSE oma-cli/LICENSE.omactl /opt/oma/licenses/
RUN printf '#!/bin/sh\nexec /usr/local/bin/oma apps "$@"\n' > /usr/local/bin/omactl \
    && chmod 0755 /usr/local/bin/omactl
COPY oma/patches/ /tmp/oma-patches/
RUN /opt/hermes/.venv/bin/python /tmp/oma-patches/register_campaign_suggestions.py \
        /opt/hermes/hermes_cli/oma_campaigns/schemas/campaign.schema.json \
    && install -m 0644 /tmp/oma-patches/oma_chat_delivery.py /opt/hermes/gateway/oma_chat_delivery.py \
    && /opt/hermes/.venv/bin/python /tmp/oma-patches/install_chat_delivery.py /opt/hermes \
    && rm -rf /tmp/oma-patches
COPY oma/versions.yaml /opt/oma/versions.yaml
COPY --chmod=0755 oma/entrypoint.sh /opt/oma/entrypoint.sh
ARG OMA_SOURCE_REVISION
ARG OMA_STACK_VERSION
ARG OMA_NODE_IMAGE
RUN mkdir -p /etc/hermes && /opt/hermes/.venv/bin/python -c 'import json,sys,tomllib; from pathlib import Path; root=Path("/opt/hermes"); version=tomllib.loads((root/"pyproject.toml").read_text())["project"]["version"]; revision=sys.argv[1]; (root/"install-stamp.json").write_text(json.dumps(dict(schemaVersion=2,commit=revision,distribution="docker",source="local-source",updateMechanism="external",pmRuntime="/opt/hermes/pm-runtime"))+"\n"); Path("/etc/hermes/image-provenance.json").write_text(json.dumps(dict(schema=1,deployment_kind="image",manager="docker",image="oma-agent (local source)",revision=revision,version=version))+"\n")' "$OMA_SOURCE_REVISION"
LABEL org.opencontainers.image.source="https://github.com/openmarketing-agency/openmarketing.agency" \
      org.opencontainers.image.version="$OMA_STACK_VERSION" \
      org.opencontainers.image.revision="$OMA_SOURCE_REVISION"
ENV HOME=/opt/data HERMES_HOME=/opt/data HERMES_DIR=/opt/hermes PYTHONPATH=/opt/hermes \
    GATEWAY_MULTIPLEX_PROFILES=true HERMES_DASHBOARD_PORT=9119 \
    OMA_SOURCE_REVISION=$OMA_SOURCE_REVISION OMA_NODE_IMAGE=$OMA_NODE_IMAGE
WORKDIR /opt/oma
EXPOSE 3000 8642 9119 9080
ENTRYPOINT ["/usr/bin/tini", "--", "/opt/oma/entrypoint.sh"]
CMD ["serve"]

FROM outer AS dev
ENV OMA_MODE=dev

FROM outer AS production
COPY --from=console-bundle /console.tar /console.id /opt/oma/bundle/
ENV OMA_MODE=production
