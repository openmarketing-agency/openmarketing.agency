# Open Marketing Agency architecture

Use this guide to trace a browser action to the Next.js handler, the oma-agent API it calls, and the data it reads or writes. Keep agent-owned data in oma-agent and read it through its APIs. The console database holds app-owned state such as account and session records.

- [System map](#1-system-map)
- [Sign-in and agent setup](#2-sign-in-and-agent-setup)
- [Project setup and dashboard refresh](#3-project-setup-and-dashboard-refresh)
- [Campaign views and chat](#4-campaign-views-and-chat)
- [Tool catalog and authorization](#5-tool-catalog-and-authorization)
- [Campaign save, sync, deploy, and start](#6-campaign-save-sync-deploy-and-start)
- [Publication approval](#7-publication-approval)
- [API and storage reference](#8-api-and-storage-reference)
- [Local development and debugging](#9-local-development-and-debugging)

## 1. System map

The host-side `oma-cli` runs the native Agent under [OMA's own supervisor](../oma-cli/src/foreground-supervisor.ts) and [generates Compose](../oma-cli/src/native-compose.ts) for the independently built console and optional Camofox. On Linux, the console calls `http://127.0.0.1:18642` for runs and `http://127.0.0.1:18643` for workspace operations by default. The Agent uses the pinned installing account's existing permissions, including any Docker access. The Console uses an authenticated host bridge instead of a Docker socket mount. `oma dev` uses Compose Watch to sync console source edits into the dev container.

```mermaid
flowchart TB
    Browser["Browser"]
    Client["External API client"]

    subgraph Stack["Linux host · oma-cli installation"]
    subgraph App["Console container · Next.js"]
        Next["Pages, server actions, and /api/v1"]
        DB[("Console SQLite")]
        Next --> DB
    end

    subgraph RuntimeService["OMA Agent · native OMA-supervised workers"]
        WS["Private workspace API · 18643"]
        Runs["Hermes Runs API · 18642"]
        Runtime["Hermes profiles and Kanban"]
        Data[("Host agent state · HERMES_HOME")]
        WS -->|"Config, deploy, lifecycle"| Runtime
        WS -->|"Read and write workspace records"| Data
        Runs -->|"Start and track runs"| Runtime
        Runtime --> Data
    end
    BrowserService["Camofox · optional profile"]
    end

    Browser -->|"Port 3000 and session cookie"| Next
    Client -->|"Versioned API and bearer auth"| Next
    Next -->|"HTTP and workspace bearer token"| WS
    Next -->|"HTTP and gateway key"| Runs
    Runtime -->|"Private HTTP"| BrowserService
    Runtime -->|"Default agent's MCP"| Composio["Composio"]
    Runtime -->|"Inference"| Provider["Model provider"]
```

The browser reaches the Console or a public catalog app through the shared Traefik ingress. Next.js authenticates server-side to the Workspace API with a dedicated bearer token. Workspace port `18643` and the headless Kanban port `19119` stay on host loopback by default. The operator manages routes and catalog apps through OMA's CLI or authenticated Console operations. [Ingress](ingress.md) · [Generated Compose](../oma-cli/src/native-compose.ts) · [CLI lifecycle](../oma-cli/src/native-stack.ts)

## 2. Sign-in and agent setup

```mermaid
---
config:
  sequence:
    actorMargin: 30
    width: 125
    diagramMarginX: 12
    wrap: true
    mirrorActors: false
---
sequenceDiagram
    actor User
    participant Next as Next.js
    participant Identity as Identity service
    participant DB as SQLite
    participant WS as Private workspace
    participant H as Hermes profiles

    User->>Next: Sign in at /login
    Next->>Identity: loginAction invokes shared control plane in-process
    Identity->>DB: Look up account and its session version
    Identity-->>Next: Long-lived access token
    Next-->>User: HTTP-only cookie
    Note over Next,DB: Protected pages validate the session through requireUser
    alt Full stack and agent setup pending
        Next->>WS: GET /workspace for current settings and revision
        User->>Next: Provider, model ID, HTTPS base URL, API key, shared reasoning effort, optional Composio settings
        Next->>WS: POST /workspace/agents/model with settings and current revision
        WS-->>Next: Staged revisions for default and maintenance
        loop One request for each agent
            Next->>WS: POST /workspace/agents/{id}/sync with revision and env
            WS->>H: Apply the staged YAML and profile credential
            H-->>WS: Sync result
        end
        Next->>WS: GET /workspace and verify both effective settings
        Next->>DB: Set users.agent_setup_complete = 1
    end
    alt Project links needed
        Next-->>User: Open /onboarding
    else Project already submitted or skipped
        Next-->>User: Open /dashboard
    end
```

Registration creates the installation’s single account and signs it in. The full-stack setup gates run when entering onboarding or a protected console route. With only the console, the login action opens the dashboard and the agent setup gate is disabled. Settings uses the same shared model save and sync path later.

The shared model save stages credential references in the agent YAML. The submitted model key travels in the two private sync requests and is stored in Hermes profile credentials. If configured, the Composio MCP URL is saved only to the default agent’s record, with a `${COMPOSIO_API_KEY}` header reference. The header is `x-api-key` for an `ak_` key and `x-consumer-api-key` for a `ck_` key. The Composio key travels only in the default agent’s sync request. The setup flag confirms the requested settings were applied and read back. A model call happens later when a run starts.

**Code to read** · [Auth actions](../oma-console/app/actions/auth.ts) · [In-process API client](../oma-console/lib/backend.ts) · [Session gate](../oma-console/lib/dal.ts) · [Agent setup flag](../oma-console/lib/server/agent-setup.ts) · [Settings action](../oma-console/app/actions/workspace.ts) · [Sync orchestration](../oma-console/lib/server/agent-workspace.ts)

## 3. Project setup and dashboard refresh

```mermaid
---
config:
  sequence:
    actorMargin: 30
    width: 125
    diagramMarginX: 12
    wrap: true
    mirrorActors: false
---
sequenceDiagram
    actor User
    participant Next as Next.js
    participant DB as SQLite
    participant WS as Private workspace
    participant Agent as Kanban and cron

    User->>Next: Submit a website or GitHub link at /onboarding
    Next->>DB: Save the link before starting work
    Next->>WS: POST /workspace/onboarding/start
    WS->>Agent: Create the onboarding research cards
    Next->>DB: Record successful board creation
    Next-->>User: Open /onboarding/progress
    loop Until the research cards are complete
        User->>Next: GET /api/onboarding
        Next->>WS: Read the board
        Agent->>WS: Save the brand, market, posts, playbook, and drafts
        Next-->>User: Show current cards and blockers
    end
    Next-->>User: Review the saved plan and campaign teams
    User->>Next: Confirm the plan
    Next->>WS: POST /workspace/onboarding/confirm
    WS->>Agent: Add setup cards and schedule paused provisioning
    Next-->>User: Show setup progress on Campaigns
```

The console uses the Kanban card keys to report research stages. The playbook card saves the playbook and the draft campaign IDs together. It records decisions for the five areas in the [SEO capabilities reference](../oma-agent/skills/oma/oma-campaigns/references/seo-capabilities.md). When search is a priority, onboarding requires separate Content, Technical SEO, and Brand Authority drafts. Each can start with research, an audit, or a draft if write access is unavailable. The draft plan assigns each selected campaign its own first deliverable and external write targets. The user reviews the proposals before the deferred cards write the campaign definitions and role briefs. Each card writes a primary plan with owners, deliverables, review checks, and declared integration dependencies.

Cron installs the validated campaigns, creates their Kanban boards and agent profiles, and syncs their authored jobs without activating them. New campaigns stay paused so the user can connect any required tools before manually resuming them. Onboarding does not change the lifecycle of existing campaigns.

**Try again** uses the saved link and reuses existing cards. **Skip setup** records a skip and opens Campaigns. The older interactive flow remains at **Onboarding backup**.

**Code to read** · [Project setup](../oma-console/lib/server/project-setup.ts) · [Progress route](../oma-console/app/api/onboarding/route.ts) · [Private workspace service](../oma-agent/hermes_cli/oma_workspace/onboarding.py) · [Onboarding board script](../oma-agent/skills/oma/oma-onboarding/scripts/board.py)

## 4. Campaign views and chat

```mermaid
flowchart TD
    Dash["Campaigns or campaign detail"]
    Records["GET /workspace"]
    Board["GET /workspace/campaigns/{id}/kanban"]
    Stats["VM reads board ID from config.yaml and calls Kanban stats"]
    Tabs["Overview, Plan, Results, Agents, Setup"]
    Chat["Shared chat panel"]
    Action["Authenticated chat server action"]
    Context["Validate saved campaign ID and append it to the message"]
    Runs["Hermes Runs API · default profile"]
    Next["Stream replies and subagent events, refresh the session and pending controls"]

    Dash --> Records --> Tabs
    Dash --> Board --> Stats --> Tabs
    Dash --> Chat --> Action --> Context --> Runs --> Next
```

The campaign page reads the saved campaign, related agent records, required integrations, and current board summary. Board lookup prefers `kanban_board` and falls back to a unique `kanban_board_name` for older records. The Next.js server reads the summary counts through the private workspace API. The default **Progress** section requests `GET /api/campaigns/{id}/progress` while visible. The same route accepts a validated `task` query for the expanded row. The workspace service resolves the saved board for both calls, reads Hermes `/board` or `/tasks/{id}`, and projects task status, history, and results. It also reads saved runtime schedule status from the campaign profiles. Next.js adds a short list of native publication statuses. The browser receives neither the dashboard token nor any raw worker logs.

When a task assigned to a campaign agent other than the orchestrator moves to Done on its campaign board, OMA queues a linked review card for the orchestrator. The review receives the original task’s handoff and runs through the Kanban dispatcher without waiting for a scheduled review or requiring a chat subscription. It does not run while the campaign is paused or in Control mode, and completing it does not create another review. This internal check does not approve or publish anything.

The orchestrator also keeps the campaign's goals and plan current, without a review schedule. Every card OMA queues for it (completion follow-ups, block triage, tool-change reviews) ends by asking it to follow the `oma-campaigns` skill's `references/learn-and-adapt.md`: record findings in `oma/campaigns/<id>/learnings.md`, and save revised goals or plans with `plan-save --reason`. `plan-save` refuses a goal or plan change without a reason and keeps each revision's reason, with the goals and plans it replaced, in `plan_changes.json` (newest 20, under 200 KiB). New measurements wake it too: when the analyst or a collector saves observations for a newer day than the last "Learn from new results" card covered (OMA's own publication counts don't count), a running campaign queues one such card, or adds the newer day to one that hasn't started. The orchestrator profile may read the campaign's analytics with `analytics-read`; only the analyst writes them. The Plan tab shows what the team lead learned and each change with its reason; **Restore** opens the plan editor with what a change replaced, saved like any person's edit.

The **Agents** and **All activity** schedule editors submit the job ID, agent record revision, schedule, timezone, and run limit to `PATCH /api/campaigns/{id}/jobs/{agentId}`. The console checks the saved agent revision and waits for a running campaign to pause before writing. The private workspace service verifies ownership and saves both the agent definition and its native schedule for installed campaigns, including jobs on hold in Control mode. The console syncs using the paused campaign revision and resumes campaigns it paused after sync succeeds. Draft edits are staged for first start. Saving changed timing starts a new run series. The managed analytics schedule uses its own lifecycle.

The console layout renders the right-side chat panel through the `@conversation` parallel route, with entries for signed-in workspace paths. The panel shows the workspace conversation or the conversation for the campaign on the current detail page. It keeps the selected conversation while the operator switches campaign tabs. oma-agent stores each conversation in a Hermes session scoped by account and campaign. The console loads the native transcript and resumes that session when it is reopened.

`GET /api/chat/activity` reads the selected session's latest transcript and active run. It relays a signed-in account's Run event stream and reloads the transcript to pick up detached completions and wake replies. The bundled VM stores detached results in Hermes and queues a wake against the same OMA session, using the delegation ID to deduplicate retries. This works with no tab open and respects the same session queue and run controls as a user-started turn. No generic wake endpoint, browser push subscription, or second transcript store is needed. Wake and cross-tab live recovery require the bundled VM's chat extension; stock gateways still serve normal turns and transcript history. Both scopes use the default profile. The server appends the campaign ID to each message sent from a campaign. Chat polls `GET /v1/runs/{id}` and posts clarification answers or tool approval decisions to `POST /v1/runs/{id}/clarify` or `POST /v1/runs/{id}/approval`. These tool approvals belong to the current run. Follow-up messages during an active turn go to `POST /v1/runs/{id}/steer` through the same signed, account-scoped handle. Hermes supplies the display text for steering messages in the native transcript.

**Code to read** · [Campaign route](<../oma-console/app/(console)/(workspace)/campaigns/[id]/page.tsx>) · [Campaign tabs](../oma-console/components/campaign-detail.tsx) · [Conversation route](<../oma-console/app/(console)/@conversation/conversation.tsx>) · [Chat UI](../oma-console/components/hermes-chat.tsx) · [Chat actions](../oma-console/app/actions/chat.ts) · [Hermes gateway client](../oma-console/lib/server/agent-chat.ts)

The status strip above the chat composer uses the same run poll to show queueing, the current tool when reported, and waits for clarification or approval. The last-activity time comes from the gateway, not the poll time. This measures activity, not percentage complete, and is separate from the workspace-wide Agent activity panel.

OMA chat activity and background completion delivery are implemented in [the agent gateway](../oma-agent/gateway/oma_chat_delivery.py). The authored campaign plan is the source of work for new review jobs. Older saved task records remain readable for schedules that reference them.

## 5. Apps and campaign tool connections

**Apps** manages the same catalog and installations as `oma apps`. Each app-manager home has one installation slot per catalog app, displayed by its catalog name. Install, start, stop, restart, and non-purging remove are host app-manager operations; they do not connect an app to a campaign. Apps and Campaign Tools use the same install confirmation and live host progress, without displaying a separate plan. The Console uses an authenticated loopback bridge, while Workspace uses its own read-only inventory credential. Neither needs the Docker socket.

**Campaign → Tools** shows OMA-managed, Composio, and External MCP sources. A campaign's tools should all be connected: until they are, opening it shows a connect step (`/campaigns/<id>/connect`) instead of the campaign page. The user can continue without the missing tools, which the console remembers for that campaign in the `oma-tools-later` cookie; starting then warns that tasks needing those tools may fail. Selecting OMA-managed shows the matching local app; **Connect** still explicitly binds the campaign to the app-manager instance, catalog app, and installation UUID. Reinstalling in the same slot cannot redirect an existing binding. For WordPress, the trusted Workspace can ask the host to provision a dedicated application password over a separate private capability; the Console and agent never receive it, and publishing still goes through OMA’s approval workflow. The optional default-agent Composio router lists connected accounts by exact toolkit. Operators connect accounts in the Composio dashboard. The authenticated Tools refresh can stage a Composio default for a declared integration whose source is unset when its toolkit has an active account. Status reads preserve saved settings. Every campaign integration can use an operator-approved External MCP endpoint. Changing a source does not fall back to another on failure.

**Code to read** · [Host app-manager bridge](../oma-cli/src/host-app-manager.ts) · [Console Apps API](../oma-console/lib/server/apps-http.ts) · [Campaign Tools tab](../oma-console/components/campaign-tools.tsx) · [Workspace bindings](../oma-agent/hermes_cli/oma_workspace/integration_bindings.py)

Campaign and OMA agent records author connections as `integration_connections`. A campaign agent record holds explicit overrides only; an omitted entry inherits the campaign at sync. The default standalone agent's `integration_connections.composio` holds the shared router URL and credential header reference, configured in Settings. Settings → **Default agent tools** also connects installed OMA-managed apps to the default agent itself (saved beside the router as `<app>`). Every registered External MCP is given to the default agent automatically: header-authenticated endpoints when registered, OAuth endpoints once authorized, and each is removed when revoked; Workspace re-syncs the default agent on those changes and at start. Both kinds are routed through Workspace under the reserved `agent_default` scope with the default profile's own `OMA_MCP_KEY`, and written as `oma-default-*` servers. Campaigns inherit only the Composio router, never these. The native Hermes profile holds the generated `mcp_servers` and admitted toolsets. Managed app destinations belong to the campaign.

In campaign YAML, `integration_connections.composio` is a single `{source: composio, integrations: [github, slack]}` entry. Other sources retain their app-specific entries. Listing an app in `integrations` alone does not select Composio. Workspace updates the group when a source is chosen or the connection refresh stages an eligible default; **Sync tools** sends only the campaign revision and reads the saved selections. Sync rewrites legacy explicit per-app entries to the same shape, and switching the last app away removes the shared route from the campaign’s agent profiles on sync. The app list controls when the router is installed; it does not restrict the upstream router’s permissions.

An `external-mcp` connection can reference a registered `endpoint_id` or use an [inline operator-approved HTTPS URL and profile credential references](environment-variables.md#external-mcps-for-campaigns). Inline connections are authored in YAML. Sync compiles them to the pinned External MCP transport, not to an unrestricted HTTP client.

For [registered managed app MCP endpoints](environment-variables.md#mcp-for-oma-managed-apps), campaign sync generates one route per app for every campaign role. The routes share a per-profile `OMA_MCP_KEY`; it is scoped to Workspace's managed MCP paths, not the Console API. Workspace checks the live binding and deployment and uses the app's own upstream credential. It forwards the upstream tools without role-based filtering. For WordPress and Listmonk there is no upstream MCP: Workspace answers the route itself with one REST passthrough tool (`wordpress_api`, `listmonk_api`) that attaches the credential Connect stored. Direct writes through any of these tools use the app account's permissions and are not checked against publication approvals.

## 6. Campaign save, sync, deploy, and start

```mermaid
---
config:
  sequence:
    actorMargin: 30
    width: 125
    diagramMarginX: 12
    wrap: true
    mirrorActors: false
---
sequenceDiagram
    actor User
    participant Next as Next.js
    participant WS as Private workspace
    participant H as Hermes campaign runtime

    User->>Next: Save changes, sync agent edits, start, or resume
    Next->>WS: Read saved campaign, lifecycle, and revision
    opt Editing a campaign that is running or still pausing
        Next->>WS: PUT /workspace/campaigns/{id}/lifecycle with state paused
        WS->>H: Pause campaign and wait for stopped state
        WS-->>Next: Paused with current revision
    end
    alt Plan, publishing mode, or saved agent changes
        opt Editing plan or mode
            Next->>WS: PUT /workspace/campaigns/{id}/plan or /mode
        end
        Next->>WS: POST /workspace/campaigns/{id}/sync with revision only
    else Model update, first start, or resume
        Next->>WS: PUT /workspace/campaigns/{id}/config
        Next->>WS: POST /workspace/campaigns/{id}/sync with revision and env
    end
    WS->>H: Apply settings to installed profiles or validate a draft for deploy
    H-->>Next: Sync result via workspace service
    opt First start of a draft after successful sync
        Next->>WS: POST /workspace/campaigns/{id}/deploy with revision and env
        WS->>H: Provision or reuse the board and profiles, then apply settings
        WS-->>Next: Deployed revision
    end
    opt First start, resume, or successful edit of a running campaign
        Next->>WS: PUT /workspace/campaigns/{id}/lifecycle with state resumed
        WS->>H: Verify prerequisites and start campaign
        WS-->>Next: Lifecycle state and any missing integrations
    end
    Next-->>User: Refresh campaign settings and show result
```

- Model overrides are optional. Campaign profiles inherit the default model and its credential when there is no override. A model update sends only the relevant credential values in the private sync or deploy body. Plan, mode, and agent sync omit the credential body. Resume uses the existing deployment.
- **Approve** is the default mode and requires review before publication. **Yolo** runs automation and auto-approves new drafts. **Control** keeps analytics collection available, pauses other scheduled work, and runs explicitly approved publications.
- Each mutation uses the latest revision from the previous step. A stale revision gives `409` and requires a reload. A save can succeed before sync fails. If a running campaign was paused for the change, it remains paused until a successful sync and resume.

**Code to read** · [Campaign settings UI](../oma-console/components/campaign-settings.tsx) · [Mode settings UI](../oma-console/components/campaign-mode-settings.tsx) · [Workspace actions](../oma-console/app/actions/workspace.ts) · [Pause, sync, deploy, and resume](../oma-console/lib/server/agent-workspace.ts) · [Private endpoint implementations](../oma-agent/hermes_cli/oma_workspace/server.py)

## 7. Publication approval

```mermaid
---
config:
  sequence:
    actorMargin: 30
    width: 125
    diagramMarginX: 12
    wrap: true
    mirrorActors: false
---
sequenceDiagram
    actor User
    participant Next as Next.js
    participant WS as Private workspace
    participant Native as Agent publication store
    participant Publisher as Campaign publisher

    User->>Next: Open /approvals or filter by campaign
    Next->>WS: GET publication previews
    WS->>Native: Read previews and current revisions
    Native-->>WS: Publication previews
    WS-->>Next: Return previews
    Next-->>User: Show account, content, media, and reply target
    User->>Next: Approve the revision shown
    Next->>WS: POST approval for the displayed revision
    WS->>Native: Record the reviewed revision and signed-in operator ID
    alt Revision matches
        Native->>Publisher: Queue publication
        Native-->>WS: Approval recorded
        WS-->>Next: Return approval result
        Next-->>User: Refresh approval queue
        Publisher->>Native: Record publish result
    else Revision changed
        Native-->>WS: Reject stale revision
        WS-->>Next: HTTP 409
        Next-->>User: Reload and review the current revision
    end
```

This flow requires an agent image that supports native publications. The private API lists previews with `GET /workspace/campaigns/{id}/publications` and approves with `POST /workspace/campaigns/{id}/publications/{publication-id}/approve`. The browser submits the displayed revision. The Next.js server derives the operator ID from the session. The agent owns the publication record, queue, and result, so a queued approval can be tracked separately from provider publication success.

Every platform, OMA-managed apps included, is delivered the same way. The publisher claims the approved revision, publishes it with its own tools, reads the item back, and records the provider ID and URL with `publications finish`. The publication shows as published only after that receipt. Workspace is only the interface: it holds credentials, routes the managed MCP tools, keeps the publication records and approvals, and serves the Console. If the publisher can't tell whether a send went out, it checks the platform rather than sending again.

**Code to read** · [Approvals route](<../oma-console/app/(console)/(workspace)/approvals/page.tsx>) · [Publication response validation](../oma-console/lib/server/agent-publications.ts) · [Approval action](../oma-console/app/actions/workspace.ts) · [Agent workspace routes](../oma-agent/hermes_cli/oma_workspace/server.py)

## 8. API and storage reference

| Surface | Entry point | What it owns |
| --- | --- | --- |
| Console routes and server actions | App Router under [oma-console/app](../oma-console/app) | Cookie sessions, rendering, browser forms, and server-side orchestration. |
| Public versioned API | [Control-plane route](<../oma-console/app/api/v1/[...segments]/route.ts>) | Identity, current user profile, and generic MCP integration records. Sign-in uses `POST /api/v1/auth/jwt/login`. Protected endpoints use bearer tokens. Browse live [API docs](http://localhost:3000/docs) when the app is running. |
| Console activity API | [Activity route](../oma-console/app/api/agent/activity/route.ts) | Authenticated, uncached activity snapshots and public message streaming. |
| Private workspace API | [Workspace service](../oma-agent/hermes_cli/oma_workspace/server.py) | Workspace reads, Kanban summaries, config updates, sync, deployment, lifecycle, and publication approvals. Next.js uses `OMA_WORKSPACE_URL` and authenticates using `OMA_WORKSPACE_API_KEY_FILE`. |
| Hermes gateway | [Agent chat client](../oma-console/lib/server/agent-chat.ts) | Run creation, status, events, clarification, and run-level tool approvals. The gateway key is distinct from the model API key. |
| Composio | [Default agent MCP write](../oma-agent/hermes_cli/oma_workspace/server.py) | Hosted MCP server for the default agent. Apps are connected in the Composio dashboard. |
| OMA-managed apps | [Host app-manager bridge](../oma-cli/src/host-app-manager.ts) | The Console and `oma apps` manage the same catalog installs through the host app manager. Only the host accesses Docker. |

| Data | Source of truth |
| --- | --- |
| Account, refresh sessions, setup flag, project answers and run handle | Console SQLite at `/app/data/oma.sqlite`, backed by `./.oma/console/`. Console-only dev uses `./.oma/console-only/`. |
| Workspace and campaign conversations | oma-agent’s native Hermes sessions, read through `GET /api/sessions` and `GET /api/sessions/{id}/messages`. |
| Generic MCP integration records created with the versioned API | Console SQLite `mcp_integrations`. Submitted credentials are encrypted at rest and write-only. |
| Brand, playbook, campaigns, and authored agent records | Agent workspace under `./.oma/agent/oma/`. Key paths are `brand/config.yaml`, `playbook/config.yaml`, `campaigns/{id}/config.yaml`, and `agents/{id}/config.yaml`. |
| Effective model and tool settings, model credentials, schedules, Kanban, and agent run state | Native Hermes state in `./.oma/agent/` (`$HERMES_HOME`). Agent YAML stores credential references. Hermes profile credential files store key values. |
| Composio account authorization | Composio. The default agent’s YAML holds the MCP URL and a reference to the Composio key. |
| Internal service credentials | `oma-cli` provisions the agent credentials and copies the distinct Gateway and Workspace keys to `./.oma/keys/`. The console mounts each file read-only under `/run/oma-keys/`, without access to the rest of the agent state. |

## 9. Local development and debugging

For the Linux full stack, follow the [CLI development setup](../oma-cli/README.md#development-and-publishing), then run `make dev`. Use the [console development guide](../oma-console/README.md) for Next.js without an agent.

| Symptom or task | Start here |
| --- | --- |
| Login loops or missing session | [Auth actions](../oma-console/app/actions/auth.ts), [session validation](../oma-console/lib/dal.ts), and [identity sessions](../oma-console/lib/server/identity/sessions.ts). |
| Agent setup asks for a reload | [Agent settings tests](../oma-console/tests/agent-setup.test.ts) and the [workspace service’s revision checks](../oma-agent/hermes_cli/oma_workspace/server.py). Reload to obtain the latest saved revision. |
| Dashboard shows setup failed or misses new campaigns | [Project setup tests](../oma-console/tests/project-setup.test.ts), [run status projection](../oma-console/lib/server/agent-chat.ts), and the [dashboard loader](<../oma-console/app/(console)/(workspace)/dashboard/page.tsx>). Check the run status and what oma-agent saved. |
| Default agent can’t reach Composio | [Agent settings tests](../oma-console/tests/agent-setup.test.ts), [runtime standalone sync test](../tests/runtime/standalone_sync.py), and the default profile’s `mcp_servers.composio`. |
| Settings saved but sync failed | [Campaign settings tests](../oma-console/tests/campaign-settings.test.ts) and [runtime deployment tests](../tests/runtime/campaign_deploy.py). Check the native profiles, board routing, and campaign schedules. |
| Publication preview or approval fails | [Publication tests](../oma-console/tests/agent-publications.test.ts), the agent image’s native publication support, and the current publication revision. |
