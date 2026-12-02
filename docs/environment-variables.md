# OMA environment variables

This reference covers the native OMA stack: the host CLI, app manager, Gateway, Workspace API, Kanban, the Next.js console, optional Camofox, and the development and release tools. The blocks show who reads each variable and where its value comes from. **They are not a single `.env` file.** Blank entries are descriptions, not instructions to set an empty value.

For an editable wiring diagram, see [OMA environment wiring](oma-environment-variables.excalidraw). For optional operator settings, start with [`.env.example`](../.env.example).

## OMA CLI

The CLI reads these settings on the host. On first install, run `sudo oma install` from the existing non-root account that should run the Agent. The CLI uses sudo's caller UID (`SUDO_UID`), not an OMA account setting. Identity settings are pinned at installation time; they are not changed by editing `./.oma/.env` or rerunning an upgrade as a different user.

```yaml
oma-cli:
  # Command environment; not read from ./.oma/.env.
  OMA_CONSOLE_UID:     # Console container UID and owner of its data and key copies; defaults to 1000, or 10001 if the Agent uses 1000.
  OMA_CONSOLE_GID:     # Console container GID; default 1000.
  OMA_R2_PUBLIC_URL:   # Optional HTTPS release base for source tools or builds without an embedded URL; default https://release.openmarketing.agency.

  # ./.oma/.env or command environment; non-empty command values take precedence.
  OMA_BIND_ADDRESS: "127.0.0.1"  # Private native services only; use the Traefik settings below for ingress.
  OMA_CONSOLE_PORT: 3000          # Traefik loopback Console/recovery port.
  OMA_CONSOLE_BACKEND_PORT: 13000 # Private Next.js server port; not a public bind.
  OMA_INGRESS_BIND_ADDRESS:       # Traefik IPv4 bind. Defaults to loopback on fresh installations.
  OMA_INGRESS_HTTP_PORT:          # Shared HTTP port. Fresh default: Console port on loopback, 8080 on non-loopback, or 80 for direct ACME.
  OMA_INGRESS_HTTPS_PORT: 443     # HTTPS port when using direct ACME.
  OMA_INGRESS_PRIVATE_PORT: 8090  # Loopback-only catalog routes.
  OMA_INGRESS_TLS: off            # off for HTTP or external HTTPS termination; acme for direct HTTPS.
  OMA_INGRESS_ACME_EMAIL:          # Required for direct ACME.
  OMA_INGRESS_TRUSTED_PROXY_IPS:   # Comma-separated socket-peer IPs/CIDRs for externally terminated Console HTTPS.
  OMA_GATEWAY_PORT: 18642         # Gateway listener port; also used in the console's Gateway URL.
  OMA_WORKSPACE_PORT: 18643       # Workspace listener port; also used in the console's Workspace URL and generated MCP routes.
  OMA_APP_MANAGER_PORT: 8644      # Private host app-manager listener port, distinct from the Workspace API.
  OMA_INCIDENT_MONITORING: true   # Installed host only. False pauses incident detection and delivery, preserving history and tasks.
  OMA_DASHBOARD_PORT: 19119       # Kanban listener port; passed to hermes serve as --port.
  OMA_CAMOFOX_PORT: 9377          # Optional Camofox host port; maps to container port 9377.
  OMA_APP_URL:                    # Canonical console origin; defaults to http://localhost:<OMA_CONSOLE_PORT>.
  OMA_COOKIE_SECURE:              # Defaults to true for an HTTPS origin, false for HTTP.
  OMA_REGISTRATION_ENABLED: true # Enables console registration.
  OMA_DOCS_ENABLED: true          # Enables console API documentation.
  OMA_CORS_ORIGINS: "[]"          # JSON-encoded array of additional allowed console API origins.

  # Host Docker client settings checked by oma, not forwarded to the services.
  OMA_DOCKER_BIN:     # macOS installed stack only: optional absolute administrator-owned Docker executable; default /usr/local/bin/docker. Pinned on first install.
  DOCKER_HOST:        # macOS install: optional local Unix Docker socket, pinned on first install. Linux install: use the default rootful socket. Checkout dev: uses the selected local Docker endpoint.
  DOCKER_CONTEXT:     # Checkout dev can select a local context. Installed stacks use their local socket, not a remote or rootless context.
```

