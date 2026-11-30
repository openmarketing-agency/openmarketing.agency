#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mode=${1:?Use oma/build.sh console|console-dev|check [tag]}
shift
if [[ "$mode" == console || "$mode" == console-dev ]]; then
    # A console-only build does not validate or build the CLI or agent.
    OMA_CONSOLE_VERSION=$(bun -p 'require("./oma-console/package.json").version')
    OMA_NODE_IMAGE=$(bun -p 'Bun.YAML.parse(await Bun.file("oma/versions.yaml").text()).build_images.node')
    OMA_STACK_VERSION=$(bun -p 'Bun.YAML.parse(await Bun.file("oma/versions.yaml").text()).version')
    [[ $# == 0 ]] || { printf '%s\n' 'Unexpected console build argument' >&2; exit 2; }
elif [[ "$mode" == check ]]; then
    exec bun oma/manifest.ts "$@"
else
    printf '%s\n' 'Use oma/build.sh console|console-dev|check [tag]' >&2
    exit 2
fi
if ! docker buildx version >/dev/null 2>&1; then
    printf '%s\n' 'Docker Buildx is required to build OMA.' >&2
    exit 1
fi
export OMA_BUILD_PLATFORM=${OMA_BUILD_PLATFORM:-${DOCKER_DEFAULT_PLATFORM:-}}
if [[ -z "$OMA_BUILD_PLATFORM" ]]; then
    arch=$(docker version --format '{{.Server.Arch}}')
    export OMA_BUILD_PLATFORM=linux/$arch
fi
export OMA_SOURCE_REVISION=${OMA_SOURCE_REVISION:-$(git rev-parse HEAD)}

export OMA_CONSOLE_IMAGE=${OMA_CONSOLE_IMAGE:-oma-console:local}
export OMA_IMAGE_OUTPUT=${OMA_IMAGE_OUTPUT:-type=docker}

build_console() {
    printf '%s\n' '==> Building independent console image' >&2
    local target=$1
    shift
    docker buildx build --platform "$OMA_BUILD_PLATFORM" --target "$target" "$@" \
        --build-arg "NODE_IMAGE=$OMA_NODE_IMAGE" --build-arg "CONSOLE_VERSION=$OMA_CONSOLE_VERSION" \
        --label "org.opencontainers.image.version=$OMA_STACK_VERSION" \
        --label "org.opencontainers.image.revision=$OMA_SOURCE_REVISION" \
        --tag "$OMA_CONSOLE_IMAGE" --output "$OMA_IMAGE_OUTPUT" oma-console
}
case "$mode" in
    console) build_console oma-runtime ;;
    console-dev) build_console oma-dev --build-arg "OMA_DEV_UID=${OMA_DEV_UID:-1000}" --build-arg "OMA_DEV_GID=${OMA_DEV_GID:-1000}" ;;
esac
