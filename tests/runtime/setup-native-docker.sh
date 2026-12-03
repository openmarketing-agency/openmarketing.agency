#!/usr/bin/env bash
# Both hosted Ubuntu 24.04 runner images expose Microsoft's signed Moby packages.
# Install the rootful daemon and its matching CLI without changing the smoke socket.
set -euo pipefail

version='29.9.3-ubuntu24.04u2'
# Retry the whole index refresh so a mirror rolling over can supply matching metadata and indexes.
for attempt in 1 2 3; do
  if sudo apt-get -o Acquire::http::No-Cache=true update -qq --error-on=any; then
    break
  else
    status=$?
  fi
  if (( attempt == 3 )); then exit "$status"; fi
  sleep "$((attempt * 10))"
done
sudo apt-get install -y --no-install-recommends --allow-downgrades \
  "moby-engine=$version" "moby-cli=$version" moby-buildx=0.39.1-ubuntu24.04u1 moby-compose=5.8.0-ubuntu24.04u1
sudo systemctl restart docker

# The bundle packager uses platform-specific inspect (API 1.49) and save.
apis=$(sudo /usr/bin/docker --host unix:///var/run/docker.sock version --format '{{.Client.APIVersion}} {{.Server.APIVersion}}')
read -r client server <<< "$apis"
for api in "$client" "$server"; do
  if ! [[ $api =~ ^([0-9]+)\.([0-9]+)$ ]] || ! (( 10#${BASH_REMATCH[1]} > 1 || (10#${BASH_REMATCH[1]} == 1 && 10#${BASH_REMATCH[2]} >= 49) )); then
    printf 'Native OMA packaging requires Docker API 1.49 or later (client: %s, daemon: %s).\n' "$client" "$server" >&2
    exit 1
  fi
done
printf 'Native OMA Docker API: client %s, daemon %s\n' "$client" "$server"
docker buildx version
docker compose version

# The offline bundle carries only the Console image. Preload the other
# images the installer checks without allowing pulls inside the smoke test.
root=$(cd "$(dirname "$0")/../.." && pwd -P)
ingress_images=$(cd "$root" && bun -e 'import { HELPER_IMAGE, TRAEFIK_IMAGE } from "./oma-cli/src/app-manager/docker/images"; console.log(HELPER_IMAGE); console.log(TRAEFIK_IMAGE);')
while IFS= read -r image; do
  sudo /usr/bin/docker --host unix:///var/run/docker.sock pull "$image"
done <<< "$ingress_images"
