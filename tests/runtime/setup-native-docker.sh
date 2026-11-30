#!/usr/bin/env bash
# Keep the runner's package family: Ubuntu ARM64 ships Microsoft Moby, while
# Ubuntu AMD64 may ship Docker CE. Both use the same rootful socket for smoke tests.
set -euo pipefail

if [[ $(dpkg-query -W -f='${db:Status-Status}' moby-engine 2>/dev/null) == installed ]]; then
  version='29.9.3-ubuntu24.04u2'
  packages=("moby-engine=$version" "moby-cli=$version")
else
  version='5:29.9.3-1~ubuntu.24.04~noble'
  packages=("docker-ce=$version" "docker-ce-cli=$version")
fi
sudo apt-get update -qq
sudo apt-get install -y --no-install-recommends --allow-downgrades "${packages[@]}"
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
