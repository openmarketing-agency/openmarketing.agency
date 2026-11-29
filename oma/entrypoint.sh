#!/bin/bash
set -euo pipefail
# CLI passthrough for metadata and offline commands. No daemon for --version.
export HERMES_HOME=/opt/data HOME=/opt/data
if [[ ${1:-} != serve && ${1:-} != setup ]]; then exec oma "$@"; fi
if ! iptables -t nat -S >/dev/null 2>&1 && [[ -r "/lib/modules/$(uname -r)/modules.dep" ]]; then
    modprobe -a nf_tables nft_compat nft_chain_nat br_netfilter
fi
export DOCKER_HOST=unix:///run/docker.sock
unset DOCKER_CONTEXT
# Ignore stale engine PID files left by older runtimes. Preserve the data-root.
printf '%s\n' '==> Starting private Docker engine' >&2
dockerd --pidfile= --host="$DOCKER_HOST" --group=docker --data-root="$HERMES_HOME/.docker-engine" &
export OMA_DOCKER_PID=$!
exec oma "$@"