Native service ports must be distinct and in the range 1024–65535. Traefik can use standard HTTP/HTTPS ports; its local Console port may share the HTTP entrypoint only on loopback. For DNS and TLS options, see [Console and catalog domains](ingress.md). To apply operator file changes to an existing stack, run `sudo oma stop`, `sudo oma setup`, then `sudo oma start` from the installation directory. The released CLI uses its embedded release base. Without an embedded base or `OMA_R2_PUBLIC_URL`, the CLI uses `https://release.openmarketing.agency`. Offline bundles do not need this setting.

## OMA Agent — native services

OMA's supervisor launches Gateway, Workspace API, and Kanban. Paths shown relative to the installation directory are passed to the worker processes as absolute paths.

```yaml
oma-agent-shared:
  HOME:                # oma sets the Linux home to ./.oma/agent.
  HERMES_HOME:         # oma points Hermes at ./.oma/agent for profiles, configuration, and workspace state.
  HERMES_INSTALL_ROOT: # Versioned Agent source: ./.oma/agent-runtime/releases/<version>/oma-agent/.
  HERMES_RUNTIME_DIR:  # The release's tools/ directory, containing the bundled runtime tools.
  XDG_CACHE_HOME:      # Writable cache at ./.oma/agent/.cache.
  PYTHONPYCACHEPREFIX: # Writable bytecode cache at ./.oma/agent/.cache/hermes-pycache.
  OMA_GATEWAY_PORT:    # The bootstrap uses this to write API_SERVER_PORT into the Agent's .env.
  OMA_EXTERNAL_MCP_ENDPOINTS_FILE: # Optional administrator-owned endpoint registry at ./.oma/external-mcp-endpoints.json; shared by Workspace and MCP runtimes.
  PYTHONPATH:          # The packaged launcher sets this to the bundled Agent source and site-packages.
  HERMES_SITE:         # The packaged launcher uses this to load the bundled site-packages and .pth files.

oma-agent-gateway:
  API_SERVER_ENABLED: "true"  # Enables the Gateway HTTP API.
  API_SERVER_HOST: "127.0.0.1" # Binds the Gateway to host loopback.
  API_SERVER_PORT:             # Resolved from OMA_GATEWAY_PORT; defaults to 18642 in OMA.
  API_SERVER_KEY:              # Gateway bearer key in ./.oma/agent/.env; generated at install if absent.

oma-agent-workspace:
  OMA_WORKSPACE_HOST: "127.0.0.1" # Workspace API bind address set by oma.
  OMA_WORKSPACE_PORT:             # Resolved from the CLI's OMA_WORKSPACE_PORT; default 18643.
  OMA_WORKSPACE_API_KEY_FILE:     # Host path to ./.oma/agent/.oma/workspace.key, the original bearer key.
  OMA_APP_MANAGER_URL:           # oma sets http://127.0.0.1:<OMA_APP_MANAGER_PORT> for inventory and trusted app credential provisioning.
  OMA_APP_MANAGER_INVENTORY_KEY_FILE: # Read-only audience; oma supplies ./.oma/app-inventory-private/inventory.key.
  OMA_APP_MANAGER_PROVISION_KEY_FILE: # Supervisor-managed key file for Workspace app credential provisioning; not passed to general workers or Console.
  OMA_CONNECTOR_PRIVATE_DIR:     # Owner-only connector state at ./.oma/connector-private, outside HERMES_HOME.
  OMA_EXTERNAL_MCP_ADMIN_KEY_FILE: # Supervisor-provisioned Console administration proof, under ./.oma/connector-private.
  OMA_EXTERNAL_MCP_ENDPOINTS_FILE: # Optional absolute path to the operator-owned external MCP registry, also readable by MCP runtimes.
  HERMES_DASHBOARD_PORT:          # Resolved from OMA_DASHBOARD_PORT; Workspace uses it to call Kanban.

oma-agent-kanban:
  HERMES_DASHBOARD_SESSION_TOKEN: # file:<absolute path to ./.oma/agent/.oma-dashboard-token>.
  # oma passes the bind address and port as --host and --port, not as service env vars.

oma-agent-profiles:
  CAMOFOX_URL:          # Loopback Camofox URL written to eligible OMA profile .env files on enable.
  CAMOFOX_API_KEY:      # Matching Camofox key written to those profiles on enable and removed on disable.
  HERMES_MODEL_API_KEY: # Profile credential for a custom model endpoint, set through Agent setup.
  OPENROUTER_API_KEY:   # Profile credential when OpenRouter is selected.
  COMPOSIO_API_KEY:     # Profile credential for the optional Composio MCP integration.
```

