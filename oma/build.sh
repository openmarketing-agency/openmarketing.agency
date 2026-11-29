#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mode=${1:?Use oma/build.sh production|dev|check [tag]}
shift
# Parse the checked-in YAML with Bun's YAML reader, without installing dependencies.
pins=$(bun oma/manifest.ts "$@")
eval "$pins"
[[ "$mode" == check ]] && exit 0
[[ "$mode" == production || "$mode" == dev ]] || exit 2
if ! docker buildx version >/dev/null 2>&1; then
    printf '%s\n' 'Docker Buildx is required to build OMA. Install the Buildx CLI plugin and verify `docker buildx version`.' >&2
    exit 1
fi
export OMA_SOURCE_REVISION=$(git rev-parse HEAD)
export OMA_OUTER_IMAGE=${OMA_IMAGE:-oma}
# Default to the selected daemon's native architecture.
export OMA_BUILD_PLATFORM=${OMA_BUILD_PLATFORM:-${OMA_VM_PLATFORM:-${DOCKER_DEFAULT_PLATFORM:-}}}
if [[ -z "$OMA_BUILD_PLATFORM" ]]; then
    arch=$(docker version --format '{{.Server.Arch}}')
    export OMA_BUILD_PLATFORM=linux/$arch
fi
export OMA_IMAGE_OUTPUT=${OMA_IMAGE_OUTPUT:-type=docker}
if [[ "$mode" == production ]]; then
    bundle=$(mktemp -d)
    bundle=$(cd "$bundle" && pwd -P)
    trap 'rm -rf -- "$bundle"' EXIT
    # Docker exporter emits a loadable per-platform archive, not Docker's data-root.
    docker buildx build --platform "$OMA_BUILD_PLATFORM" -f oma/Dockerfile.console \
        --build-arg "NODE_IMAGE=$OMA_NODE_IMAGE" --build-arg "CONSOLE_VERSION=$OMA_CONSOLE_VERSION" \
        --output "type=docker,name=$OMA_CONSOLE_IMAGE,dest=$bundle/console.tar" .
    python3 - "$bundle" <<'PY'
import hashlib, json, pathlib, sys, tarfile
folder = pathlib.Path(sys.argv[1])
with tarfile.open(folder / 'console.tar') as archive:
    entries = json.load(archive.extractfile('manifest.json'))
    if len(entries) != 1:
        raise SystemExit('Expected exactly one console image in the build artifact')
    config = archive.extractfile(entries[0]['Config']).read()
    (folder / 'console.id').write_text('sha256:' + hashlib.sha256(config).hexdigest() + '\n')
PY
    export OMA_CONSOLE_BUNDLE=$bundle
    docker buildx bake --allow="fs.read=$bundle" -f oma/docker-bake.hcl production
else
    docker buildx bake -f oma/docker-bake.hcl dev
fi
