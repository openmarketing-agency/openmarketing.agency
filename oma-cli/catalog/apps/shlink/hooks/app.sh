#!/bin/sh
# Runs inside the shlink container, which holds the API key in INITIAL_API_KEY. The key reaches curl through a
# private header file, never argv or output.
set -eu
base=http://127.0.0.1:8080
headers=$(mktemp)
trap 'rm -f "$headers"' EXIT
chmod 600 "$headers"
printf 'X-Api-Key: %s\nAccept: application/json\nContent-Type: application/json\n' "$INITIAL_API_KEY" > "$headers"
api() { curl -fsS -H @"$headers" --max-time 20 "$@"; }
field() { php -r '$v = json_decode(stream_get_contents(STDIN), true); foreach (explode(".", $argv[1]) as $k) $v = $v[$k] ?? null; echo is_scalar($v) ? $v : "";' "$1"; }

test "$(curl -fsS --max-time 20 "$base/rest/health" | field status)" = pass || { echo 'Shlink health check failed' >&2; exit 1; }
api "$base/rest/v3/short-urls?itemsPerPage=1" > /dev/null || { echo 'Shlink rejected the generated API key' >&2; exit 1; }
if [ "$OMA_HOOK" = setup ]; then
  echo 'Shlink API key accepted.'
  exit 0
fi

slug="omactl-verify-$(php -r 'echo bin2hex(random_bytes(8));')"
target="https://example.invalid/$slug"
cleanup() { api -o /dev/null -X DELETE "$base/rest/v3/short-urls/$slug" 2>/dev/null || true; rm -f "$headers"; }
trap cleanup EXIT
created=$(api -X POST -d "{\"longUrl\":\"$target\",\"customSlug\":\"$slug\"}" "$base/rest/v3/short-urls")
test "$(printf %s "$created" | field shortCode)" = "$slug" || { echo 'Short URL readback mismatch' >&2; exit 1; }
domain=$(printf %s "$created" | field shortUrl | sed -E 's#^https?://([^/]+)/.*#\1#')
location=$(curl -sS -o /dev/null -w '%{http_code} %{redirect_url}' -H "Host: $domain" --max-time 20 "$base/$slug")
test "$location" = "302 $target" || { echo "Short URL did not redirect to its target ($location)" >&2; exit 1; }
test "$(api "$base/rest/v3/short-urls/$slug/visits" | field visits.pagination.totalItems)" = 1 \
  || { echo 'Shlink did not record the visit' >&2; exit 1; }
echo 'Shlink API key, short URL creation, redirect and visit tracking checks passed.'
