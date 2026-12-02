# OMA Console

This directory contains the Next.js console and API, the SQLite database schema, and the tests for the self-hosted workspace.

## Develop

From the repository root, run `make dev-console` to work on the console alone or follow the [Linux full-stack development setup](../oma-cli/README.md#development-and-publishing) for `make dev`. Both modes watch console source changes. Open [http://localhost:3000](http://localhost:3000) unless you changed the port.

Build just the console image with `make build-console` from the repository root, or `docker build -t oma-console:local .` from this directory. The [Dockerfile](Dockerfile) uses only `oma-console/` as its build context. `oma-cli` generates the Compose configuration for installed stacks; release pins are in [`oma/versions.yaml`](../oma/versions.yaml).

For native development, use Node.js 24 and npm. Run these commands from `oma-console/`.

```sh
npm ci
npm run dev
```

Optional settings go in `.env.local`, using [`.env.example`](.env.example) as a reference. Native development keeps `oma.sqlite` in `oma-console/data/` by default. The application creates the SQLite schema on first use. Existing schema version 3 installations can keep their database as they upgrade.

If updating from a checkout with native development data under `oma/`, stop the old console and move its local `.env.local` and `data/` into `oma-console/` if those destinations do not already exist. The console-only Compose target now defaults to `.oma/console-only/`; it does not automatically import old `.oma-data/`. See [data and existing installs](../README.md#data-and-existing-installs) before moving a database from an older Compose run.

Run the check suite with:

```sh
npm test
npm run lint
npm run typecheck
npm run build
```

The database tests create isolated SQLite files in a temporary directory. First sign-in on the full stack opens agent setup, where the user provides a provider API key, an HTTPS base URL, and a shared reasoning effort for the built-in agents. The console forwards the key in both private agent sync requests. Hermes stores it with the profiles. Project setup at `/onboarding` accepts a website or GitHub repository link. The console saves it and starts the Kanban board through the private workspace API. Setup can retry with the saved link. In development, loading `/onboarding-backup` directly or refreshing it resets the backed-up agent conversation so it can be tested again.

The progress screen follows research cards until the plan is ready to review. Confirmation starts visuals, design, and campaign preparation. The Campaigns dashboard shows launch progress. The right-side chat panel shows the gateway’s public updates, reported usage, errors, and messages from earlier setup conversations. Chat history is scoped to the workspace or current campaign.

The **Plan** tab shows the campaign’s goals, steps, planned tasks, Composio suggestions, and verification. Use **Regenerate planned tasks** on a paused campaign to refresh the tasks and suggestions. Use **Tools** to connect a suggested toolkit through Composio, then sync tools to apply it to the campaign’s agents. On the Campaigns dashboard, **Regenerate paused tool plans** refreshes paused campaigns and checks AI search coverage. When OMA finds a gap, the dashboard shows a separate GEO proposal.

## Console design system

Use the Radix-based shadcn/ui components in [`components/ui/`](components/ui/)
for console controls and surfaces. [`components.json`](components.json) configures
the registry aliases. [`public/oma-brand.css`](public/oma-brand.css) defines the
OMA palette and self-hosted Figtree for the console and the `/docs` API
reference. [`app/globals.css`](app/globals.css) maps the palette to Tailwind's
component tokens. Use Harbor Blue for primary actions, green for progress,
and amber for decisions that need attention. The variable Figtree webfonts
come from [Google Fonts](https://fonts.google.com/specimen/Figtree) and include
their [SIL Open Font License](public/fonts/OFL.txt).

The registry components retain their
[upstream MIT license](components/ui/LICENSE). OpenUI campaign dashboards share
these colors through their existing dashboard theme.

On narrow screens, use **Open chat** to switch between the active workspace page
and its conversation. The conversation remains mounted so drafts and active
turns can continue while you review the page.

Brand knowledge, playbooks, and research files open in a formatted Markdown reader while the default agent designs the page. A small indicator shows progress. The agent reads the complete Markdown and chooses which sections need the full width and which belong side by side. For example, it can pair a research finding with an interview quote and give a comparison table its own row. Paired sections stack in reading order when space is tight. The page switches to OpenUI once the console validates and saves the design. Reopening the same Markdown loads its saved design immediately.

Use **Redesign** to have the agent reconsider section order, pairings, and column widths. The current design stays visible while it works. If the first draft fails validation, the console asks the agent to correct it once. If both drafts fail, the Markdown reader shows the reason. Select **Retry design** to request a fresh layout from the same Markdown with guidance about the failed check. You can continue reading while it runs.

After changing the document component library, run `node --import tsx scripts/generate-document-spec.mjs` from `oma-console/` to regenerate the component schema used by the agent.

## Messaging channels

Open **Settings → Channels** on the full OMA stack. Expand a connection and select **Setup guide** for steps you can follow alongside the credential form. OMA stores tokens and webhook secrets in the gateway’s default profile. Leave a saved credential field blank when you want to keep its current value.

### Connect Telegram

1. Send `/newbot` to Telegram’s BotFather and follow its prompts to get a bot token. [BotFather](https://t.me/BotFather)
2. Look up your numeric Telegram user ID and enter it in **Allowed Telegram user IDs** with the bot token. Separate multiple IDs with commas. [User ID lookup](https://t.me/userinfobot)
3. Select **Connect Telegram**, wait for **Connected**, then open your bot in Telegram, select **Start**, and send a message. For a group chat, add the bot to the group and mention it in your test message. OMA connects using long polling by default. [Telegram setup](../oma-agent/website/docs/user-guide/messaging/telegram.md)

### Connect Slack

If Slack shows **Agent update required**, update the OMA Agent runtime and select **Refresh status**. Telegram and WhatsApp remain available while you update. [OMA installation and upgrade instructions](../README.md#run-oma)

1. Create a Slack app for the workspace where you want the bot to respond. You can start from scratch or use the manifest generated by `hermes slack manifest --agent-view --write` to prefill scopes, events, and slash commands. [Slack App Management](https://api.slack.com/apps) · [Hermes manifest setup](../oma-agent/website/docs/user-guide/messaging/slack.md#option-a-from-a-hermes-generated-manifest-recommended)
2. Enable **Socket Mode**. Generate an app-level token with `connections:write` and copy the token that starts with `xapp-`. Socket Mode uses an outbound connection from the gateway. [Slack Socket Mode](https://docs.slack.dev/apis/events-api/using-socket-mode/)
3. For a manual setup, add bot scopes in **OAuth & Permissions** and enable bot events in **Event Subscriptions**. Use `chat:write` and `app_mentions:read` plus the conversation scopes for the types of chats you want. Subscribe to `app_mention`, `message.channels` for public channels, `message.groups` for private channels, and `message.im` for direct messages. Enable messages in **App Home** for DMs. [Full scopes and events](../oma-agent/website/docs/user-guide/messaging/slack.md#step-2-configure-bot-token-scopes)
4. Install the app to the workspace and copy its **Bot User OAuth Token** beginning with `xoxb-`. Reinstall the app if Slack prompts you after a permission change. In Slack, open your profile’s **More** menu and choose **Copy member ID**. Paste the two tokens and your member ID in OMA, then select **Connect Slack**.
5. When OMA shows **Connected**, DM the bot or add it to a channel with `/invite @your-bot` and mention it in a test message.

### Connect WhatsApp Business

1. Add WhatsApp to your Meta app. From **API Setup**, copy the **Phone number ID** and access token. Get the **App secret** from **App settings → Basic**. For ongoing use, use a Meta system user access token. [WhatsApp Business setup](../oma-agent/website/docs/user-guide/messaging/whatsapp-cloud.md)
2. Enter those values in OMA. Choose a webhook verify token of at least 16 characters using letters, numbers, dots, hyphens, underscores, or tildes, and save it in OMA. Enter allowed phone numbers with country codes and select **Connect WhatsApp**.
3. Configure a public HTTPS reverse proxy or tunnel to the gateway’s WhatsApp webhook. The default local endpoint is `http://127.0.0.1:8090/whatsapp/webhook`. In Meta’s WhatsApp configuration, enter the public callback URL and the same verify token, then verify and subscribe to `messages`. [Meta webhook setup](https://developers.facebook.com/docs/graph-api/webhooks/getting-started/)
4. Send the business number a WhatsApp message from an allowed phone number and check for a reply. **Webhook listening** confirms the local listener is up. A reply confirms the full connection through Meta.

For the WhatsApp linked-device bridge, pair the account through Hermes. [Linked-device setup](../oma-agent/website/docs/user-guide/messaging/whatsapp.md)

### Connect Discord

1. Create a Discord application. Open **Bot**, enable **Server Members Intent** and **Message Content Intent**, then copy the bot token. [Discord Developer Portal](https://discord.com/developers/applications)
2. Install the bot in a server and grant permissions to view channels, read and send messages, and create and reply in threads. Enable **Developer Mode** in **Settings → Advanced** in Discord, then right-click your profile and choose **Copy User ID**. [Discord setup](../oma-agent/website/docs/user-guide/messaging/discord.md)
3. Paste the token and allowed user IDs in OMA. Select **Connect Discord** and refresh its status. DM the bot or mention it in the server to test.

### Connect Signal

1. Install signal-cli on the OMA Agent host and run `signal-cli link -n OMA`. Link the device from **Signal → Settings → Linked Devices** on your phone. [Signal setup](../oma-agent/website/docs/user-guide/messaging/signal.md)
2. Start the daemon with `signal-cli --account +15551234567 daemon --http 127.0.0.1:8080`, replacing the example with your linked phone number. Keep signal-cli running.
3. Enter the daemon’s loopback URL, the linked account’s phone number, and the allowed senders’ international phone numbers or UUIDs. Select **Connect Signal**. To test with your personal account, allow your own number and send a **Note to Self**.

### Connect Google Chat

1. In a Google Cloud project with a Google Workspace account, enable **Google Chat API** and **Cloud Pub/Sub API**. Create a service account and download its JSON key. [Google Chat Pub/Sub setup](https://developers.google.com/workspace/chat/quickstart/pub-sub)
2. Create a Pub/Sub topic and a pull subscription. Give `chat-api-push@system.gserviceaccount.com` the **Pub/Sub Publisher** role on the topic. Give your service account **Pub/Sub Subscriber** and **Pub/Sub Viewer** on the subscription. [Hermes Google Chat setup](../oma-agent/website/docs/user-guide/messaging/google_chat.md)
3. In the Google Chat API configuration, enable 1:1 messages, select **Cloud Pub/Sub** as the connection, enter the topic’s full name, and allow your Workspace test users to find the app.
4. In OMA, enter the full Pub/Sub subscription name, such as `projects/my-project/subscriptions/chat-events`, upload the service account JSON key, and enter allowed email addresses. Select **Connect Google Chat**. When connected, send the app a direct message from one of the allowed Workspace accounts.

### Get approval and blocker alerts

Connect a bot in **Settings → Channels** and send it a message from the chat you want to use. In that chat, use `/whoami` to find your user ID. Hermes records the chat and thread IDs in the home channel entry when you run `/sethome`. If you already have a home channel, you can also use the destination’s IDs from your messaging app.

Add the destinations to the default OMA Agent profile’s `config.yaml`. Quote IDs and replace the example origin with the address where your team opens OMA.

```yaml
gateway:
  oma_notifications:
    enabled: true
    console_url: https://oma.example.com
    destinations:
      - platform: telegram
        chat_id: "123456789"
        user_id: "123456789"
        allow_actions: true
```

- Add one entry for each chat that should get alerts. Use `telegram`, `slack`, `whatsapp_cloud`, `whatsapp`, `discord`, `signal`, or `google_chat`. Copy `thread_id` and `scope_id` from `platforms.<platform>.home_channel` if they are needed for routing. Relay destinations require a `user_id` or `scope_id`.
- In a configured direct chat, type `/approval` for pending campaign publications or `/blockers` for blocked tasks. Set `user_id` to the ID shown by `/whoami` and allow both commands if the bot uses a restricted slash command policy. Use `/approval 2` or `/blockers 2` for the next page. In Slack, you can also type `!approval` or `!blockers` as a regular message.
- An approval alert shows the campaign, the post title, the platform and account, a caption preview and the release time, with a review link. The first image follows as its own message. A blocker alert shows the task, why it is blocked and a link to it. Everyone in a destination chat sees this content.
- A Telegram DM addressed to the configured user's own ID with `allow_actions: true` gets the full draft text or blocker details and recent comments before the action buttons.
- Anyone in a destination chat can act on an alert. On Telegram, Slack, Discord and WhatsApp Business, use the alert's buttons: **Approve and queue** for publications, and **Comment** or **Unblock** for blockers. On every platform, you can reply to the alert instead. Reply `approve` to approve a publication. Reply with any text to comment on a blocker, or reply `unblock` to resume it. You can also send the command printed in the alert, such as `approve 1a2b3c4d`, `comment 1a2b3c4d Use the brand account` or `unblock 1a2b3c4d`. Messages in other chats are ignored. Hermes tool approvals still use the existing `/approve` flow.
- The `/approval` and `/blockers` slash commands below act only in a direct chat whose destination sets `allow_actions: true`. Set it only for a user you trust to approve publications and add task comments. A direct chat with only `user_id` can still read both lists. The alert buttons, replies and alert codes described above are separate and work in every destination chat.
- Select a pending publication with `/approval review <campaign/publication>`, using the reference shown by `/approval`. Review the destination and content, and open the full OMA preview for attachments or longer drafts. Send the `/approval confirm <code>` command from the same chat within 10 minutes. A change to the revision or release time requires a new review.
- `/blockers` groups tasks by board and shows a short reason for each. Use `/blockers show <board/task> [page]` for the full reason and comments. Use `/blockers reply <board/task> <message>` to add your input to a blocked task.
- Alerts are checked about every 15 seconds. Existing open items can alert a newly configured destination. WhatsApp Business requires an open customer service window for these free-form messages. [WhatsApp Business delivery limits](../oma-agent/website/docs/user-guide/messaging/whatsapp-cloud.md#24-hour-conversation-window)

## Campaign publishing and approvals

Choose a publishing mode in the campaign’s **Settings**. **Approve** is the default and sends public posts and replies for review. **Control** keeps analytics collection available, pauses other scheduled work, and runs explicitly approved publications. **Yolo** runs automation and auto-approves new publication drafts. **Approvals** shows saved campaign publications with their account, content, media, and reply target. Approving a revision queues the campaign’s publisher agent on its Kanban board. The agent records the result against the reviewed revision. Publication reviews use the native workflow in oma-agent v0.1.20 through the private workspace API.

Mode changes save to the campaign’s `config.yaml` and sync with the saved revision. Model and MCP changes include their API keys in the private sync request when applicable. The console waits for running campaigns to stop before sync and restarts them after success. Campaigns already stopped stay stopped when syncing settings.

## Generate analytics

Open a campaign’s **Analytics** tab and select **Generate dashboard**. oma-agent’s default profile receives the campaign ID and a sample from the last 28 UTC days, including the complete `value` JSON for every sampled record. Generation reads up to 100 recent records within a prompt size limit. It needs at least one saved observation in that window; without one, the console refuses to generate or regenerate and keeps any saved dashboard. The console offers live bindings for scalar measurements found in those records, including fields nested inside objects and arrays. The model uses them to build charts, KPIs, or tables. The console validates the program and saves it with its generation details in SQLite.

Select **Regenerate dashboard** to rebuild a saved layout from current observations, including after new sources or fields appear. The saved dashboard stays available if regeneration fails. Update the outer OMA image to use observation samples in generation.

OpenUI queries saved observations on load, when the 7- or 28-day UTC filter changes, and once per minute. **Refresh data** queues the analyst for a running campaign in any mode and reloads observations when the run settles. The analyst also runs every six hours for active campaigns and upserts measurements in the campaign’s `data.sqlite3`. Filtered reads work while a campaign is paused. A partial collection can add observations while the last successful refresh time stays fixed.

This schedule and manual refresh behavior require oma-agent v0.1.33. Sync installed campaigns after upgrading to refresh their analyst settings. Publication observations are collected automatically. The analyst uses authorized read-only tools to collect from verified properties or accounts on connected sources such as Google Analytics 4 and Search Console.

Open **Generation details** to inspect the saved prompts and OpenUI source. Existing OpenUI activity layouts keep their source and appear alongside the collected observations.

The session-authenticated console routes are `GET /api/campaigns/<id>/analytics`, `POST /api/campaigns/<id>/analytics/refresh`, and `GET /api/campaigns/<id>/analytics/status`. Reads accept source, account, metric, date bounds, and cursor filters. Send refresh requests without a body or query parameters and poll the status route after a `202`.

After editing the analytics component library, run `node --import tsx scripts/generate-analytics-spec.mjs` from `oma-console/` to update the server’s OpenUI schema.

## Use the API and connections

The first registration creates the installation's sole account. The nullable `users.onboarding_state` field stores the project setup and any saved agent onboarding transcript. Browser login stores one long-lived access token in an HTTP-only cookie. It lasts 30 days by default; set `OMA_ACCESS_TOKEN_LIFETIME_SECONDS` to change that. Signing out ends every session for the account. API clients send `username` and `password` as form fields to `/api/v1/auth/jwt/login`, then send the returned access token as `Authorization: Bearer <token>`. The bearer API and machine-readable OpenAPI document are available at `/docs` and `/openapi.json`.

The console doesn’t use the Composio SDK. Agent setup and **Settings** require a Composio MCP URL and an `ak_` or `ck_` API key and save them to the default agent’s profile config. Connect apps in your Composio dashboard. The console no longer reads `COMPOSIO_API_KEY` from its environment, and the workspace **Tools** page has been removed. Each campaign’s **Tools** tab lists its integrations and sets up custom MCP endpoints.

Authenticated custom MCP connections also require `OMA_INTEGRATION_ENCRYPTION_KEY`. Generate one with `openssl rand -base64 32 | tr '+/' '-_'` and back it up securely. Authenticated endpoints use HTTPS, with HTTP allowed for loopback endpoints.
