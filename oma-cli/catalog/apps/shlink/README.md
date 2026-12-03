# Shlink

Shlink 5.1.9 with PostgreSQL 17. Both images are pinned to multi-platform indexes for Linux amd64 and arm64. Traefik publishes the short links and the REST API on one host; PostgreSQL stays on the private app network. The image runs Shlink's installer and database migrations on every start, following [Shlink's Docker installation](https://shlink.io/documentation/install-docker-image/).

## Install

```sh
omactl init --catalog "$PWD/catalog" --http-port 18080
omactl install shlink --plan
omactl install shlink
omactl verify shlink
omactl credentials shlink
```

For an existing instance, apply a catalog release containing this entry first. Rerunning `init --catalog` does not refresh an initialized instance's catalog.

Short links for the example above look like `http://shlink.localhost:18080/abc12`. Shlink builds them from the app's public URL: the entrypoint turns `PUBLIC_URL` into Shlink's `DEFAULT_DOMAIN` and `IS_HTTPS_ENABLED`. Adding a domain or tunnel recreates the app with the new URL, so new links use it. Links created earlier keep working on the hosts that reach the app, but their stored `shortUrl` keeps the old domain. Pick the short, public domain before sharing links.

## Use the API

Shlink has no built-in dashboard; it is driven through its REST API. `SHLINK_API_KEY` is a generated admin key that Shlink creates on first start. Send it in the `X-Api-Key` header:

```sh
curl -X POST "$URL/rest/v3/short-urls" -H "X-Api-Key: $SHLINK_API_KEY" -H 'Content-Type: application/json' \
  -d '{"longUrl": "https://example.com/launch?utm_source=newsletter", "tags": ["newsletter"]}'
curl "$URL/rest/v3/short-urls/<short code>/visits" -H "X-Api-Key: $SHLINK_API_KEY"
```

The key is set only the first time; changing `SHLINK_API_KEY` later has no effect, because Shlink ignores its initial key once one exists. To rotate it, create a new key with `shlink api-key:generate` inside the `shlink` container, update `SHLINK_API_KEY` in the app environment, then disable the old one with `shlink api-key:disable`. Setup and verification authenticate with `SHLINK_API_KEY`.

To manage links in a browser, open the hosted [Shlink web client](https://app.shlink.io) and add this server with its URL and key. The client stores the key in that browser only. The catalog does not serve the self-hosted web client, because preconfiguring it publishes the API key in a public `servers.json`.

Visitor locations need a MaxMind GeoLite2 license key in `GEOLITE_LICENSE_KEY`, added through an override. Without it Shlink still counts visits, referrers and user agents.

## Verify

The hook checks Shlink's health endpoint and the API key, creates a short URL with a random slug, follows it, and checks that it redirects to its target and that the visit was recorded. It then deletes the temporary link. The key reaches curl through a private header file rather than command arguments or output.

## Back up and restore

```sh
omactl backup init --repository "$HOME/oma-backups"
omactl backup run --app shlink
omactl restore shlink --latest --plan
omactl restore shlink --latest --confirm shlink
omactl verify shlink
```

Short URLs, tags, visits and API keys live in PostgreSQL. The `pgdata` volume is skipped in file backups; the pre-backup hook writes a custom-format logical dump to the backed-up `dump` volume. The restore hook loads it with failure checking before Shlink starts, including when the database volume has been lost. Shlink's own data directory holds only caches and locks and is rebuilt on start. Containers stop while file volumes are copied. Catalog updates run Shlink's migrations at startup; take a backup before changing versions.