Provider and plugin credentials belong to Agent profiles, not the stack's `./.oma/.env`. The full range of provider and tool settings is documented in the [Agent environment reference](../oma-agent/website/docs/reference/environment-variables.md) and its [example env file](../oma-agent/.env.example).

### External MCPs for campaigns

On an OMA-managed native stack, the installation owner can open **External MCPs** next to **Apps** in Console, register a named remote Streamable HTTP endpoint, and optionally supply authentication headers. Use an exact `https://` URL with a DNS hostname and implicit port 443, without userinfo, query, or fragment. Workspace requires a public IPv4 answer and rejects DNS answers containing non-public addresses. It resolves again for each upstream operation, pins the connection IP, verifies TLS for the configured hostname, and does not use a proxy or follow redirects. **Test discovery** initializes the endpoint and lists its tools, without calling any of them. Its status records the last explicit test, not ongoing health. Use only providers you trust with these credentials.

In **Campaign → Tools**, pick an integration such as **Google Analytics 4** and select the registered name under **External MCPs** in the **Connection source** dropdown. OMA verifies and saves the selection automatically. Use **Sync tools** with the campaign stopped, or deploy the campaign, then open a fresh agent session. Registration alone grants no access. Connected roles can call the exposed tools with the upstream account’s permissions; direct MCP writes do not go through OMA’s publication approval queue. The native profile receives only a local Workspace route and its existing profile-scoped MCP bearer, not the upstream URL or headers. Workspace checks the live selection, synced grant, roster, and registry before routing. Revoke removes the saved entry and denies subsequent requests (it cannot undo calls already sent). Replace a URL or credential by registering a new entry and selecting its name in the campaign. Secrets are stored in owner-only Workspace files, not encrypted by OMA or isolated from other processes running as the same OS user. Use development credentials in checkout dev.

The separate operator-approved `./.oma/external-mcp-endpoints.json` file still works. Its endpoint IDs map to `name`, `url` (exact HTTPS Streamable HTTP endpoint), and `ip` (approved public IPv4). Use a regular file readable by the Agent account and writable only by the administrator, for example mode `0644` in the administered `.oma` directory. This file does **not** support credentials. Keep IDs stable; don’t reuse an ID for a different service. Native OMA passes its path to Workspace, Gateway, and Kanban. In standalone launches configure `OMA_EXTERNAL_MCP_ENDPOINTS_FILE` in all processes that validate or open the connection. This older transport uses the operator’s pinned IP without a runtime hostname lookup.

Every platform publishes through the same campaign publication flow. A writer saves the content with its `platform` and `account` (for WordPress the site, for Listmonk the mailing list). The campaign's mode decides whether a person approves it: `approve` and `control` wait for a person, and `yolo` approves automatically. OMA then assigns the approved revision to the publisher. The publisher claims it, publishes it with its own tools, reads the item back, and runs `publications finish` with the item's ID and URL. OMA shows the publication as published only after that receipt. Workspace does not publish anything itself.

For WordPress and Listmonk, the publisher's tool is the app's own REST API, served on the campaign's managed MCP route as `wordpress_api` or `listmonk_api`. Select the app as **OMA-managed** in **Campaign → Tools** and click **Connect**, then **Sync tools** or **Start campaign**. Workspace attaches the stored credential to each call and forwards it to the pinned deployment; agents never see the credential. Every campaign agent can call these tools, and the calls are not checked against publication approvals.

