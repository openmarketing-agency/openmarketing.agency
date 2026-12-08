#!/usr/bin/env bash
# Build only. Release inputs must be committed; local candidates cannot masquerade as release assets.
set -euo pipefail

fail() { printf 'native agent build: %s\n' "$*" >&2; exit 1; }
usage='Usage: oma/build-native-agent.sh [--local-candidate] X.Y.Z OUTPUT_DIR'
mode=release
if [[ ${1:-} == --local-candidate ]]; then
  mode=local-candidate
  shift
fi
[[ $# == 2 ]] || fail "$usage"
version=$1
[[ $version =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || fail 'expected a bare X.Y.Z version'
[[ $(id -u) != 0 ]] || fail 'build as a non-root user'
case $(uname -s) in
  Linux) platform=linux ;;
  Darwin) platform=darwin ;;
  *) fail 'build on Linux or macOS' ;;
esac
case $(uname -m) in
  x86_64) arch=amd64; target=$platform-x64 ;;
  aarch64|arm64) arch=arm64; target=$platform-arm64 ;;
  *) fail 'supported build architectures are x86-64 and ARM64' ;;
esac

root=$(cd "$(dirname "$0")/.." && pwd -P)
agent=$root/oma-agent
ref=$(git -C "$root" rev-parse --verify HEAD)
workspace=hermes_cli/oma_workspace/server.py
args=()
suffix=
if [[ $mode == release ]]; then
  git -C "$root" cat-file -e "$ref:oma-agent/$workspace" 2>/dev/null ||
    fail "committed HEAD $ref lacks the OMA workspace server; use a reviewed commit or --local-candidate for build testing"
  status=$(git --no-optional-locks -C "$root" status --porcelain --untracked-files=all -- oma-agent)
  [[ -z $status ]] || fail 'release build requires oma-agent/ to match committed HEAD'
  provenance=$ref
else
  test -f "$agent/$workspace" || fail 'local workspace server is missing'
  printf 'Building a local candidate from tracked and non-ignored worktree files under oma-agent/ (not for release).\n' >&2
  args+=(--local-candidate)
  suffix=-local
  provenance="local-candidate (base $ref)"
fi

# Refuse an output under the source tree before creating it. Keep caches and
# temporary state outside the payload, even if reusing a caller-owned uv cache.
python3 -I -c 'import sys; from pathlib import Path
if sys.version_info < (3, 12):
    sys.exit("native agent build needs Python 3.12 or newer")
if Path(sys.argv[1]).resolve().is_relative_to(Path(sys.argv[2]).resolve()):
    sys.exit("output directory must be outside oma-agent/")' "$2" "$agent"
mkdir -p -- "$2"
dest=$(cd "$2" && pwd -P)
stage=$(mktemp -d "$dest/.native-build-XXXXXX")
trap 'rm -rf -- "$stage"' EXIT
umask 022
export UV_CACHE_DIR=${UV_CACHE_DIR:-$stage/uv-cache}
mkdir -p -- "$UV_CACHE_DIR" "$stage/home"
UV_CACHE_DIR=$(cd "$UV_CACHE_DIR" && pwd -P)
(
  cd "$agent"
  unset PYTHONPATH PYTHONHOME VIRTUAL_ENV
  # A Hermes session or activated checkout exports its own home and profile; keep them out of this build.
  for name in $(compgen -e); do case $name in HERMES_* | __HERMES_*) unset "$name" ;; esac; done
  export CARGO_HOME=${CARGO_HOME:-$HOME/.cargo} RUSTUP_HOME=${RUSTUP_HOME:-$HOME/.rustup}
  export HOME="$stage/home" XDG_CACHE_HOME="$stage/home/cache" XDG_CONFIG_HOME="$stage/home/config"
  export HERMES_HOME="$stage/home/state" HERMES_RUNTIME_DIR="$stage/payload/tools" HERMES_PYTHON_SRC_ROOT="$agent"
  # macOS ships Bash 3.2, which treats an empty array as unbound under nounset.
  python3 -B -m scripts.bundles.native --out "$stage/payload" --source "$agent" --ref "$ref" --repo-name oma-agent ${args[@]+"${args[@]}"}
) >&2

python3 -I -c 'import json, sys
from pathlib import Path
m = json.loads(Path(sys.argv[1]).read_text())
if (m["target"] != sys.argv[2] or m["repo"] != "oma-agent" or m["runtime"]["repoDir"] != "oma-agent"
        or m["runtime"]["commands"].get("hermes") != "bin/hermes"):
    sys.exit("native agent build: unexpected payload target, repo directory, or launcher")' "$stage/payload/manifest.json" "$target"
test -x "$stage/payload/bin/hermes" || fail 'missing executable Hermes launcher'
mkdir -p "$stage/payload/notices"
install -m 0644 "$stage/payload/oma-agent/LICENSE" "$stage/payload/notices/HERMES-LICENSE"
printf '%s\n' "$provenance" > "$stage/payload/oma-source-revision"
file=oma-agent-v${version}-${platform}-${arch}${suffix}.tar.gz
# BSD tar must not add AppleDouble members to Linux-compatible archives.
COPYFILE_DISABLE=1 tar -C "$stage/payload" -czf "$stage/$file" .
(cd "$stage" && shasum -a 256 "$file" > "$file.sha256")
python3 -I "$root/oma/publish-native-agent.py" "$stage" "$dest" "$file"
printf '%s\n' "$dest/$file"
