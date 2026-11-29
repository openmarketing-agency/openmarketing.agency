# OMA CLI

The outer OMA image includes `oma`, the stack lifecycle CLI. See [Run OMA](../README.md#run-oma) for Compose usage. Run `oma setup`, `start`, `stop`, `restart`, `status`, `doctor`, `logs`, and `camofox` in the outer container. `status` and `doctor` accept `--output text|json`; progress goes to stderr. `oma --version` reports the CLI version independently of the stack image tag. There is no native stack downloader or binary updater.

## Catalog apps

`oma apps init` initializes the bundled catalog and runs Traefik, independently of the built-in services. Use `oma apps catalog list`, `oma apps install wordpress`, `oma apps status`, and `oma apps backup --help`. Review changes with `--plan --output json`. On a pinned instance, `oma apps update --check` compares against the catalog embedded in the current CLI; `oma apps update` applies catalog and app changes. Signed remote app catalog channels are opt-in and require trusted `OMA_RELEASE_PUBLIC_KEYS` configured when building the CLI.

In the outer container, use `docker compose … exec --user hermes oma oma apps …` to keep state owned by the native agent user. The app manager reuses `$HERMES_HOME/.oma`, including the old VM's catalog, volumes and backups. Direct app-only use outside the outer container can still target an existing `/opt/oma/omactl-data`, `~/.oma`, or a custom `--home`/`OMA_HOME`. The `omactl` compatibility launcher accepts `--json`; prefer `--output json` for new scripts.

## Development

From `oma-cli/`, run `bun install --frozen-lockfile`, `bun run typecheck`, `bun test`, and `bun run build --current` with Bun. The image packages the compiled CLI and its [native runtime assets](runtime/). The app manager and catalog were imported from `omactl` v0.1.0 (`cacffcfbc4562e3c0119bfcd57e03659ac984613`); compatibility schemas are in `schemas/`. `OMA_RELEASE_PUBLIC_KEYS` is an optional JSON array of PEM keys for signed app catalog updates only.
