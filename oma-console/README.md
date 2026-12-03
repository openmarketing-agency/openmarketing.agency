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

The **Plan** tab shows the campaign’s goals and ordered steps. **Tools** shows the campaign’s declared integrations. Use **Change source** to choose among available sources. For Composio, authorize the account in **Composio Connect**, then use **Refresh connections**. A declared toolkit with an active account and no saved source can default to Composio. Use **Sync tools** to apply saved connections to the agents. On the Campaigns dashboard, **Check AI search coverage** can propose a separate AI Search & Citations (GEO) campaign.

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

Open **Settings → Channels** on the full OMA stack. Expand WhatsApp, Telegram, Discord, Signal, or Slack and select **Setup guide**. OMA stores linked-device credentials and bot tokens in the gateway’s default profile. Leave a saved credential field blank when you want to keep its current value.

Select **Disconnect** on a configured channel to stop its connection in OMA, or **Reconnect** to resume with the saved setup. The gateway checks for changes every 30 seconds. Disconnecting can take longer while a reply is in progress. To remove the linked device from your WhatsApp account, use **Linked devices** in WhatsApp on your phone.

### Connect Telegram

1. Send `/newbot` to Telegram’s BotFather and follow its prompts to get a bot token. [BotFather](https://t.me/BotFather)
2. Look up your numeric Telegram user ID and enter it in **Allowed Telegram user IDs** with the bot token. Separate multiple IDs with commas. [User ID lookup](https://t.me/userinfobot)
3. Select **Connect Telegram**, wait for **Connected**, then open your bot in Telegram, select **Start**, and send a message. OMA connects using long polling by default. [Telegram setup](../oma-agent/website/docs/user-guide/messaging/telegram.md)

### Link personal WhatsApp

Use your existing WhatsApp account. OMA links it as a device and replies in your **Message yourself** chat. Hermes uses an unofficial bridge for this connection. [Hermes WhatsApp setup and account limitations](https://hermes-agent.nousresearch.com/docs/user-guide/messaging/whatsapp)

1. On a screen you can scan with your phone, open **Settings → Channels → WhatsApp** and select **Link WhatsApp**.
2. In WhatsApp on your phone, open **Settings** on iPhone or the **three-dot menu** on Android. Tap **Linked devices → Link a device**, unlock your phone if prompted, and scan the QR code in OMA.
3. When OMA confirms the link, select **Save connection**. Give the gateway up to 30 seconds, then select **Refresh status** and look for **Connected**.
4. In WhatsApp, tap **New chat**, pick your own contact labeled **Message yourself**, and send `Hello`. The reply appears in that chat.

- **The QR expired.** Select **Link WhatsApp** again and scan the new code. If WhatsApp unlinked the device and OMA shows a connection error, select **Relink WhatsApp**.
- **The agent stays silent.** Check that OMA shows **Connected** and that you’re sending the message to your own contact on the account you linked.

### Connect Discord

Use a Discord server you own or can manage. If you need one, click **+** in Discord’s left sidebar. Select **Create My Own → For me and my friends**, name your server, and click **Create**. [Discord server setup](https://support.discord.com/hc/en-us/articles/33023827550359-Discord-Server-Setup-Guide)

1. Open the Discord Developer Portal. Click **New Application**, give it a name, then click **Create**. If you already made the app, open it. [Discord Developer Portal](https://discord.com/developers/applications)
2. Open **Bot** and scroll to **Privileged Gateway Intents**. Turn on **Server Members Intent** and **Message Content Intent**, then click **Save Changes**.
3. Under **Bot → Token**, click **Reset Token** and copy the token. Skip this step if you already have a working token saved in OMA.
4. In **Bot**, turn on **Public Bot** and leave **Require OAuth2 Code Grant** off. In **Installation**, turn on **Guild Install** and set **Install Link** to **Discord Provided Link**.
5. In **Default Install Settings → Guild Install**, add `bot` and `applications.commands`. Select **View Channels**, **Send Messages**, **Read Message History**, **Embed Links**, and **Attach Files**. Save your changes and copy the install link. To use a private bot, follow Hermes’s manual invite steps. [Hermes Discord invite options](https://hermes-agent.nousresearch.com/docs/user-guide/messaging/discord#step-5-generate-the-invite-url)
6. Open the link in your browser, select **Add to Server**, and choose the server you created. Click **Continue → Authorize** and complete the CAPTCHA if Discord asks.
7. In the Discord app, open **User Settings → Advanced**, then turn on **Developer Mode**. Right-click your own profile and choose **Copy User ID**. Open **OMA → Settings → Channels → Discord**. Paste the number into **Allowed Discord user IDs**, paste the bot token, and click **Connect Discord**. With a saved token, leave the token field blank and click **Save credentials**.
8. In OMA, click **Refresh status** and look for **Connected**. In Discord, open your server, select **Show Member List**, click the bot, and choose **Message**. Send `Hello` in the DM.

- **Chat in a server channel.** Type `@YourBot hello` and select the bot from Discord’s suggestions. The bot usually replies in a thread. In the channel where you want to chat, give it **Create Public Threads** and **Send Messages in Threads**. [Hermes Discord behavior](https://hermes-agent.nousresearch.com/docs/user-guide/messaging/discord#how-hermes-behaves)
- **View OMA approvals or blockers.** Type `/approval` or `/blockers` in a server channel or DM where Hermes allows commands. These lists use the bot’s usual access rules. Use `/approve` when the agent asks you to approve a tool command.
- **Connection error.** Confirm that both switches in step 2 are on and saved. In OMA, click **Disconnect Discord**. When it shows **Disconnected**, click **Reconnect Discord**, then **Refresh status**. If OMA says the token was rejected, reset it in the Developer Portal and save the new token in OMA.
- **Bot missing from the member list.** Open the invite link again and make sure you select the same server you’re looking at in Discord.
- **You can’t open a DM.** Check that direct messages are allowed for your shared server. [Discord direct-message settings](https://support.discord.com/hc/en-us/articles/217916488-Blocking-Privacy-Settings)

### Connect Signal

1. Install signal-cli on the OMA Agent host and run `signal-cli link -n OMA`. Link the device from **Signal → Settings → Linked Devices** on your phone. [Signal setup](../oma-agent/website/docs/user-guide/messaging/signal.md)
2. Start the daemon with `signal-cli --account +15551234567 daemon --http 127.0.0.1:8080`, replacing the example with your linked phone number. Keep signal-cli running.
3. Enter the daemon’s loopback URL, the linked account’s phone number, and the allowed senders’ international phone numbers or UUIDs. Select **Connect Signal**. To test with your personal account, allow your own number and send a **Note to Self**.

### Connect Slack

Slack requires a workspace where you can install an app. You’ll talk to the agent in a private DM with that app.

1. Run `hermes slack manifest --agent-view > slack-manifest.json`. On an OMA CLI installation, use the bundled `bin/hermes` under the active release in `.oma/agent-runtime/releases/` if `hermes` is unavailable on your path. In Slack App Management, choose **Create New App → From an app manifest**, pick your workspace, and paste the JSON. The manifest configures Socket Mode, bot scopes, and events including `message.im`. [Slack App Management](https://api.slack.com/apps) · [Hermes Slack manifest setup](https://hermes-agent.nousresearch.com/docs/user-guide/messaging/slack#option-a-from-a-hermes-generated-manifest-recommended)
2. Open **Basic Information → App-Level Tokens**, select **Generate Token and Scopes**, and add `connections:write`. Copy the app-level token starting with `xapp-`.
3. Under **App Home → Show Tabs**, enable the **Messages Tab** and allow users to send messages and slash commands from it. In **Install App**, choose **Install to Workspace**, approve the installation, and copy the **Bot User OAuth Token** starting with `xoxb-`.
4. In Slack, open your full profile, choose the **More** menu, and select **Copy member ID**. IDs look like `U01ABC2DEF3`.
5. In **OMA → Settings → Channels → Slack**, paste both tokens into their matching fields and enter your ID in **Allowed Slack member IDs**. Select **Connect Slack**. Give the gateway up to 30 seconds and select **Refresh status**.
6. Once OMA shows **Connected**, select your app under **Apps** in Slack, open **Messages**, and send `Hello`.

If Slack says sending messages is turned off, check the **Messages Tab** settings in **App Home**. If a DM sends without a reply, verify the `message.im` event, both tokens, and your member ID. Reinstall the app after changing permissions or events. [Hermes Slack troubleshooting](https://hermes-agent.nousresearch.com/docs/user-guide/messaging/slack#troubleshooting)

### Use approval and blocker commands

Send `/approval` to see posts waiting for approval or `/blockers` to see blocked tasks. Use either command in a chat where the default OMA Agent lets you run Hermes commands. Send `/approval 2` or `/blockers 2` for the next page. In Slack, you can also send `!approval` or `!blockers` as a regular message.

### Get OMA alerts

OMA sends alerts automatically when the messaging gateway is running. It checks for publications awaiting approval, blocked tasks, open host incidents that have reached the **Maintenance** board, and onboarding plans ready to confirm. A blocker alert says when a task needs your input. OMA also sends a notice when a Console chat is waiting for an answer to a structured question or approval for a tool command.

For Telegram, Discord, Slack, and Signal, enter just your own ID as the allowed user in **Settings → Channels**. Alerts work on new and existing connections.

- **Telegram** sends alerts to your private bot chat after you tap **Start**.
- **Discord** sends alerts to your DM with the bot.
- **Slack** sends alerts to the app’s **Messages** tab.
- **Signal** sends alerts to the single allowed account. If you allowed your linked number, look in **Note to Self**.
- **Personal WhatsApp** sends alerts to **Message yourself**.

In **Telegram**, **Discord**, and **Slack**, select **Comment** on a blocker alert to leave a note or **Unblock** to resume the task. Discord and Slack open a form. In Telegram, answer the bot’s reply prompt.

In **Signal** and **personal WhatsApp**, reply to the blocker alert with your comment or reply `unblock` to resume. You can also use the command shown in the alert, such as `comment 1a2b3c4d Use the brand account` or `unblock 1a2b3c4d`.

Discord and Slack show **Approve and queue** for publications, **Answer** for Console questions, and **Approve once** or **Deny** for Console tool approvals. In Signal and WhatsApp, reply `approve` to a publication, reply with your answer to a Console question, or reply `approve` or `deny` to a tool approval. Review incidents on **Incidents** and onboarding plans on the onboarding progress page.

After updating OMA Agent, look for a new Discord alert with buttons for a task that is still blocked.

#### Custom alert destinations

To send alerts to another chat, edit `.oma/agent/config.yaml` in your OMA installation directory. Use `/whoami` in the chat to find your user ID and use your messaging app to look up the chat ID. If you run `/sethome` in that chat, Hermes records those IDs in the home channel settings. A custom destination takes precedence over automatic alerts on that platform. Set `gateway.oma_notifications.auto_direct_messages` to `false` to turn off automatic destinations while keeping your custom ones. The existing `auto_telegram_dm: false` setting still opts Telegram out. Set `gateway.oma_notifications.enabled` to `false` to turn off OMA alerts and attention commands.

```yaml
gateway:
  oma_notifications:
    console_url: https://oma.example.com
    destinations:
      - platform: telegram
        chat_id: "123456789"
        user_id: "123456789"
        allow_actions: true
```

- Add one entry for each chat that should get alerts. Use `telegram`, `slack`, `whatsapp_cloud`, `whatsapp`, `discord`, `signal`, or `google_chat`. Copy `thread_id` and `scope_id` from `platforms.<platform>.home_channel` if they are needed for routing. Relay destinations require a `user_id` or `scope_id`.
- An approval alert shows the campaign, the post title, the platform and account, a caption preview and the release time, with a review link. The first image follows as its own message. A blocker alert shows the task, why it is blocked and a link to it. Everyone in a destination chat sees this content.
- A Telegram DM addressed to the configured user's own ID with `allow_actions: true` gets the full draft text or blocker details and recent comments before the action buttons.
- Anyone in a destination chat can act on publication approval or blocker alerts. On Telegram, Slack, Discord, and WhatsApp Business, select **Approve and queue** for publications or **Comment** or **Unblock** for blockers. On any platform, reply `approve` to approve a publication, reply with a comment on a blocker, or reply `unblock` to resume the task. You can also use the command printed in the alert, such as `approve 1a2b3c4d`, `comment 1a2b3c4d Use the brand account`, or `unblock 1a2b3c4d`.
- For draft previews and approvals or blocker replies, add the operator’s private chat as a destination with `allow_actions: true`. Use their ID from `/whoami` as `user_id`. In Telegram, use the same numeric ID as `chat_id`. In Discord, use the DM’s **Copy Channel ID** as `chat_id`. A private destination with `user_id` can open blocker details. Alert buttons, replies, and codes work in the configured chats that receive them.
- Select a pending publication with `/approval review <campaign/publication>`, using the reference shown by `/approval`. Review the destination and content, and open the full OMA preview for attachments or longer drafts. Send the `/approval confirm <code>` command from the same chat within 10 minutes. A change to the revision or release time requires a new review.
- `/blockers` groups tasks by board and shows a short reason for each. In an authorized private chat, use `/blockers show <board/task> [page]` for the full reason and comments. Use `/blockers reply <board/task> <message>` to add your input to a blocked task.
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