- **WordPress:** Connect reuses a working publishing credential or provisions a dedicated application password; you do not enter the WordPress admin login. Connect through a verified HTTPS site, or the app manager's explicitly configured private localhost mode with a `localhost` or `*.localhost` URL. Existing HTTP deployments must use HTTPS or be deliberately upgraded and rerendered to private localhost; Workspace does not change or restart them. Never place application passwords in profile env files or campaign YAML.
- **Listmonk:** Connect issues a dedicated API user whose role holds every Listmonk permission, equivalent to its Super Admin: lists, subscribers, campaigns, templates, media, bounces, users, roles and settings. A connection made by an earlier release had a read-only role; Connect again to give that role every permission in place. Set up email sending before the first send, as described in [App settings](#app-settings).
- **Ghost:** New installs create the initial Ghost owner and retain the generated sign-in credentials for the host operator. **Ghost → OMA-managed → Connect** provisions and verifies a separate publishing integration and stores its Admin API key in the protected connector directory. Workspace no longer delivers Ghost posts, and there is no `ghost_api` tool yet. Until there is, give the publisher Ghost tools by registering an MCP endpoint as described below.

### App settings

Some catalog apps need settings that OMA can't generate, such as Listmonk's SMTP server. Open **Workspace → Apps**, then **Settings** on the app. The host app manager stores the values in that app's protected `.env` and runs the app's own configurator, which applies them through the app's API and reads them back. Listmonk's configurator first has Listmonk send a test email to the sender address; if the server refuses it, Listmonk keeps its previous settings and so does OMA. Password fields are write-only: the form shows only whether one is saved, and leaving it blank keeps it.

Campaign agents can read and change the same settings with the app's settings tool on its managed MCP route (for example `listmonk_settings`). The change goes through the same configurator, for the campaign's pinned deployment only. Agents never receive a saved password; they can only set a new one. The dialog shows whether the last change came from the Console or from an agent.

A catalog app declares its settings under `config` in its manifest and names a `configure` hook. The hook receives each value as `OMA_CONFIG_<name>` through its stdin script.

### MCP for OMA-managed apps

On an OMA-managed native stack, the operator can register an existing Streamable HTTP MCP endpoint for a specific Umami or Ghost deployment. WordPress and Listmonk don't need one: their route serves the REST API tool described above. This is separate from External MCP registration. Use the Workspace app inventory for all three IDs. On the host, `.oma/catalog-apps/omactl.yml` holds `instance_id`, and `oma apps status --output json` lists each app's `id` and `deployment_id`. For each deployment, create `.oma/connector-private/mcp-<deployment_id>.json` with mode `0600`, owned by the Workspace service user. The fields are `instance_id`, `app_id`, `url` (the full HTTPS MCP URL, or a numeric loopback HTTP URL), and `authorization` (the upstream HTTP `Authorization` header, or an empty string for a trusted endpoint that does not require one). Supply the file through the host's secret-handling process; don't put it in Git or an agent profile. OMA does not install every upstream plugin or sidecar for you.

- **Umami:** New catalog deployments enable `/mcp`. Existing installations need the updated catalog configuration applied or `MCP_ENABLED=1` set on the app. Use an Umami API key as a bearer token. Umami MCP itself is read-only.
- **Ghost:** For optional MCP tools, run [TryGhost `ghst`](https://github.com/TryGhost/ghst#readme) in HTTP MCP mode as a private service pinned to the intended Ghost installation. Configure its bearer token in Workspace and keep its separate Ghost Admin API key in the upstream service.
- **OpenScreen:** No manual registration. OMA builds this app's MCP server (`oma/images/openscreen`) and serves it on Traefik's loopback-only private entrypoint, `http://127.0.0.1:<private_port>/openscreen` (`oma apps init --private-port`, default 8090). **Connect** asks the host app manager for the deployment's endpoint and generated key and writes `mcp-<deployment_id>.json` itself. OpenScreen calls may run for 30 minutes, because exports render on the CPU; the other apps keep the 30-second limit. Workspace also answers two tools on this route: `saveExport` copies a file from the app's media volume into the calling agent's `saves/openscreen/`, and `uploadMedia` copies a media file from that agent's `saves/` into the volume. OpenScreen is linux/amd64 only. Install refuses an arm64 Docker host unless `OMA_APPS_ALLOW_EMULATION=1` is set for development.

After registering the endpoint, choose **OMA-managed** in **Campaign → Tools**, then **Sync tools** or **Start campaign**. Sync creates one `OMA_MCP_KEY` in each campaign agent's Hermes profile `.env` and reuses it across that profile's managed MCP entries. Every campaign role receives all tools exposed by each registered upstream. An unconfigured endpoint does not generate an MCP entry. Start a fresh agent session to see updated tooling. Workspace stores only hashes of the agent keys and checks the current campaign membership, app binding, and live deployment on each request. Upstream credentials and privileges are separate: **if the upstream MCP exposes publish, send, delete, or other write operations, all campaign agents can invoke them. Those direct MCP writes do not pass through OMA's publication approval queue.** Select upstream credentials and tools accordingly.

## OMA Console — Next.js container

```yaml
oma-console:
  HOSTNAME: "127.0.0.1"           # Next.js listener address set by the native stack's Compose file.
  PORT:                            # Next.js listener port, resolved from OMA_CONSOLE_PORT.
  OMA_CONSOLE_PORT:                # Host port displayed by the console startup script.
  OMA_ENVIRONMENT:                 # oma sets production for normal runs, development for full-stack dev.
  NODE_ENV:                        # The production image sets production; next dev runs in development mode.
  NEXT_TELEMETRY_DISABLED: "1"      # The image disables Next.js telemetry.
  OMA_DATA_DIR: "/app/data"         # Console SQLite and keys; backed by a writable mount from ./.oma/console.
  OMA_CONSOLE_DB_ROLLBACK: "1"      # Requires SQLite DELETE journal mode at startup; does not convert an existing WAL database.

  OMA_APP_URL:                     # Public URL/origin forwarded by oma.
  OMA_COOKIE_SECURE:               # Secure cookie setting forwarded by oma.
  OMA_REGISTRATION_ENABLED:        # Sign-up setting forwarded by oma.
  OMA_DOCS_ENABLED:                # API docs setting forwarded by oma.
  OMA_CORS_ORIGINS:                 # Additional allowed origins forwarded by oma.

  OMA_AGENT_URL:                   # oma sets http://127.0.0.1:<OMA_GATEWAY_PORT>.
  OMA_AGENT_API_KEY_FILE:          # /run/oma-keys/gateway.key, mounted read-only from ./.oma/keys/gateway.key.
  OMA_WORKSPACE_URL:               # oma sets http://127.0.0.1:<OMA_WORKSPACE_PORT> on Linux or http://host.docker.internal:<OMA_WORKSPACE_PORT> on macOS.
  OMA_WORKSPACE_DOCKER_BRIDGE:      # Set to 1 by oma only for the macOS native Compose bridge; allows External MCP admin requests to the exact host.docker.internal origin.
  OMA_WORKSPACE_API_KEY_FILE:      # /run/oma-keys/workspace.key, mounted read-only from ./.oma/keys/workspace.key.
  OMA_EXTERNAL_MCP_ADMIN_KEY_FILE: # /run/oma-keys/external-mcp-admin.key; native-only proof for Console External MCP administration and Connect.
  OMA_APP_MANAGER_URL:            # Host app-manager URL for the server-side Console Apps handlers.
  OMA_APP_MANAGER_API_KEY_FILE:   # /run/oma-keys/app-manager.key, mounted read-only; authorizes app operations.
  OMA_INCIDENTS_API_KEY_FILE:     # /run/oma-keys/incidents.key, mounted read-only; can only read incident history.
  OMA_SECRET_KEY:                  # Startup loads or creates /app/data/.signing-key for session signing.
  OMA_INTEGRATION_ENCRYPTION_KEY:  # With Workspace configured, startup loads or creates /app/data/.integration-key.

  # Accepted by the console directly, not forwarded by the native CLI.
  OMA_APP_NAME:                    # App name; defaults to Open Marketing Agency.
  OMA_ACCESS_TOKEN_LIFETIME_SECONDS: # Session token lifetime in seconds; defaults to 30 days.
  OMA_REQUIRE_EMAIL_VERIFICATION:  # Unsupported; setting true causes a configuration error.
  OMA_BIND_ADDRESS:                # Used for Next.js development origin handling if set directly in the process.
  OMA_AGENT_API_KEY:               # Direct Gateway key, takes precedence over OMA_AGENT_API_KEY_FILE if non-empty.
  OMA_WORKSPACE_API_KEY:           # Direct Workspace key, used only when no key file is specified.
  OMA_WORKSPACE_SOCKET:            # Legacy socket transport; considered only when no Workspace URL is set.
```

The console receives the Gateway and Workspace key **copies** and its app-manager client key, not the Agent's original files, the app inventory key, profile credentials, or Kanban token. It does not receive the Docker socket or the R2 publishing credentials. The console's own signing and encryption keys stay with its data.

## Camofox — optional Docker service

Camofox is enabled with `oma camofox enable`. The CLI's `OMA_CAMOFOX_PORT` controls the loopback port. The managed URL and API key are provisioned in eligible OMA agent profiles' `.env` files on enable and removed on disable; they are never saved in OMA agent records or passed to the Console.

```yaml
camofox:
  OMA_CAMOFOX_API_KEY:  # Internal Compose interpolation input read by oma from ./.oma/camofox.key.
  CAMOFOX_API_KEY:      # Compose injects the managed key into the Camofox container.
  CAMOFOX_ACCESS_KEY:   # Compose injects the same key under this name too.
  OMA_CAMOFOX_KEY_FILE: # Temporary key-file path passed only to Agent bootstrap, not to Camofox.
```

## Development and build

```yaml
make-dev:
  OMA_BIN:          # Optional absolute CLI path for dev-install, dev, dev-background, and dev-clean; skips rebuilding the checkout CLI.
  OMA_CONSOLE_DATA: # make dev-console only: host data mount; defaults to ./.oma/console-only.
  OMA_BIND_ADDRESS: # make dev-console: host-side published bind address; defaults to 127.0.0.1.
  OMA_CONSOLE_PORT: # make dev-console: host-side published port; container port stays 3000.

oma-build:
  OMA_BUILD_VERSION:    # Version for make build-agent.
  OMA_BUILD_OUT:        # Output directory for the Agent archive and checksum.
  OMA_BUILD_PLATFORM:   # Console image target, for example linux/arm64.
  DOCKER_DEFAULT_PLATFORM: # Fallback before auto-detecting the Docker host architecture.
  OMA_CONSOLE_IMAGE:    # Console image tag; make dev sets oma-console:dev.
  OMA_IMAGE_OUTPUT:     # Buildx output; defaults to type=docker.
  OMA_SOURCE_REVISION:  # Console image revision label; defaults to Git HEAD.
  OMA_RELEASE_PUBLIC_KEYS: # Optional CLI build input for signed app-catalog updates, not stack downloads.
  UV_CACHE_DIR:         # Optional reusable dependency cache for building the Agent archive.
  CARGO_HOME:          # Cargo directory used by the Agent builder; defaults to $HOME/.cargo.
  RUSTUP_HOME:         # Rust toolchain location used by the Agent builder; defaults to $HOME/.rustup.
```

## Release CI — R2, GitHub Releases, and GHCR

These are publishing inputs, not deployment settings. The CLI only needs the public R2 URL; no bucket credentials are embedded in `oma` or required to download a release.

R2 publishing does not use a GitHub token. The GitHub Release steps use the built-in Actions token as `GH_TOKEN` with `contents: write`. The GHCR login for the console image uses the built-in token with `packages: write`. Neither needs a custom GitHub secret.

```yaml
release-ci:
  R2_PUBLIC_URL:        # Set to https://release.openmarketing.agency for official releases; passed to the CLI build as OMA_R2_PUBLIC_URL.
  R2_BUCKET:            # Bucket where stack and CLI release objects are published.
  R2_ACCOUNT_ID:        # Cloudflare account ID used to build the authenticated R2 endpoint.
  R2_ACCESS_KEY_ID:     # Actions secret mapped to AWS_ACCESS_KEY_ID for the R2 publisher.
  R2_SECRET_ACCESS_KEY: # Actions secret mapped to AWS_SECRET_ACCESS_KEY for the R2 publisher.
```

See [OMA CLI development and publishing](../oma-cli/README.md#development-and-publishing) for the release object paths and publisher configuration.
