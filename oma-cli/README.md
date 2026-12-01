# OMA CLI

The `oma` binary runs on the host, supervises the native Agent itself, and keeps the console in Docker. Neither the Agent nor the console gets the Docker socket. The stack and CLI have separate release tags and upgrade commands.

## Install and manage

Use the [CLI release index](https://release.openmarketing.agency/oma-cli/versions/releases.json) to find a version. Download `oma-cli-vX.Y.Z-linux-amd64.tar.gz` or `oma-cli-vX.Y.Z-linux-arm64.tar.gz` and `SHA256SUMS` from `https://release.openmarketing.agency/oma-cli/versions/X.Y.Z/`. Verify the matching checksum, extract the archive, and run `sudo ./oma cli install`. This installs only `/usr/local/bin/oma`; it doesn't need Docker. Run administrative stack commands with `sudo` from the installation directory.

| Stack commands | CLI commands |
| --- | --- |
| `oma versions` lists stable stack releases. | `oma cli versions` lists matching Linux binary releases. |
| `oma install [X.Y.Z]` verifies the native agent archive, pulls the pinned console image, and prepares stopped services. | `oma cli status` shows the running executable and CLI version. |
| `oma updates` checks for a newer stack release. | `oma cli updates` checks for a newer binary. |
| `oma upgrade [X.Y.Z]` preserves installation state, checks readiness when the stack was running, and restores the snapshot on failed startup. | `sudo oma cli upgrade [X.Y.Z]` verifies and atomically replaces the managed binary only. |

Run `oma` from the installation directory every time. It stores Compose files, release metadata and settings in `./.oma`, agent data in `./.oma/agent`, and the console database and keys in `./.oma/console`. Edit `./.oma/.env` using [the example](../.env.example). Each directory has a separate Compose project; use distinct host ports when running more than one. The Docker daemon must have access to the directory for bind mounts. `status` and `doctor` support `--output text|json`; progress goes to stderr. Managed CLI releases and self-upgrade are Linux only; for macOS development, build a native binary with `bun run build --current`.

## Offline bundles

On a connected build machine whose Docker server matches the deployment architecture, download `https://release.openmarketing.agency/versions/X.Y.Z/oma-native-stack.json`. Run `bun oma/package.ts bundle /path/to/oma-native-stack.json /path/to/output` from this checkout. The packager fetches the matching agent archive from the release domain and the pinned console image from GHCR, then emits an architecture-specific `.tar.gz` and `.sha256` sidecar. Transfer the bundle and sidecar from a trusted source; the checksum is an integrity check, not a signature. Transfer the CLI binary separately.

Run `sudo OMA_AGENT_USER=oma-agent oma install --bundle FILE` or `sudo oma upgrade --bundle FILE` on the offline host. The CLI checks the archive, CPU architecture, and loaded console image before applying it. The bundle does not contain Camofox or any catalog app. If Camofox is enabled, its pinned image must already be loaded before an offline upgrade.

## Host requirements and lifecycle

Use Ubuntu 24.04 on Linux amd64 or arm64 with Bubblewrap (`sudo apt-get install bubblewrap`), Python 3.12+, GNU tar, and local rootful Docker + Compose. Bubblewrap isolates workers; OMA manages their lifecycle without systemd. Prepare a root-owned, traversable installation directory (for example under `/opt`) and a dedicated, non-root agent account without privileged group membership. Run administrative commands with `sudo` from that directory. Install does not create an account, touch your personal Hermes home, or start services automatically. If upgrading from an earlier build that used systemd, run `sudo oma stop` with the old CLI before replacing it.

- Install a release with `sudo OMA_AGENT_USER=oma-agent oma install [X.Y.Z]` and discover builds with `oma versions`. Docker-agent releases and installations are no longer accepted; their data is not changed.
- `sudo oma start` starts and probes the agent workers, then starts the console. The supervisor remains running after the command exits, but it does not start at boot. Run `sudo oma status`, `sudo oma doctor --output json`, `sudo oma logs agent`, and `sudo oma stop` from the same directory. After changing `./.oma/.env` stop the stack and run `sudo oma setup` to apply settings without starting it; setup also repairs missing console credential copies.
- Host state is scoped to `./.oma`: the versioned Agent code is in `agent-runtime/releases/<version>/oma-agent/`, mutable agent state is under `agent/`, and console state is under `console/`. Gateway and workspace credentials are copied to `keys/` for two read-only file mounts, not stored in `./.oma/.env` or a shared Docker volume. Console signing/encryption keys stay in console storage.
- `sudo oma upgrade --bundle FILE` upgrades an existing installation, restoring the private state snapshot on failed startup.

The native console and agent listen on host loopback. Use a separate local reverse proxy for remote access. Set distinct ports in every installation; don't share the same project, key files, or account between development and production.

## Catalog apps

Run `oma apps` from the same working directory. `oma apps init` initializes the bundled catalog and Traefik under `./.oma/catalog-apps`; its Docker volumes use bind-backed storage under `./.oma/catalog-apps/volumes`. Use `oma apps catalog list`, `oma apps install wordpress`, `oma apps status`, and `oma apps backup --help`. Preview changes with `--plan --output json`. The agent and console do not manage the host Docker engine. The app-only `--home` flag remains available for explicitly selecting a legacy installation.

## Development and publishing

From the repository root, `make build-cli` installs locked dependencies and builds `oma-cli/dist/oma` for the current machine without installing it on PATH. Run `bun run typecheck` and `bun test` from `oma-cli/` to check CLI changes. The app manager and catalog were imported from `omactl` v0.1.0 (`cacffcfbc4562e3c0119bfcd57e03659ac984613`); compatibility schemas are in `schemas/`. `OMA_RELEASE_PUBLIC_KEYS` is optional and applies only to signed app catalog updates.

For full-stack development on macOS or Linux, run `make dev-install` from the source checkout as your normal user while dev is stopped. It builds and replaces the native Agent runtime from source each time, preserving the dev workspace, Console data, settings, and credentials. It does not start services. A failed build or setup keeps the previous runtime. Run it again after pulling Agent changes; `make dev` reuses the prepared runtime. Use Bun, uv, Git, and Docker with Compose and Buildx. uv runs the build with Python 3.14 and the locked `oma/` tooling project, using `./.oma/build-venv` for the tooling environment. Agent runtime dependencies remain in `oma-agent/`. The macOS Docker engine must let containers reach a Mac loopback listener via `host.docker.internal` (verified with Colima). Use a separate directory from released installs; local development runs as your user and does not replace production Linux process isolation.

`make dev` starts the foreground supervisor with console source Watch. Control+C stops that foreground session. `make dev-background` starts the same supervisor without Watch and returns when the console and its authenticated Agent connections pass readiness checks. Both commands reuse a ready session for the same checkout and wait for a verified shutdown before starting a new one. Run `./oma-cli/dist/oma status`, `stop`, or `restart` from the same checkout. Use `stop` for background sessions. `restart` starts a background session. Background supervisor output goes to `./.oma/logs/oma-supervisor.log`. Native workers write separate logs there. The development session runs until stopped or the host shuts down.

`make dev-clean` stops the session and removes its Compose containers without deleting `.oma/` or images. Foreground Watch syncs the Console’s application directories and Next.js configuration through separate paths. The container installs its own dependencies and generates its own build output. The Agent runs from the prepared runtime and needs a rebuild to pick up Agent source edits. Set `OMA_BIN` to an absolute executable path to skip rebuilding the CLI. `make dev-console` is still available without the Agent.

Camofox is off by default. To enable it, open **Apps → Camofox** in the full dev Console. It requires Docker Engine 28 or later and listens only on loopback (`OMA_CAMOFOX_PORT`, default `9377`). Enabling or disabling it briefly restarts Agent services. Stopping the stack or running `make dev-clean` keeps the setting for the next start; disable it in Apps to turn it off persistently.

A stack tag `vX.Y.Z` must match `oma/versions.yaml`; a CLI tag `oma-cli-vX.Y.Z` must match `oma-cli/package.json`. CI verifies both Linux architectures and publishes each channel independently:

| Channel | R2 index | Version directory in `R2_BUCKET` |
| --- | --- | --- |
| Stack | `versions/releases.json` | `versions/X.Y.Z/` — Agent archives, checksum sidecars, and `oma-native-stack.json` |
| CLI | `oma-cli/versions/releases.json` | `oma-cli/versions/X.Y.Z/` — CLI archives and `SHA256SUMS` |

The console image stays in GHCR and the stack manifest pins its digest. The workflow verifies public access to all version objects before updating the corresponding R2 index. There is no GitHub Releases fallback.

Configure `R2_BUCKET`, `R2_ACCESS_KEY_ID`, and `R2_SECRET_ACCESS_KEY` as Actions secrets. The R2 credentials need Object Read & Write permission on the release bucket. Set `R2_ACCOUNT_ID` and `R2_PUBLIC_URL` as Actions variables or secrets. For official releases, set `R2_PUBLIC_URL` to `https://release.openmarketing.agency`, not the S3 API endpoint, and allow index revalidation rather than forcing a CDN TTL. Tagged builds embed the configured URL in `oma`. Source tools and local builds also default to this domain; use `OMA_R2_PUBLIC_URL` only when intentionally targeting another HTTPS release base with a build that has no embedded URL. Offline bundles need no R2 configuration on the target host.
