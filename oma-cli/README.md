# OMA CLI

`oma` manages the [OpenMarketing.Agency stack](https://github.com/openmarketing-agency/openmarketing.agency) and the catalog apps formerly managed by `omactl`. The standalone binary is published separately from the stack. CLI installation does not use Docker, Bun, or Node.js. Stack installation requires root on x86-64 Debian or Ubuntu and installs Docker if missing.

## Install

Download `oma-cli-v<version>-linux-amd64.tar.gz` and `SHA256SUMS` from the same [`oma-cli-v*` release](https://github.com/openmarketing-agency/openmarketing.agency/releases). Run `sha256sum -c SHA256SUMS`, extract the archive, and run `sudo ./oma cli install` from the extracted directory. This copies the running binary to `/usr/local/bin/oma` (normally already on `PATH`) and doesn't edit shell profiles. It leaves an identical installation unchanged and refuses to overwrite a different binary. Use `sudo oma cli upgrade` for an existing managed installation.

Run `sudo oma install` to stage the native tools and images, `sudo oma setup` to prepare the private keys and stopped containers, and `sudo oma start` to launch the gateway, workspace service, console, and Camofox. Open `http://localhost:3000` on the install host to configure your model. These commands are safe to rerun; `sudo oma doctor` recommends the next step based on the current state.

- `oma cli status` or `oma --version`: show the local CLI version.
- `oma cli versions`: list published CLI versions.
- `oma cli updates`: compare the installed CLI with the latest stable CLI release.
- `sudo oma cli upgrade [version]`: verify and replace only `/usr/local/bin/oma` with a newer CLI.
- `oma versions`, `oma updates`, `sudo oma install [version]`, and `sudo oma upgrade [version]` manage the stack instead. The stack manifest does not pin or replace the CLI.

Read-only listings and status accept `--output json`. Progress goes to stderr.

The CLI discovers releases from the OMA R2 indexes, `versions/index.json` for the stack and `oma-cli/versions/index.json` for the CLI. Stack pins come from `versions/X.Y.Z.yaml` on the same public HTTPS base. There is no fallback to the GitHub API. GitHub Releases serves the archives and checksums once a version has been selected.

## Catalog apps

With Docker Engine and Compose available, use `oma apps init` to initialize the bundled catalog and run Traefik. This is separate from `oma install` and `oma setup`. Use `oma apps catalog list`, `oma apps install wordpress`, `oma apps status`, and `oma apps backup --help`. Review proposed changes with `--plan --output json`. On a pinned instance, `oma apps update --check` compares against the catalog embedded in the current CLI; `oma apps update` applies catalog and app changes. Signed remote catalog channels are opt-in and require a build with trusted `OMA_RELEASE_PUBLIC_KEYS`.

Existing instances keep their configuration, catalog, volumes and backups. Use the same `--home` or `OMA_HOME` if you chose a custom directory. Otherwise the CLI uses existing native stack state at `/opt/oma/omactl-data`, an existing `~/.oma`, or the native stack location for new instances on an installed native stack. The VM keeps its original `.oma` directory on the data disk. The compatibility launchers still accept `--json`; use `--output json` for new scripts. Switch existing systemd/launchd jobs to the unified CLI by running `oma apps schedule install` from the installed binary with the same user and app home. Only `oma cli upgrade` upgrades the binary; `oma apps self-update` reports the replacement command.

## Development and releases

From `oma-cli/`, use Bun 1.4.4: `bun install --frozen-lockfile`, `bun run typecheck`, `bun test`, `bun run build`. The build emits `dist/oma` for Linux AMD64, or for the build host with `bun run build --current`. The app manager and catalog were imported from `omactl` v0.1.0 (`cacffcfbc4562e3c0119bfcd57e03659ac984613`); the compatibility JSON schemas are in `schemas/`. The version is embedded from `package.json`. Set `OMA_R2_PUBLIC_URL` at build time to embed a public HTTPS base, or set it at runtime if no base was embedded. `OMA_RELEASE_PUBLIC_KEYS` is an optional JSON array of PEM public keys for signed app catalog updates.

Push `oma-cli-vX.Y.Z` matching `oma-cli/package.json` to publish the CLI archive and `SHA256SUMS` on GitHub. Stack releases use `vX.Y.Z` and are independent. The CLI workflow then publishes `oma-cli/versions/X.Y.Z.json` to R2 and adds the version to `oma-cli/versions/index.json`. Set Actions variable `R2_PUBLIC_URL` to the public HTTPS base serving both catalogs; the tag build embeds it. Configure Actions secrets `R2_BUCKET`, `R2_ACCESS_KEY_ID`, and `R2_SECRET_ACCESS_KEY` (bucket-scoped read/write credentials), plus secret or variable `R2_ACCOUNT_ID`. If the catalog job fails after a successful GitHub Release, rerun the failed job.
