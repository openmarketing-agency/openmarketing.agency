# Open Marketing Agency

> [!NOTE]
> OMA is still in active development. Features and setup instructions may change.

OMA is a self-hosted workspace for marketing campaigns and tool connections. The stack includes the [Next.js console](oma-console/) and [OMA Agent (Hermes)](oma-agent/). The [`oma` CLI](oma-cli/) manages one Traefik ingress for the Console and public routes from optional catalog apps. The agent runtime preserves existing workspace records and profiles and ships the OMA Agent starters, not repository campaign templates or skills.

New to the codebase? See the [architecture and workflow diagrams](docs/architecture.md).
For a public Console address, see [hosting modes](docs/hosting-modes.md). For catalog app domains, see the [ingress guide](docs/ingress.md).

## Run OMA

`oma-cli` runs OMA Agent's Gateway, headless Kanban API, and Workspace API under its own supervisor. Next.js runs in Docker, with optional Camofox in a separate container. The Console does not get the Docker socket. The native Agent has the installing user's existing OS permissions. No model key is required at startup.

### Released stack

Use a standalone [OMA CLI release](oma-cli/README.md#install-and-manage) that supports user-owned stack installs. Install Docker Engine and Compose v2 separately. OMA needs a local rootful Docker engine that your account can access without `sudo`; check with `docker info` and `docker compose version`. **Access to a rootful Docker daemon is effectively root access on the Docker host.** Run only trusted Agent workloads, and install OMA under a [dedicated non-admin account](oma-cli/README.md#run-oma-under-a-dedicated-account) rather than your everyday login. On Linux, `oma install` unpacks the release with the first `python3` on `PATH`, which must be Python 3.12 or later. Debian 12 (3.11) and Ubuntu 22.04 (3.10) need a user-level Python 3.12, for example `uv python install 3.12 && ln -sf "$(uv python find 3.12)" ~/.local/bin/python3` with `~/.local/bin` ahead of `/usr/bin` on `PATH`. On macOS, use a release with a native macOS artifact and a local Docker VM with Engine 28 or later, project directory sharing, and `host.docker.internal` access to the host Agent. See the [host requirements](oma-cli/README.md#host-requirements-and-lifecycle).

```sh
./oma cli install       # From the verified CLI archive; installs ~/.local/bin/oma
export PATH="$HOME/.local/bin:$PATH"
mkdir -p "$HOME/oma-project"
cd "$HOME/oma-project"
oma install            # Prepares the stack in this directory; does not start it
oma start
oma status
```

Run stack commands from the same project directory as its owner, without `sudo`. The native supervisor and Agent run as your user; the Console runs in Docker with your UID/GID. The Console defaults to `http://localhost:3000`; create the owner privately before configuring a [public hosting mode](docs/hosting-modes.md). Optional operator settings go in `.oma/config.yaml` ([example](config.example.yaml)). After editing it, run `oma stop`, `oma reconfigure`, then `oma start`. Gateway (`18642`), Workspace (`18643`), and Kanban (`19119`) listen on loopback. Use `oma doctor` or `oma logs console --follow` for troubleshooting.

The installer uses `https://release.openmarketing.agency` for online installs, update checks (`oma updates`), and upgrades (`oma upgrade`). For a bundle-format release, OMA downloads one matching stack archive and loads the Console image from it; it does not pull OMA Console from GHCR. Pass `X.Y.Z` to select a specific release. For offline use, keep the stack archive and its `.sha256` sidecar together and pass `--bundle /path/to/archive.tar.gz`. The bundle includes the native Agent and Console image, not the CLI or third-party images. See the [bundle instructions](oma-cli/README.md#offline-bundles).

**Administrator-managed stacks:** Existing `/opt/oma` installations still use `sudo /usr/local/bin/oma` for stack commands. To install the system CLI from the verified archive, run `sudo ./oma cli install`. See [administrator-managed installs](oma-cli/README.md#administrator-managed-installs) for directory selection and permissions. Do not run the user-owned stack with `sudo`.

### Start automatically after a reboot

From the installation directory, run `oma service enable` to opt in. Enabling does not start or stop the stack immediately; run `oma start` if you want it running now. Without the service, Docker may restart the Console on its own, but the Agent, Workspace, Kanban, and any enabled tunnel connector will stay down until you start OMA.

- **Linux (systemd):** A user-owned stack starts at boot if lingering is enabled, or at first login otherwise. If OMA cannot enable lingering, it prints the command to run. Administrator-managed stacks start at boot.
- **macOS (launchd):** A user-owned stack starts at login. Configure Docker Desktop or your Docker VM to start at login too. Administrator-managed stacks start at boot and require Docker to be available without a user login.

Use `oma service status` to check the setting and `oma service disable` to remove automatic startup. For administrator-managed stacks, use `sudo /usr/local/bin/oma` in place of `oma`. The service is not available for source checkouts. See the [CLI lifecycle guide](oma-cli/README.md#host-requirements-and-lifecycle) for details.

### Build from source

For full-stack checkout development on macOS or Linux, use Bun, uv, Git, and local Docker with Compose and Buildx. uv selects Python 3.14 for the dev build independently of the system `python3`. Run these from the repository root as your normal user, not with `sudo`. Build a production Agent archive on the target OS and architecture.

```sh
make build-cli     # Build the checkout CLI at oma-cli/dist/oma
make build-console # Build only the console; no agent or CLI build
OMA_BUILD_VERSION=X.Y.Z OMA_BUILD_OUT=/path/to/output make build-agent
make dev-install   # Rebuild the stopped dev Agent from the checkout; keep dev data
make dev           # Foreground stack with console hot reload; Ctrl+C to stop
make dev-background # Same stack and hot reload in the background; returns when ready
./oma-cli/dist/oma status # Check the local supervisor
./oma-cli/dist/oma stop   # Stop either dev mode
make dev-clean     # Stop and remove dev containers; keep .oma data and images
make clean-docker-dry-run # Preview a Docker reset for this checkout
make dev-console   # Standalone console development, without the local agent
```

For a shorter way to run the built CLI, load the `oma-dev` alias in your current Bash or Zsh session:

```sh
eval "$(make -s oma-alias)"
oma-dev status --output json
```

Use `oma-dev` from the repository root. `make oma-alias` only prints the alias; it does not build the CLI, edit shell startup files, or replace an installed `oma` command.

On both macOS and Linux, checkout and release installations use the same native supervisor, readiness checks, incident monitoring, and manual start and stop commands. The checkout builds its artifacts locally and adds Console source Watch. Both use local Docker. On macOS, Docker reaches the host Agent through `host.docker.internal`; on Linux, the Console uses host networking. Use separate directories, ports, and credentials for concurrent installations. See the [checkout Docker and migration requirements](oma-cli/README.md#development-and-publishing).

On a Mac the Agent is a macOS process; only Docker's Linux containers run in the Docker VM. Agent profiles are not OS sandboxes.

After pulling Agent changes, stop `make dev`, run `make dev-install`, then start `make dev` again. `make dev-install` builds a fresh runtime without deleting the workspace, Console data, settings, or credentials. An ordinary `make dev` restart reuses the prepared runtime.

The OMA supervisor owns the native Gateway. Checkout dev and installed OMA use the same ports: Gateway `18642`, Workspace `18643`, and Kanban `19119`. Override them with `ports.gateway`, `ports.workspace`, and `ports.dashboard` in `.oma/config.yaml`. Clients can reconnect to the Gateway, but they do not start a detached replacement when the stack stops. If startup reports that a port is already in use, check which process owns it rather than stopping all Hermes gateways.

After changing the Workspace port, use **Campaign → Tools → Sync tools** for existing campaigns with OMA-managed or registered External MCP connections. This updates the Workspace URLs saved in their Hermes profiles.

Preview with `make clean-docker-dry-run`, then run `make clean-docker` by itself to apply. It stops the current checkout's dev stack and removes identifiable OMA containers, tunnel resources, networks, volumes, and unused OMA Console images, including leftovers from stopped OMA projects on the same local Docker daemon. It keeps other active projects, unrelated Docker resources, shared upstream images, and host files under `.oma`. **Data stored only in a removed Docker volume is deleted.** For bind-backed volumes, only the Docker registration is removed; the directory and its files are kept.

If setup is blocked by stale catalog volume registrations and the original state and backing directories are already gone, this reset clears those registrations so you can retry setup from scratch. It does not recover missing data or reset a saved installation; use the app manager for normal lifecycle operations on existing apps.

### Data and existing installs

CLI installations store the versioned agent runtime in `./.oma/agent-runtime/releases/`, Hermes profiles and workspace records in `./.oma/agent`, console SQLite and keys in `./.oma/console`, and optional app state in `./.oma/catalog-apps`. The console gets its own data bind and two read-only service key files from `./.oma/keys/`; it does not mount agent state. Docker-agent installations and bundles are no longer supported; `oma` does not convert or remove their files.

Full-stack startup prepares the bundled Traefik and catalog if they have not been initialized. Install optional apps from the Console or with `oma apps install`. A full `oma stop` (or Ctrl+C in `make dev`) stops this installation's Traefik and catalog apps without deleting their data. Startup restores apps marked to run; apps explicitly stopped with `oma apps stop` stay off. The Console does not mount the Docker socket; the native Agent has its OS account's permissions, including any Docker access.

Create the installation's single account at [http://localhost:3000/register](http://localhost:3000/register). If you forget its password, run `oma reset-password` on the host. On the first sign-in after setup is enabled, enter the provider, model, HTTPS base URL, and API key, and choose a shared reasoning effort. After both agents sync, enter a website or GitHub repository link. The console saves it in SQLite and starts the onboarding Kanban board. Follow brand, market, and social research on the progress page, then review the playbook and draft campaigns. Select **Confirm plan** to finish setup. Campaigns are installed paused so you can connect any needed tools before choosing **Resume campaign**. If the agent connection is unavailable, retry with the saved link. You can skip setup and go straight to Campaigns. The signed-in [agent onboarding backup](http://localhost:3000/onboarding-backup) retains the previous conversation flow.

Run `oma apps doctor` to check the optional catalog and `oma logs agent --follow` to inspect agent activity.

Chat stays open on the right on desktop. On narrower screens, use **Open chat** to switch to the conversation. **Agent activity** in the panel shows public agent messages, reported token counts, and errors. The Campaigns dashboard follows onboarding after confirmation.

The panel uses oma-agent’s default profile. The full stack supplies its gateway address and default-profile key automatically. Use **Chat history** to reopen a saved conversation and **New chat** to start another. The workspace and each campaign have separate histories in oma-agent, which the console reads through the Hermes Sessions API. Existing links to the former chat page open the panel on Campaigns. While oma-agent is working, use **Send guidance** to steer the current turn at its next tool boundary. If the turn cannot accept the message or finishes before using it, the composer keeps the guidance available as a follow-up.

Open **Settings → Default and maintenance agents** to change the model or provider base URL, rotate the API key, or set the shared reasoning effort. The console writes `agent.reasoning_effort` to both saved records and syncs it to their Hermes profiles. **Provider default** leaves effort selection to Hermes and the model, while **None** asks Hermes to disable reasoning. The console forwards a submitted API key to both profiles through the authenticated internal workspace API. Hermes stores it in each profile’s credential file. The YAML uses a `model.api_key` reference such as `${OPENROUTER_API_KEY}`. The console needs no key in its `.env`. Start a new chat after changing the model or reasoning effort.

Open **Settings → Channels** to link your personal WhatsApp account or connect Telegram, Discord, or Slack for direct chats. Each connection has a setup guide. [Channel setup instructions](oma-console/README.md#messaging-channels)

Use [Campaigns](http://localhost:3000/dashboard) to open a campaign. Its **Progress** tab shows Kanban tasks by status, with assignees, blockers, run attempts, and results. It also shows scheduled jobs with their latest and next runs, plus recent publication statuses. Expand a task to see recorded events. Progress refreshes about every 12 seconds while the tab is visible. The campaign list shows the saved lifecycle and Kanban counts on page load.

Select **Edit schedule** beside a job in **Progress → Scheduled jobs** or **Agents → Scheduled work**. Choose a calendar schedule, an interval, a one-time run, or a custom expression. You can set a timezone and limit the number of runs for recurring work. Saving pauses a running campaign, saves and syncs the change, then resumes the campaign once sync succeeds. If sync fails, the campaign stays paused. An already-paused campaign syncs and stays paused. Draft campaigns save changes for first start, when recurring jobs may run once immediately.

**Progress → Agent activity** lists campaign chat, Kanban worker sessions, scheduled jobs, and delegated sessions. Filter by activity type or agent, open a session to read its transcript and tool calls, or select **Runtime logs** for log records tagged with that session ID. Worker logs, scheduled-job output, and the campaign agents’ log files can also be opened directly from the activity list. The first page and open details refresh while visible.

Activity comes from the runtime’s retained history. Shared Hermes logs appear only when they can be attributed to a campaign session. Old sessions or output removed by Hermes retention, and historical work without campaign or session links, cannot be recovered here. The console omits hidden prompts and private model reasoning and redacts credentials before returning activity.

The console uses the board identified by `kanban_board` in `campaigns/<id>/config.yaml`. Older configs with only `kanban_board_name` can use a unique board name. The agent runtime reads the authenticated Kanban dashboard API on loopback; the console reads progress from the agent.

To use Composio, enter its MCP URL and API key in agent setup or **Settings**, and connect your accounts in the Composio dashboard. The default agent record stores the shared router setup under `integration_connections.composio` with a `${COMPOSIO_API_KEY}` reference. The key stays in profile credentials and is inherited by campaign profiles that use the shared router. In **Settings**, leave the key blank to keep the saved one.

A campaign’s **Plan** tab shows its goals and ordered steps. Its Overview ends with a one-line task tally (done, in progress, to do, needs attention); each count opens the campaign’s task list on that group (`?view=tasks&status=done`). **Tools** lists the campaign’s declared integrations. Use **Open Composio Connect** when a toolkit needs account authorization. An integration can use a managed deployment, Composio, or an [operator-approved External MCP endpoint](docs/environment-variables.md#external-mcps-for-campaigns). Choose **No connection** to keep the campaign integration disconnected without revoking the account’s authorization in Composio. **Start campaign** applies the saved connections to the Hermes profiles. While a started campaign is open, on any tab, a saved tool change syncs by itself shortly after it is made once every tool is connected (a running campaign pauses briefly while its agents update). While a tool isn't connected, the change waits: the Overview's alert for that tool says so and offers **Sync now**, and connecting the tool syncs it automatically. A chip beside the campaign's state shows **Tools connected**, how many tools aren't connected, **Syncing tools…** or **Tool sync failed**, and opens **Tools**; **Start** and **Resume** turn into **Connect tools to start** (or resume) while a tool isn't connected. An integration with no connection blocks starting and resuming: connect every integration the campaign keeps, or remove the ones it shouldn’t use (**Remove from campaign** on the connect step, or the bin button on each tool in **Tools**, beside **Add tool** in its header). Use `integration_connections`, not `mcp_servers`, to author campaign connections.

The Tools view checks exact Composio toolkits for accounts connected in Composio. The agent remembers each answer (a connected toolkit for 5 minutes, an unconnected one for 30 seconds), so opening campaigns and tabs doesn't ask Composio each time; **Check again**, and coming back after opening Composio to sign in, ask Composio afresh. A Tools connection refresh can save Composio as the default for a declared integration with an active account and no saved source. Explicit sources and disconnects take precedence. One shared Composio entry lists the apps that use it and can coexist with other sources. Switching the last Composio app to another source removes that entry. Syncing removes the inherited router and its unused key from the campaign profiles. The shared router can still expose apps beyond those selected, and direct writes through it do not go through OMA publication approval.

The managed Analyst collects analytics every six hours for running campaigns. It reads relevant connected sources through authorized read-only tools and uses verified properties or accounts. Use **Refresh data** to queue a collection in any running campaign, including those in `control` mode. After upgrading, use **Sync saved agent changes** in a campaign’s Agents section to apply the updated analyst guidance.

A campaign uses the default agent’s model when its model fields are blank. Deploying or syncing the campaign applies the default profile’s saved model and credential to agents that inherit it. Open a campaign’s **Setup** tab and choose **Change** under **Model** to enter an override, or **Use the workspace model** to clear it. Use a provider supported by oma-agent, or `custom` for an OpenAI-compatible endpoint. Enter the campaign’s API key with the HTTPS base URL when the override needs its own credential.

Starting a campaign or saving its run settings uses the private `POST /workspace/campaigns/<id>/sync` endpoint to update installed Hermes profiles. In an OMA agent record, `integration_connections` is optional: omit it to inherit the campaign, or override a declared integration by ID. Use `null` to opt out of an MCP connection. Managed app destinations remain campaign-owned. Sync writes the resulting `mcp_servers` only to the Hermes profile, not the OMA agent record.

The campaign conversation stays available as you move between campaign sections. Use it to discuss the plan or request changes. Every message is sent to oma-agent’s default profile with the saved campaign ID.

Trusted processes with access to the agent data can edit `./.oma/agent/oma/agents/{default,maintenance}/config.yaml` and then call `POST /workspace/agents/<id>/sync` on the loopback Workspace API with JSON `{}` or `{"revision":"<sha256 of saved YAML>"}`. Requests require the workspace bearer token; `oma-cli` supplies its read-only copy to the console. To apply an API key with a staged provider selection, include `"env": {"HERMES_MODEL_API_KEY": "<provider API key>"}` alongside the exact saved revision. For the default agent, `"COMPOSIO_API_KEY"` is accepted once its record has the Composio MCP server. The endpoint applies the saved model and reasoning settings. Authenticated callers can also supply named profile credentials explicitly in `env` for agent or campaign sync. Values are passed to the native sync process over standard input. `409` means the saved file changed before it could be applied.

Use **Start campaign** after setting up its tool connections. The first start creates the campaign’s board and agent profiles, syncs its settings, and resumes work. The same control becomes **Pause campaign** while running and **Resume campaign** when paused. Resume reuses the installed board and profiles.

Save plan, model, and publishing changes from their campaign sections. A draft keeps edits for its first start. For an installed campaign, the console pauses running work, syncs the saved revision, and resumes after sync succeeds. A failed sync leaves the campaign paused for review. Campaign chat also checks for changes to saved campaign and agent files when the turn completes in the open chat. Use **Sync saved agent changes** in Agents to retry or apply agent files edited elsewhere.

Trusted local callers can also pause or resume with `PUT /workspace/campaigns/<id>/lifecycle`. A `202` response with `state: pausing` means work is still stopping. Resuming requires a configured model. Neither agent sync nor lifecycle checks integration catalog membership, brand evidence, or provider connections. Send the current `revision` to guard a lifecycle change against concurrent edits.

In **Approvals**, review the exact publication revision, account, content, attachments, and reply target. The console reads `GET /workspace/campaigns/<id>/publications` with optional `before` and `limit` query parameters. The private `POST /workspace/campaigns/<id>/publications/<publication-id>/approve` endpoint receives the reviewed revision and the signed-in operator's ID, then queues the publisher. A stale revision returns `409`.

The **Calendar** shows every saved publication on the day it goes live (its `scheduled_at`) or went live (once published), in your browser's time zone, and lists older open publications with no release time. Every save must include `scheduled_at`, the exact go-live time (drafts too; the current time means as soon as approved): the orchestrator puts it on each publication task and the writer saves it. Agents read the times already taken with `hermes --run-module hermes_cli.oma_campaigns.publications calendar --days N`. The console reads `GET /workspace/calendar?start=<iso>&end=<iso>[&campaign=<id>]` (at most 62 days; `GET /api/workspace/calendar` serves the same data to a signed-in user). Move a draft, a publication awaiting approval, or a held approved release with `POST /workspace/campaigns/<id>/publications/<publication-id>/schedule` (`revision`, `schedule_version`, `status`, `scheduled_at`); `post-now` releases it at once.

**Brand Authority directory listings.** Run `hermes --run-module hermes_cli.oma_campaigns directories --automated` to find supported submission routes. Connect **Gmail** through Composio in **Campaign → Tools**, add **Toolfound MCP** for its route, then sync. OMA reuses the connected inbox where the directory supports agent verification and follows the submission until the directory confirms the listing. [Directory workflow](oma-agent/oma-bundle/skills/oma/oma-campaigns/references/directory-listings.md) · [Bundled directory catalog](oma-agent/hermes_cli/oma_campaigns/schemas/directory-catalog.json)

**Product launches.** Launch boards are kept apart from directories. Run `hermes --run-module hermes_cli.oma_campaigns launches` to see the free boards OMA launches on: Product Hunt (through the Product Hunt MCP), TinyLaunch, Toolfound, SaaS Page, LaunchOnIt, DevHunt, Fazier and Peerlist. A person approves every launch, in every campaign mode; OMA signs in, books the free launch day, follows it, and sends the launch page through the connected chat once it is live. `launch-list` shows each launch page. [Launch workflow](oma-agent/oma-bundle/skills/oma/oma-campaigns/references/product-launches.md) · [Launch catalog](oma-agent/hermes_cli/oma_campaigns/schemas/launch-catalog.json)

The native Agent reads and writes brands, playbooks, campaigns, and agent records under `.oma/agent/oma/` in the project directory. Current agent versions save the shared brand and playbook in `brand/config.yaml` and `playbook/config.yaml` under the workspace directory. Brand pages show saved knowledge, channels and launches, research reports, documentation, and public integration evidence. **Assets** shows the palette and previews declared screenshots, logos, illustrations, icons, backgrounds, images, and supported fonts. Open an image at full size, follow a screenshot’s source page, or download a declared file up to 10 MiB. Campaign overviews show the shared brand and playbook, goals, plans, and saved agents. Open a campaign’s **Agents** tab to see the team, assigned models and tools, and scheduled work. Select an agent to open its profile. Brand details and playbook strategy edits update their YAML. Brand knowledge edits update the referenced Markdown file when the brand declares one. The dashboard lists campaigns once oma-agent has saved them.

The console serves [API documentation](http://localhost:3000/docs) and a [database readiness endpoint](http://localhost:3000/health/ready).

Press Ctrl+C to stop `make dev` or `oma dev`. For an installed stack, use `oma start --foreground` for the same behavior; plain `oma start` still runs in the background. Repeated Ctrl+C presses do not cut the shutdown short: the command waits for its containers and native Gateway to stop. Before copying persistent data from a background stack, run `oma stop` from the installation directory (use `sudo /usr/local/bin/oma stop` for an administrator-managed stack).

### Optional Camofox

You can enable or disable Camofox from **Settings → Agents** or the first **Set up your agents** screen in a native installation. The Console shows host progress while the agent profiles are synced. The CLI commands below manage the same setting.

Camofox is off by default. The CLI uses a digest-pinned image and publishes its port on host loopback only (default `9377`). Enabling it installs the Hermes Camofox plugin where missing, enables the toolset, and writes the managed endpoint and key privately for eligible `default`, `maintenance`, and installed campaign agents. It also updates the saved OMA agent records so a later sync keeps the tool setting. Agents can opt out via `agent.disabled_toolsets: [camofox]`. The Console never receives the key.

```sh
oma camofox enable
oma start camofox
oma camofox status
```

`oma camofox disable` stops the service, removes the managed URL and key from agent profiles, removes `camofox` from their enabled toolsets, and disables the plugin without uninstalling it. Both commands leave separately configured endpoints and the built-in `browser` toolset alone. Re-running either command reconciles installed agents without applying unrelated saved edits. `oma stop camofox` is temporary and does not change agent settings.

## Release

A `vX.Y.Z` stack tag must match [the build manifest](oma/versions.yaml). For now, stack releases, standalone CLI releases, and CI run on Linux amd64 only. The checksummed stack bundle contains the Agent, the matching Console Docker image, and the stack manifest. The stack workflow does not publish an Agent-only archive or a Console registry image. Its [GitHub Release](https://github.com/openmarketing-agency/openmarketing.agency/releases) links to the R2 download. Standalone CLI binaries publish independently from `oma-cli-vX.Y.Z` tags. See [release paths and publisher configuration](oma-cli/README.md#development-and-publishing). `bash oma/build.sh check vX.Y.Z` validates the build pins without publishing.

OMA is distributed under the [Apache License 2.0](LICENSE). Individual skills may include their own license notices.
