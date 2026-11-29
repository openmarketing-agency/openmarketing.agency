# Open Marketing Agency

OMA is a self-hosted workspace for marketing campaigns and tool connections. The stack includes the [Next.js console](oma-console/) and [OMA Agent (Hermes)](oma-agent/). The [`oma` CLI](oma-cli/) also manages optional catalog apps and their Traefik ingress. The agent runtime preserves existing workspace records and profiles and ships the OMA Agent starters, not repository campaign templates or skills.

New to the codebase? See the [architecture and workflow diagrams](docs/architecture.md).

## Run OMA

OMA runs as one privileged outer Compose service, `oma`, with its own Docker daemon (no host socket). It runs the locally built OMA Agent, headless Kanban API, and workspace service natively inside the outer container. Its private Docker daemon runs the console, optional Camofox and catalog apps. No model login or API key is required at startup.

For local builds, use Docker Engine with Compose 2.24.4+, Buildx, Bun, and Python 3. On macOS, use a Linux Docker VM such as Colima with the checkout shared to it. No `sudo` is required when your Docker client can already run containers.

If `docker buildx version` fails on a Homebrew/Colima setup, install the plugin with `brew install docker-buildx`. If Docker still cannot find it, add `$(brew --prefix)/lib/docker/cli-plugins` (with the prefix expanded) to `cliPluginsExtraDirs` in your Docker CLI config, preserving any existing settings. Verify `docker buildx version` before running Make.

```sh
make dev         # Foreground; bind-mounted console source with hot reload
make production  # Build the outer image, then start in the background and wait for readiness
make dev-console # Optional console-only development, with no local agent or workspace
```

Run Make from the repository root. By default the Compose project, service, outer container and built image are all named `oma`. The two stack targets share that name and state; to run both at once, set distinct `COMPOSE_PROJECT_NAME`, `OMA_IMAGE` and host ports in your shell. Compose reads `.env` for deployment settings; see [`.env.example`](.env.example). Dev uses generic Node and caches `npm ci` by the lockfile in a Linux-only volume; `.next` has a separate volume. Recreate the nested console with `oma restart console` after changing the lockfile, and rebuild the outer image after changing agent or CLI code.

The outer logs identify services as they start and pass their readiness checks. If `make dev` attaches to an already-running container, it first shows recent output from that container. On a cold dev boot, the console may take longer while installing Node dependencies. `OMA is ready` includes the console URL; it does not require or test model-provider credentials. For the Next.js server's own output, use `docker compose --project-directory . -f oma/compose.yaml -f oma/compose.dev.yaml exec oma oma logs console --follow` in a second terminal.

For a published outer release, set `OMA_IMAGE` to `ghcr.io/openmarketing-agency/oma:vX.Y.Z` or `ghcr.io/openmarketing-agency/oma@sha256:…`. Pull only that image, then start with Compose:

```sh
docker pull "$OMA_IMAGE"
docker compose --project-directory . -f oma/compose.yaml up -d --pull never --wait
```

Use that same Compose prefix for `exec oma oma doctor`, `exec oma oma logs agent`, or `down`. For dev add `-f oma/compose.dev.yaml`. The outer startup runs setup then start. Inside a running `oma` container, `oma setup` reuses native settings and keys and creates missing children without starting them; `oma start`, `stop`, and `restart` accept an optional `agent`, `console`, or `camofox` target. `oma status` and `oma doctor` accept `--output json`; doctor exits nonzero until enabled services are ready. `oma stop` leaves the outer engine alive so services can be restarted without recreating the outer container. `oma --version` reports the CLI version.

### Data and existing installs

The full stack uses one Docker volume named after the Compose project (`oma` by default), at `/opt/data`. It holds Hermes profiles, workspace records, console SQLite and keys, and the private engine under `/opt/data/.docker-engine`, including nested app volumes. With Colima this stays on the Linux VM disk, not in the Mac checkout. The console sees only its own data directory and a read-only `/run/oma-console` mount. `make dev` also mounts `oma-console/` for hot reload; `make dev-console` keeps its separate database at `.oma/console-only/`. Treat backups as private. `down` preserves the named volume; `down -v` removes the entire named volume, including catalog app data.

