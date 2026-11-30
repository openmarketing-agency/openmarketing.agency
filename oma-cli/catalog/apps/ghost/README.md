# Ghost

Ghost 6.78.0 with MySQL 8.0 and persistent content. Both images are pinned to multi-platform indexes for Linux amd64 and arm64. Traefik publishes the site and Ghost Admin; MySQL stays on the private app network. The entry follows the [official Ghost image's production deployment](https://hub.docker.com/_/ghost) with MySQL, rather than SQLite.

## Install

```sh
omactl init --catalog "$PWD/catalog" --http-port 18080
omactl install ghost --plan
omactl install ghost
omactl verify ghost
```

For an existing instance, apply a catalog release containing this entry first. Rerunning `init --catalog` does not refresh an initialized instance's catalog.

For the example above, open `http://ghost.localhost:18080/ghost/` and create the site owner using Ghost's signup screen. **Owner signup is a required browser step.** The setup hook checks readiness and reports whether an owner exists; it never creates or resets owner credentials. `omactl credentials ghost` exposes the generated database passwords, not the password chosen in Ghost Admin.

Choose the public URL, DNS, and TLS configuration before installing on a server. Production publishing and administration should use HTTPS. `PUBLIC_URL` is rendered from the web route, including any nonstandard ingress port, and is passed to Ghost as its canonical `url`. If the site address changes later, update the app environment and restart Ghost.

Ghost applies its database migrations at startup and seeds the content volume with the bundled theme. Repeated setup preserves users, settings, posts, themes, and uploads. Content stays at `/var/lib/ghost/content` for this pinned image; other image variants can use a different path and need a planned migration.

## Campaign Tools: Ghost owner authorization

OMA-managed Ghost Connect is not implemented. Ghost 6.78.0 does not support unattended creation of a dedicated Custom Integration on an initialized site without a privileged Ghost staff identity. The [integration creation route](https://github.com/TryGhost/Ghost/blob/273faf0d34682a112211884980005945bef80d8b/ghost/core/server/web/api/endpoints/admin/routes.js#L80-L91) requires Admin API authentication and permissions; the [integration-token allowlist](https://github.com/TryGhost/Ghost/blob/273faf0d34682a112211884980005945bef80d8b/ghost/core/server/web/api/endpoints/admin/middleware.js#L54-L100) excludes integration management. Neither the setup status nor the health check grants access.

The supported owner step and proposed OMA handoff are:

1. **Open Ghost Admin** at `/ghost/` on the selected installation. If owner setup is incomplete, finish signup there; otherwise sign in as the existing owner (or an authorized Ghost administrator). Only Ghost receives the sign-in credentials.
2. In Ghost Admin, open **Settings**, search for **Integrations**, and select **Add custom integration**. Create a dedicated integration such as `OMA Campaign Tools`. Ghost creates two keys; use only the **Content API Key** for read access. Do not share the **Admin API Key** with OMA. The [Content API](https://docs.ghost.org/content-api/) reads published content, not drafts, and does not grant publishing access.
3. Before Console can offer **Retry Connect**, OMA needs a host-only credential import, which is not shipped. The host operator would transfer just the Content API key through a masked input over a trusted host session. The import must associate it with the exact manager instance, `ghost` app ID, and deployment ID in protected storage. It must not take a site URL from the user or put the key in Console, command arguments, campaign configuration, operation history, or agent-visible state. Until that handoff exists, show **Ghost owner authorization required**, not **Connected**.
4. On retry, the trusted connector must read `GET /ghost/api/content/posts/?limit=1&fields=id&key=<content-key>` with `Accept-Version: v6.0` on the trusted deployment route, without following redirects. Require HTTP 200 with a `posts` array (which can be empty) before saving the binding. Only expose verification status, never the request URL or response body. Ghost takes the key in the query string and the pinned image's default request logging can record it. Verify redaction of `key` in Ghost, any proxy, and OMA logs and traces before enabling the handoff; loopback alone does not prevent logging.

To revoke OMA access, regenerate the **Content API Key** or delete only the dedicated integration in Ghost Admin. Regeneration requires importing the replacement and explicitly reconnecting; it does not change the Ghost owner's account.

## Mail and optional services

Configure SMTP through a local Compose override before relying on staff sign-in verification emails, password resets, or member mail. Ghost's normal staff device verification remains enabled. Newsletter delivery has its own Ghost/Mailgun configuration. This entry does not provision email, ActivityPub, or a separate analytics service; it provides the publishing site and Ghost Admin.

## Verify

Verification works before and after owner signup. It reads Ghost's site title, writes and reads a row in a connection-local temporary MySQL table, then removes that table. It also writes and reads a temporary PNG as Ghost's `node` user and checks that Ghost serves those exact bytes over HTTP. The file is removed afterward. This checks database access, database writes, application filesystem permissions, persistence-volume access, and image serving; it does not exercise authenticated post authoring.

## Back up and restore

```sh
omactl backup init --repository "$HOME/oma-backups"
omactl backup run --app ghost
omactl restore ghost --latest --plan
omactl restore ghost --latest --confirm ghost
omactl verify ghost
```

The `content` volume is backed up as files and contains themes, images, files, and other Ghost content. MySQL's `dbdata` volume is skipped in favor of a logical SQL dump in the backed-up `dump` volume. Restore loads this dump before Ghost starts, including when the database volume has been lost. The database account and root account have independently generated passwords, passed through the service environment rather than command arguments.

Containers stop while file volumes are copied. For a fully quiescent backup under active traffic, stop Ghost first; omactl starts MySQL for the dump and preserves the stopped desired state. Take a backup before catalog upgrades, which run Ghost's database migrations at startup.
