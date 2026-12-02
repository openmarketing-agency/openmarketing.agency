#!/usr/bin/env bash
# Select the previous reachable stable tag in the same release channel.
set -euo pipefail

ref=${1:?Pass the full release tag ref}
if [[ ! $ref =~ ^refs/tags/(oma-cli-v|v)[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo 'Expected a stable OMA stack or CLI tag ref.' >&2
  exit 1
fi
prefix=${BASH_REMATCH[1]}
stable="^${prefix}[0-9]+\.[0-9]+\.[0-9]+$"
current=${ref#refs/tags/}
commit=$(git rev-parse --verify "$ref^{commit}")
reachable=$(git tag --list --merged "$commit" --sort=-version:refname "$prefix*")

# Start below the given version, even when rerunning a release after newer tags exist.
while IFS= read -r tag; do
  if [[ $tag == "$current" ]]; then
    current=''
  elif [[ -z $current && $tag =~ $stable ]]; then
    printf '%s\n' "$tag"
    break
  fi
done <<< "$reachable"