**Existing `oma_data` volume.** Set `OMA_DATA_VOLUME=oma_data` in the shell or `.env` before starting with the new configuration if you want to keep using that volume. Docker does not rename or migrate it automatically; without the override a new `oma` volume starts empty.

**Use a persistent Linux directory instead.** On an Agent37 **VM** (not the default sandbox), or another Linux Docker host, use [the bind override](oma/compose.bind.yaml). It replaces the named volume with one bind of a directory on the Docker host. Use an existing local Linux filesystem or a mounted block disk formatted with a supported filesystem such as ext4, not NFS, SMB or an S3 mount. For example, with the image already built or pulled, run on the Agent37 VM:

```sh
export OMA_STATE_DIR=/home/node/.oma
mkdir -p -m 700 "$OMA_STATE_DIR"
docker compose --project-directory . -f oma/compose.yaml -f oma/compose.bind.yaml up -d --pull never --wait
```

Reuse both Compose files for lifecycle commands. For dev on a Linux host, list `oma/compose.dev.yaml` **after** the bind override to add the console source mount. Use a separate state directory for each instance.

**Older Docker installs.** New defaults do not automatically import `<old-project>_vm-data` or a prior checkout `.oma/` and `<project>_engine`. Stop all old writers and back up your original stores before switching. For an old sibling stack with separate console and gateway state, the following historical importer works on a Linux-backed copy of the old agent data. Preserve any explicit console signing and integration keys in the console backup as mode `0600` files named `.signing-key` and `.integration-key`:

```sh
project=oma-local                     # The previous project's name, not the new default
console_backup=/absolute/path/to/console-backup
image=oma                              # Or a pulled outer image tag/digest

docker volume inspect "${project}_vm-data" "${project}_console-gateway-key" >/dev/null
docker run --rm --network none \
  --mount "type=volume,src=${project}_vm-data,dst=/opt/data,volume-nocopy" \
  --mount "type=bind,src=$console_backup,dst=/legacy/console,readonly" \
  --mount "type=volume,src=${project}_console-gateway-key,dst=/legacy/gateway,readonly,volume-nocopy" \
  "$image" migrate-legacy
```

The importer preserves SQLite and keys byte-for-byte and refuses an existing destination or conflicting gateway key. Before restoring a copy into the new volume, checkpoint and convert any WAL-mode console database to `DELETE` journal mode offline; the console refuses to switch it at startup. Restore catalog apps from their own backups. Keep the original stores until you have verified the restored data. If retaining Kanban work from an older hostname, drain the old workers and reconcile their outstanding claims before resuming.

Historical native-host archives and their metadata are unchanged, but do not run in-place migrations from them using the current CLI. Treat `/opt/oma/oma-agent-data`, `/opt/oma/oma-console-data`, `/opt/oma/keys.txt`, and `/opt/oma/omactl-data` as separate legacy stores. Back them up before any explicit data transfer. Keep the old native stack off while preparing a separate container project; restore data and keys into a disposable copy first, and restore catalog apps via their own backups. Mounting the entire old `/opt/oma` over the new image would hide the runtime, not migrate it.

If the old agent data was mounted at a non-default path, dependency generations and catalog containers can contain absolute paths into that mount. Prepare a backup or clone, not an in-place rewrite. On that copy, move `installs/` aside before starting the outer image so its bundled Python environment is selected; keep the old directory for rollback and reinstall any optional plugin dependencies through the agent. Recreate catalog containers from their retained definitions if their old bind paths no longer resolve. Do not delete the original volume.

The headless Kanban API is available on loopback host port `9119` (no Hermes dashboard UI), the authenticated gateway on `8642`, and optional catalog ingress on `18080`. Initialize optional apps explicitly with `oma apps init --channel pinned --http-port 9080`. Configure model providers and keys in the console after signing in.

