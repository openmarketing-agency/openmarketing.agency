# OMA CLI

The `oma` binary runs on the host, supervises the native Agent itself, and keeps the console in Docker without mounting the Docker socket. The native Agent runs with the installing account's existing OS permissions. The stack and CLI have separate release tags and upgrade commands.

## Install and manage

Use the [CLI release index](https://release.openmarketing.agency/oma-cli/versions/releases.json) to find a version. Download the archive matching your OS and architecture and `SHA256SUMS` from `https://release.openmarketing.agency/oma-cli/versions/X.Y.Z/`. Verify the matching checksum, extract the archive, then run `./oma cli install` without `sudo` to install `~/.local/bin/oma`. Installing the CLI doesn't need Docker. If the directory isn't on `PATH`, add `export PATH="$HOME/.local/bin:$PATH"` to your Bash or Zsh startup file, or run `~/.local/bin/oma` directly. The installer does not edit shell files. Older Linux-only releases do not provide macOS artifacts.

Install Docker Engine and Compose v2 separately and check `docker info` and `docker compose version` without `sudo`. Create or select a project directory owned by your account and not writable by group or others. Run `oma install` from that directory, then `oma start` and `oma status`. `oma install` prepares the stack but does not start it. Run future stack commands from the same directory as the same account, without `sudo`. The CLI's own `oma cli` commands are independent of the stack directory.

| Stack commands | CLI commands |
| --- | --- |
| `oma versions` lists stable stack releases for this platform. | `oma cli versions` lists matching CLI releases. |
| `oma install [X.Y.Z]` verifies the matching stack bundle, loads its Console image into Docker, and prepares stopped services. | `oma cli status` shows the running executable and CLI version. |
| `oma updates` checks for a newer stack release. | `oma cli updates` checks for a newer binary. |
| `oma upgrade [X.Y.Z]` preserves installation state, checks readiness when the stack was running, and restores the snapshot on failed startup. | `~/.local/bin/oma cli upgrade [X.Y.Z]` updates only the user's copy. |
| `oma uninstall` stops the stack and removes its core containers, retaining its data. | `~/.local/bin/oma cli uninstall` removes only the user's copy. |

OMA stores Compose files, release metadata, and settings under the project’s private `.oma` directory (`0700` for a user-owned install). The macOS Docker VM must be able to access this directory for bind mounts. Each directory has a separate Compose project; use distinct host ports when running more than one. Optional host settings go in `.oma/config.yaml` ([example](../config.example.yaml)); the old stack `.env` and corresponding shell overrides are not read. See [Settings → Hosting](../docs/hosting-modes.md) for public hosting. `status` and `doctor` support `--output text|json`; install progress goes to stderr. For local development, build a native binary with `bun run build --current`.

### Administrator-managed installs

Existing administrator-managed installs still use the system CLI with `sudo`. To install it, run `sudo ./oma cli install` from the verified archive. This puts a root-owned binary at `/usr/local/bin/oma`. Its destination and parent directories must be root-owned and not writable by group or others. Use `sudo /usr/local/bin/oma` explicitly so you don't resolve a user copy. Upgrade or remove the system binary with `sudo /usr/local/bin/oma cli upgrade [X.Y.Z]` or `sudo /usr/local/bin/oma cli uninstall`.

Administrator-managed stack commands still default to `/opt/oma` unless run from another protected, root-owned installation directory. To stage an administrator-managed install elsewhere, prepare a root-owned directory the Agent can traverse, put a root-owned `0700` `.oma` inside it, and run stack commands from that directory. For a new administrator-managed install, run `sudo /usr/local/bin/oma install` from the existing non-root account the Agent should use, not from a direct root login. That account must already be able to access Docker without `sudo`; OMA pins its UID/GID, loads its current groups at startup, and runs the Console with a separate non-root UID. Root mode uses `setpriv` on Linux and the system `/usr/bin/ruby` on macOS to switch the Agent’s identity. Upgrades preserve the saved identity. If upgrading a previous systemd-based install, stop it with the old CLI first.

### Uninstall

Run `oma uninstall` from the project directory before removing the CLI. This stops the Agent, Console, ingress, managed connector, and catalog services, then removes the core Compose containers. Catalog app containers, volumes, images, DNS records, and all `.oma` data remain. The command renames `oma-native-stack.json` to `oma-native-stack.uninstalled.json` inside `.oma` so a later install cannot silently reuse the retained data. To reactivate the same installation, restore the manifest to its original name in that directory, then run `oma reconfigure` and `oma start`. For an administrator-managed stack, use `sudo /usr/local/bin/oma` for these commands.

`oma cli uninstall` unlinks only the executable you invoked from the managed location. It does not stop services or change any stack state.

## Offline bundles

Download the stack bundle for the deployment OS and architecture and its `.sha256` sidecar from the stack's GitHub Release links. Transfer both files from a trusted source; the checksum is an integrity check, not a signature. Transfer a bundle-aware CLI binary separately. Historical releases without published bundles can still be installed online from their original Agent and Console artifacts.

Before installing on the offline host, preload the catalog's [pinned Traefik and BusyBox helper images](src/app-manager/docker/images.ts) under their exact digest-qualified references. The bundle does not contain those images, Camofox, or any catalog app. If Camofox is enabled, its pinned image must also be local before an offline upgrade. From the project directory, run `oma install --bundle FILE` or `oma upgrade --bundle FILE` (use `sudo /usr/local/bin/oma` for an administrator-managed stack). The CLI checks the archive, CPU architecture, and loaded Console image before applying it. Online installs can pull missing third-party dependencies, but load OMA Console from the bundle.

## Host requirements and lifecycle

OMA requires local rootful Docker Engine with Compose v2, not rootless Docker or a remote context. OMA does not install Docker, create OS accounts, or grant Docker access. **Access to the rootful Docker daemon is root-equivalent on the machine running Docker Engine.** Run only trusted Agent workloads. In a user-owned install, the native supervisor and Agent run as the installing user, and the Console runs in Docker with the same numeric UID and GID. The Console does not mount the Docker socket; the native Agent retains its user's OS permissions, including any Docker access.

- **Linux:** Use `/usr/bin/python3` 3.12 or later and Docker at `/usr/bin/docker` with the local `/var/run/docker.sock` socket.
- **macOS:** Install Xcode Command Line Tools for `/usr/bin/python3` (3.9 or later). Use a local Docker VM with Docker Engine 28 or later. Containers must be able to reach the Mac's loopback services via `host.docker.internal`, and the VM must share the project directory with the ownership and permissions needed for the Console's UID/GID to read its private files. A default login-user file share may not work for an administrator-managed install; don't widen private file permissions to make it work. Before the first install, set `OMA_DOCKER_BIN` if the executable is not at `/usr/local/bin/docker`, and `DOCKER_HOST` if the socket is not at `unix:///var/run/docker.sock`. Use an absolute executable path and a local Unix socket URL. The Docker executable and its resolved parent directories must be owned by the stack user or root (root only in administrator mode) and not writable by group or others. OMA pins the executable and socket at install. Install Compose for the account running the stack commands, including the administrator in root mode.

- Discover builds with `oma versions`. Docker-agent releases and installations are no longer accepted; their data is not changed.
- `oma start` starts and probes the Agent workers, then starts the Console. The supervisor remains running after the command exits, but it does not start at boot. Use `oma status`, `oma doctor --output json`, `oma logs agent`, and `oma stop` to manage it.
- `oma reconfigure` applies saved `.oma/config.yaml` settings to a stopped, installed stack without starting it. It also repairs missing Console credential copies. A fresh `oma install` already prepares the stack. `oma setup` remains an alias for existing scripts.
- Host state is scoped to `./.oma`: the versioned Agent code is in `agent-runtime/releases/<version>/oma-agent/`, mutable agent state is under `agent/`, and console state is under `console/`. Gateway and workspace credentials are copied to `keys/` for two read-only file mounts, not stored in configuration or a shared Docker volume. Console signing/encryption keys stay in console storage.

Traefik serves the Console on loopback by default and is the shared gateway for public browser traffic. The local rootful Docker daemon publishes Traefik's host ports, including `80` and `443` in Direct HTTPS mode; the OMA process does not need to run as root to bind them. Next.js and the native Agent APIs are private backends. For domain settings, direct TLS, and private-host deployments, see [Hosting modes](../docs/hosting-modes.md). Set distinct ports in every installation; don't share the same project or key files between development and production.

In all public modes, the Console and exact aliases of non-private catalog app routes share Traefik ingress. Recovery and private APIs stay off public ingress. On private hosts such as Agent37, [named Cloudflare tunnels](../docs/managed-tunnel.md) use one private HTTP origin for the Console and app aliases. Managed provisioning requests edge routing and DNS for the Console and configured app hostnames from a compatible controller. Named tunnels are separate from the temporary `oma apps tunnel` command.

## Catalog apps

`oma apps` uses the selected stack directory. `oma apps init` initializes the bundled catalog and Traefik under `.oma/catalog-apps`; its Docker volumes use bind-backed storage under `.oma/catalog-apps/volumes`. Use `oma apps catalog list`, `oma apps install wordpress`, `oma apps status`, and `oma apps backup --help`. Preview changes with `--plan --output json`. For an administrator-managed stack, use the Console's **Apps** page or the system CLI with `sudo` to manage the protected OMA state. The app-only `--home` flag remains available for explicitly selecting a standalone catalog directory.

A full `oma stop`, including Ctrl+C in `make dev`, stops the installation's catalog apps and Traefik without removing their containers or data. The next stack start restores apps whose desired state is `running`; apps explicitly stopped with `oma apps stop` stay off. Public Cloudflare Quick Tunnels stop too; rerun `oma apps tunnel <app>` after startup if you need a new temporary public URL.

## Incidents and Maintenance

In both checkout and release stacks, open **Incidents** in the Console to review health and delivery status, see the separate **Maintenance** board, or chat with the `maintenance` agent. One brief container exit followed by recovery doesn't create a task. Persistent app failures and crash loops create one incident per episode; an app-local startup failure doesn't prevent independent apps or the Agent from starting. The board keeps one maintenance execution slot shared between its tasks and Console chat. Diagnosis can run automatically; a card or chat request alone doesn't approve a restart or a destructive operation.

**Delivered to Maintenance** means the board received the incident. The messaging gateway sends a separate alert to connected chats for open incidents that reach the board. The gateway must be running to send those alerts. [OMA alerts setup](../oma-console/README.md#get-oma-alerts)

If the Agent or Console is unavailable, run `oma incidents list --output json` or `oma doctor --output json` from the installation directory. Use `oma apps status APP --output json` and `oma apps logs APP --tail 100 --since 30m --output json` for more detail. The host journal stores bounded health metadata, not container logs. To pause monitoring and delivery, set `maintenance.incidentMonitoring: false` in `.oma/config.yaml`, then stop, run `oma reconfigure`, and start the stack. Existing history and Kanban tasks are retained.

## Development and publishing

From the repository root, `make build-cli` installs locked dependencies and builds `oma-cli/dist/oma` for the current machine without installing it on PATH. Run `bun run typecheck` and `bun test` from `oma-cli/` to check CLI changes. The app manager and catalog were imported from `omactl` v0.1.0 (`cacffcfbc4562e3c0119bfcd57e03659ac984613`); compatibility schemas are in `schemas/`. `OMA_RELEASE_PUBLIC_KEYS` is optional and applies only to signed app catalog updates.

For full-stack development on macOS or Linux, run `make dev-install` from the source checkout as your normal user while dev is stopped. It builds and replaces the native Agent runtime from source each time, preserving the dev workspace, Console data, settings, and credentials. It does not start services. A failed build or setup keeps the previous runtime. Run it again after pulling Agent changes; `make dev` reuses the prepared runtime. Use Bun, uv, Git, and Docker with Compose and Buildx. uv runs the build with Python 3.14 and the locked `oma/` tooling project, using `./.oma/build-venv` for the tooling environment. Agent runtime dependencies remain in `oma-agent/`. The macOS Docker engine must let containers reach a Mac loopback listener via `host.docker.internal` (verified with Colima). Use a separate directory and test credentials; development runs as your login user on both platforms.

`make dev` and `make dev-background` start the same native supervisor used for releases. Both check Console, authenticated Agent connections, and private ingress before returning readiness, and both run Console source Watch. The foreground command follows the supervisor log; Ctrl+C stops the stack it started (after any in-progress Hosting transaction releases its lock). The background command returns when ready. From the checkout, use `./oma-cli/dist/oma start|stop|restart [agent|console|camofox]`, `status`, `doctor`, `logs`, or `incidents list`, as on an installed stack. Supervisor and Watch output go to `./.oma/logs/oma-supervisor.log`. Native workers write separate logs there.

On macOS, the native runtime pins a trusted Docker CLI and local Unix socket at first start. For a non-default backend, set `OMA_DOCKER_BIN` to an absolute Docker executable in an administrator- or caller-owned path with no group- or other-writable ancestors, and `DOCKER_HOST` to its `unix:///…` endpoint. Build the dev image on that same engine. Linux uses the local rootful engine. To switch an existing checkout from the older dev supervisor, stop it with the previous CLI before rebuilding with `make dev-install`; do not remove another owner's socket or operation lock. The rebuild keeps workspace data and credentials.

The OMA supervisor starts the Gateway for the checkout's Agent home. Local Hermes clients can attach once the stack is ready. If a client reports that the Gateway is managed by OMA, use `make dev` or `make dev-background` to start the stack.

The full dev stack uses the same [Hosting modes](../docs/hosting-modes.md) as an installed stack. Change them in **Settings → Hosting** or with `./oma-cli/dist/oma hosting setup`; Public HTTP remains CLI-only. Preview works after `make dev-install`; start the stack and create its private owner before applying a public mode. Hosting activation restarts the runtime and restores Watch. For manual `.oma/config.yaml` edits, use `stop`, `reconfigure`, then `start`; plain `restart` reuses applied settings.

`make dev-clean` stops the session and removes its core Compose containers without deleting `.oma/` or images. Watch syncs the Console’s application directories and Next.js configuration through separate paths. The container uses its own dependencies and generates its own build output. The Agent runs from the prepared runtime and needs a rebuild to pick up Agent source edits. Set `OMA_BIN` to an absolute executable path to skip rebuilding the CLI. `make dev-console` is still available without the Agent.

Camofox is off by default. To enable it, open **Apps → Camofox** in the full dev Console. It requires Docker Engine 28 or later and listens only on loopback (`OMA_CAMOFOX_PORT`, default `9377`). Enabling or disabling it briefly restarts Agent services. Stopping the stack or running `make dev-clean` keeps the setting for the next start; disable it in Apps to turn it off persistently.

A stack tag `vX.Y.Z` must match `oma/versions.yaml`; a CLI tag `oma-cli-vX.Y.Z` must match `oma-cli/package.json`. Both release workflows and CI (including the manual native preflight) are temporarily Linux amd64 only:

| Channel | R2 index | Version directory in `R2_BUCKET` |
| --- | --- | --- |
| Stack | `versions/releases.json` (`bundles` lists all-platform bundles; `bundlesByPlatform` lists restricted bundles by host) | `versions/X.Y.Z/` — `oma-vX.Y.Z-<os>-<arch>.tar.gz` and matching `.sha256` sidecars |
| CLI | `oma-cli/versions/releases.json` (`versionsByPlatform` lists restricted releases by host) | `oma-cli/versions/X.Y.Z/` — CLI archives and `SHA256SUMS` |

The stack's [GitHub Release](https://github.com/openmarketing-agency/openmarketing.agency/releases) links to the R2 bundles instead of attaching multi-gigabyte files. New bundles carry the Console image instead of publishing it to GHCR. The Agent archive is an internal build input, not a separate download. The legacy `versions` and `darwin` lists still point to historical releases. CLI releases attach their own archives and do not become the repository's Latest release. Both workflows verify public access before updating their R2 index. The installer and updater use R2 with no GitHub Releases fallback.

Older Linux amd64 CLI binaries cannot auto-discover a platform-specific release. Download the new archive and `SHA256SUMS` from its GitHub Release, verify and extract it, then use `oma cli uninstall` followed by `./oma cli install` with the same account and privileges as before. This replaces only the CLI, not the stack. Later updates can use `oma cli upgrade` again.

Configure `R2_BUCKET`, `R2_ACCESS_KEY_ID`, and `R2_SECRET_ACCESS_KEY` as Actions secrets. The R2 credentials need Object Read & Write permission on the release bucket. Set `R2_ACCOUNT_ID` and `R2_PUBLIC_URL` as Actions variables or secrets. For official releases, set `R2_PUBLIC_URL` to `https://release.openmarketing.agency`, not the S3 API endpoint, and allow index revalidation rather than forcing a CDN TTL. Tagged builds embed the configured URL in `oma`. Source tools and local builds also default to this domain; use `OMA_R2_PUBLIC_URL` only when intentionally targeting another HTTPS release base with a build that has no embedded URL. Offline bundles need no R2 configuration on the target host.