Create the installation's single account at [http://localhost:3000/register](http://localhost:3000/register). On the first sign-in after setup is enabled, enter the provider, model, HTTPS base URL, and API key, and choose a shared reasoning effort. After both agents sync, enter your project website, GitHub repository, or both. The console saves the links in SQLite and sends the questions and answers to oma-agent. If the agent connection is unavailable, retry from project setup. You can skip setup and go straight to Campaigns. Existing accounts can open project setup from Campaigns. The signed-in [agent onboarding backup](http://localhost:3000/onboarding-backup) retains the previous conversation flow. Sign in again at [http://localhost:3000/login](http://localhost:3000/login). Use these commands to check the optional catalog and start a local chat:

```sh
docker compose --project-directory . -f oma/compose.yaml exec --user hermes oma oma apps doctor
docker compose --project-directory . -f oma/compose.yaml exec --user hermes oma oma-agent chat
```

Chat stays open on the right on desktop. On narrower screens, use **Open chat** to switch to the conversation. **Agent activity** in the panel shows project setup status, public agent messages, and reported token counts or errors. Answer setup prompts in the panel or choose **Retry setup** after a failure or cancellation to start a fresh attempt with the saved links.

The panel uses oma-agent’s default profile. The full stack supplies its gateway address and default-profile key automatically. Use **Chat history** to reopen a saved conversation and **New chat** to start another. The workspace and each campaign have separate histories in oma-agent, which the console reads through the Hermes Sessions API. Existing links to the former chat page open the panel on Campaigns. While oma-agent is working, use **Send guidance** to steer the current turn at its next tool boundary. If the turn cannot accept the message or finishes before using it, the composer keeps the guidance available as a follow-up.

Open **Settings → Default and maintenance agents** to change the model or provider base URL, rotate the API key, or set the shared reasoning effort. The console writes `agent.reasoning_effort` to both saved records and syncs it to their Hermes profiles. **Provider default** leaves effort selection to Hermes and the model, while **None** asks Hermes to disable reasoning. The console forwards a submitted API key to both profiles over the private workspace socket. Hermes stores it in each profile’s credential file. The YAML uses a `model.api_key` reference such as `${OPENROUTER_API_KEY}`. The console needs no key in its `.env`. Start a new chat after changing the model or reasoning effort.


Use [Campaigns](http://localhost:3000/dashboard) to open a campaign. Its **Progress** tab shows Kanban tasks by status, with assignees, blockers, run attempts, and results. It also shows scheduled jobs with their latest and next runs, plus recent publication statuses. Expand a task to see recorded events. Progress refreshes about every 12 seconds while the tab is visible. The campaign list shows the saved lifecycle and Kanban counts on page load.

**Progress → Agent activity** lists campaign chat, Kanban worker sessions, scheduled jobs, and delegated sessions. Filter by activity type or agent, open a session to read its transcript and tool calls, or select **Runtime logs** for log records tagged with that session ID. Worker logs, scheduled-job output, and the campaign agents’ log files can also be opened directly from the activity list. The first page and open details refresh while visible.

Activity comes from the runtime’s retained history. Shared Hermes logs appear only when they can be attributed to a campaign session. Old sessions or output removed by Hermes retention, and historical work without campaign or session links, cannot be recovered here. The console omits hidden prompts and private model reasoning and redacts credentials before returning activity. Rebuild both the outer image to enable this view on an existing installation.

The console uses the board identified by `kanban_board` in `campaigns/<id>/config.yaml`. Older configs with only `kanban_board_name` can use a unique board name. The agent runtime reads the authenticated Kanban dashboard API on loopback. The console keeps progress in oma-agent and needs the updated outer image to display it.

Agent setup requires a Composio MCP server. During setup, or later in **Settings**, paste the MCP URL and API key from your Composio dashboard, such as `https://connect.composio.dev/mcp`. Connect your apps in Composio itself. The console saves the server to the default agent’s record as `mcp_servers.composio` with a `${COMPOSIO_API_KEY}` header reference. The key prefix picks the header: a project key (`ak_`) uses `x-api-key`, and a consumer key (`ck_`) uses `x-consumer-api-key`. The key travels only in the default agent’s private sync request and is stored in that profile’s credentials. The maintenance agent doesn’t receive it. In **Settings**, leave the key blank to keep the saved one.

A campaign’s **Tools** tab shows the `integrations` list from its saved `campaigns/<id>/config.yaml`. Use unique canonical oma-agent IDs as strings, for example `integrations: [discord, facebook]`, and ask campaign chat to change the list. Tools with a Composio toolkit are listed under **Composio apps** with their connection status. The agent runtime checks it with the read-only `COMPOSIO_SEARCH_TOOLS` call on the default agent’s Composio MCP server, through the private `GET /workspace/campaigns/<id>/tool-connections` endpoint. The key stays in the agent runtime. Connect any app marked **Not connected** in your Composio dashboard, then select **Check again**.

For a tool without a Composio toolkit, open **Tools → Custom MCP**, enter an HTTPS Streamable HTTP endpoint, and select **Test and save**. The agent runtime saves the endpoint only after it initializes an MCP session and lists at least one tool. It does not execute any tools. A campaign can’t start until each of these tools has a saved endpoint. **Sync tools** or **Start campaign** applies the saved connection to campaign profiles.

Custom MCP authorization currently fails closed: the retired environment allowlist is ignored, and the runtime will not probe custom endpoints until an operator-owned allowlist is available. Saved configuration is not erased and already-running profiles are not rewritten; a new start or resync that requires custom MCP will need operator action. The managed Composio flow is unchanged.

The managed Analyst collects analytics every six hours for running campaigns. It reads relevant connected sources through authorized read-only tools and uses verified properties or accounts. Use **Refresh data** to queue a collection in any running campaign, including those in `control` mode. After upgrading, use **Sync saved agent changes** in a campaign’s Agents section to apply the updated analyst guidance.

A campaign uses the default agent’s model when its model fields are blank. Deploying or syncing the campaign applies the default profile’s saved model and credential to agents that inherit it. Open a campaign’s **Run settings** to enter an override or select **Use default agent model** to clear it. Use a provider supported by oma-agent, or `custom` for an OpenAI-compatible endpoint. Enter the campaign’s API key with the HTTPS base URL when the override needs its own credential.

Starting a campaign or saving its run settings writes the model to `campaigns/<id>/config.yaml` in the mounted workspace and uses the private `POST /workspace/campaigns/<id>/sync` endpoint to update installed campaign profiles. For bundled campaigns created by earlier Docker images, the first sync creates the campaign board and adds missing routing to the existing profiles. The sync also removes a Composio session generated by earlier console versions, without removing custom MCP servers. YAML stores only key references. The model and MCP settings support per-agent overrides. Rebuild and recreate the outer image after updating the stack.

The campaign conversation stays available as you move between campaign sections. Use it to discuss the plan or request changes. Every message is sent to oma-agent’s default profile with the saved campaign ID.

With a compatible agent image, trusted local processes can edit `/opt/data/oma/agents/{default,maintenance}/config.yaml` and then call `POST /workspace/agents/<id>/sync` over the private workspace Unix socket with JSON `{}` or `{"revision":"<sha256 of saved YAML>"}`. To apply an API key with a staged provider selection, include `"env": {"HERMES_MODEL_API_KEY": "<provider API key>"}` alongside the exact saved revision. For the default agent, `"COMPOSIO_API_KEY"` is accepted once its record has the Composio MCP server. The endpoint applies the saved model and reasoning settings. Trusted socket callers can also supply named profile credentials explicitly in `env` for agent or campaign sync. Values are passed to the native sync process over standard input. `409` means the saved file changed before it could be applied.

Use **Start campaign** after setting up any custom MCP tools. The first start creates the campaign’s board and agent profiles, syncs its settings, and resumes work. The same control becomes **Pause campaign** while running and **Resume campaign** when paused. Resume reuses the installed board and profiles.

Save plan, model, and publishing changes from their campaign sections. A draft keeps edits for its first start. For an installed campaign, the console pauses running work, syncs the saved revision, and resumes after sync succeeds. A failed sync leaves the campaign paused for review. Campaign chat also checks for changes to saved campaign and agent files when the turn completes in the open chat. Use **Sync saved agent changes** in Agents to retry or apply agent files edited elsewhere.

Trusted local callers can also pause or resume with `PUT /workspace/campaigns/<id>/lifecycle`. A `202` response with `state: pausing` means work is still stopping. Resuming requires a configured model. Neither agent sync nor lifecycle checks integration catalog membership, brand evidence, or provider connections. Send the current `revision` to guard a lifecycle change against concurrent edits.

In **Approvals**, review the exact publication revision, account, content, attachments, and reply target. The console reads `GET /workspace/campaigns/<id>/publications` with optional `before` and `limit` query parameters. The private `POST /workspace/campaigns/<id>/publications/<publication-id>/approve` endpoint receives the reviewed revision and the signed-in operator's ID, then queues the publisher. A stale revision returns `409`.

The full stack reads and writes brands, playbooks, campaigns, and agent records under `/opt/data/oma/` in its data volume. Current agent versions save the shared brand and playbook in `brand/config.yaml` and `playbook/config.yaml` under the workspace directory. Brand pages show saved knowledge, channels and launches, research reports, documentation, and public integration evidence. **Assets** shows the palette and previews declared screenshots, logos, illustrations, icons, backgrounds, images, and supported fonts. Open an image at full size, follow a screenshot’s source page, or download a declared file up to 10 MiB. Campaign overviews show the shared brand and playbook, goals, plans, and saved agents. Open a campaign’s **Agents** tab to see the team, assigned models and tools, and scheduled work. Select an agent to open its profile. Brand details and playbook strategy edits update their YAML. Brand knowledge edits update the referenced Markdown file when the brand declares one. The dashboard lists campaigns once oma-agent has saved them.

The console serves [API documentation](http://localhost:3000/docs) and a [database readiness endpoint](http://localhost:3000/health/ready).

Press Ctrl+C to stop `make dev`. Use `docker compose --project-directory . -f oma/compose.yaml -f oma/compose.dev.yaml down` to remove the stopped dev outer container, or omit the dev overlay for production. Stop services before copying persistent data. To retain the architecture of an existing agent volume, set `OMA_VM_PLATFORM` in your shell and Compose environment before building and starting.

### Optional Camofox

New production stacks default to off; new dev stacks default to on. The CLI keeps an explicitly saved preference and recognizes existing managed Camofox settings. It uses a digest-pinned image, stores or reuses the API key privately for the `default` and `maintenance` profiles, and never puts that key in the console environment. Camofox listens on port `9377` **inside** `oma` only.

```sh
docker compose --project-directory . -f oma/compose.yaml exec oma oma camofox enable
docker compose --project-directory . -f oma/compose.yaml exec oma oma start camofox
docker compose --project-directory . -f oma/compose.yaml exec oma oma camofox status
```

`oma camofox disable` stops it and keeps it off across setup and restart, without erasing credentials or profile settings. `oma stop camofox` is temporary. Browser service health does not prove that a profile is permitted to call browser tools.

## Release

A `vX.Y.Z` tag must match [the outer build manifest](oma/versions.yaml). The release workflow builds and verifies the Linux AMD64 outer image and reports its registry digest; it does not publish CLI/setup archives, separate console images, or update indexes. The production console image is built into a Docker-loadable archive during packaging and loaded into the private daemon only when needed. For local ARM64 or AMD64 builds use `make production`; `bash oma/build.sh check vX.Y.Z` validates the source pins without building or publishing. Historical [version manifests](versions/) are not edited by this workflow.

OMA is distributed under the [Apache License 2.0](LICENSE). Individual skills may include their own license notices.
