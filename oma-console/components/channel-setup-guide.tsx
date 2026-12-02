/** Guides operators through provider setup, credential entry, and a first test message. */

import type { PersonalChannel } from "@/lib/channel-settings";

export function ChannelSetupGuide({ platform }: { platform: PersonalChannel | "slack" }) {
  return (
    <details className={platform === "slack" ? "channel-setup-guide channel-host-guide" : "channel-setup-guide"}>
      <summary>{platform === "slack" ? "Slack setup guide" : "Setup guide"}</summary>
      {platform === "telegram" && (
        <>
          <ol>
            <li>Open <a href="https://t.me/BotFather" target="_blank" rel="noreferrer">@BotFather</a>, send <code>/newbot</code>, and follow the prompts. Copy the bot token.</li>
            <li>Get your numeric Telegram user ID from <a href="https://t.me/userinfobot" target="_blank" rel="noreferrer">@userinfobot</a>. Enter it with the bot token below and select <strong>Connect Telegram</strong>.</li>
            <li>Refresh the status, then open your bot in Telegram, select <strong>Start</strong>, and send a message.</li>
          </ol>
          <p><strong>Approval or blocker command denied?</strong> Run <code>/whoami</code> in the bot’s private chat. Add that ID as both <code>chat_id</code> and <code>user_id</code> in a Telegram notification destination under <code>gateway.oma_notifications.destinations</code> in <code>.oma/agent/config.yaml</code> on the OMA host.</p>
        </>
      )}
      {platform === "whatsapp" && (
        <>
          <ol>
            <li><strong>Show the QR code.</strong> Open OMA on a screen you can scan with your phone and select <strong>Link WhatsApp</strong>.</li>
            <li><strong>Link from your phone.</strong> In WhatsApp, open <strong>Settings</strong> on iPhone or the <strong>three-dot menu</strong> on Android. Tap <strong>Linked devices → Link a device</strong> and scan OMA’s QR code.</li>
            <li><strong>Save in OMA.</strong> After WhatsApp accepts the scan, select <strong>Save connection</strong>. Give the gateway up to 30 seconds, then select <strong>Refresh status</strong> and look for <strong>Connected</strong>.</li>
            <li><strong>Send a test message.</strong> In WhatsApp, tap <strong>New chat</strong>, choose your own contact labeled <strong>Message yourself</strong>, and send <em>Hello</em>. The agent replies in that same chat.</li>
          </ol>
          <p><strong>QR expired?</strong> Select <strong>Link WhatsApp</strong> again. If the device was unlinked and OMA shows a connection error, select <strong>Relink WhatsApp</strong>.</p>
          <p><strong>Asked for a passkey?</strong> Complete linking with the Hermes terminal wizard on a machine with Chrome or Edge. <a href="https://hermes-agent.nousresearch.com/docs/user-guide/messaging/whatsapp#accounts-requiring-a-passkey" target="_blank" rel="noreferrer">Hermes passkey setup</a></p>
        </>
      )}
      {platform === "discord" && (
        <>
          <ol>
            <li><strong>Create the app.</strong> In the <a href="https://discord.com/developers/applications" target="_blank" rel="noreferrer">Discord Developer Portal</a>, select <strong>New Application</strong>, name it, and select <strong>Create</strong>.</li>
            <li><strong>Set up the bot.</strong> In <strong>Bot → Privileged Gateway Intents</strong>, enable <strong>Server Members Intent</strong> and <strong>Message Content Intent</strong> and save. In <strong>Bot → Token</strong>, select <strong>Reset Token</strong> to generate a token, then copy it. If you already have a working bot token, use it here.</li>
            <li><strong>Set up the invite.</strong> Enable <strong>Public Bot</strong> under <strong>Bot</strong> to use Discord’s install link. Under <strong>Installation</strong>, enable <strong>Guild Install</strong> and choose <strong>Discord Provided Link</strong>. Under <strong>Default Install Settings → Guild Install</strong>, add the <code>bot</code> and <code>applications.commands</code> scopes. Grant <strong>View Channels</strong>, <strong>Send Messages</strong>, <strong>Embed Links</strong>, <strong>Attach Files</strong>, and <strong>Read Message History</strong>. To keep the bot private, follow the <a href="https://hermes-agent.nousresearch.com/docs/user-guide/messaging/discord#option-b-manual-url" target="_blank" rel="noreferrer">Hermes manual invite steps</a>.</li>
            <li><strong>Add the bot.</strong> Open the install link, choose <strong>Add to Server</strong>, and authorize it for a private server you own or can manage. You’ll find the bot in that server’s member list.</li>
            <li><strong>Connect in OMA.</strong> In Discord, enable <strong>User Settings → Advanced → Developer Mode</strong>, then right-click your own profile and select <strong>Copy User ID</strong>. Enter it in <strong>Allowed Discord user IDs</strong>, paste the <strong>Discord bot token</strong>, and select <strong>Connect Discord</strong>.</li>
            <li><strong>Send a test message.</strong> Wait for <strong>Connected</strong> in OMA. In Discord, open your server, select <strong>Show Member List</strong>, open the bot’s profile, and choose <strong>Message</strong>. Send <em>Hello</em> in that DM.</li>
          </ol>
          <p><strong>Bot missing from the server?</strong> Reopen the install link and check which server you selected. <strong>Bot offline?</strong> Check both intents and the bot token. <strong>Can’t open a DM?</strong> Check direct-message permissions for your shared server. <a href="https://hermes-agent.nousresearch.com/docs/user-guide/messaging/discord#troubleshooting" target="_blank" rel="noreferrer">Hermes Discord troubleshooting</a></p>
        </>
      )}
      {platform === "slack" && (
        <>
          <p>Use a Slack workspace where you can install an app. Save the connection on the OMA host.</p>
          <ol>
            <li><strong>Create from a manifest.</strong> Run <code>hermes slack manifest --agent-view &gt; slack-manifest.json</code>. If <code>hermes</code> is unavailable on your path, use the bundled <code>bin/hermes</code> in your OMA Agent release under <code>.oma/agent-runtime/releases/</code>. In <a href="https://api.slack.com/apps" target="_blank" rel="noreferrer">Slack App Management</a>, choose <strong>Create New App → From an app manifest</strong>, select your workspace, and paste the JSON. The manifest sets up Socket Mode, bot permissions, and message events.</li>
            <li><strong>Generate an app-level token.</strong> In <strong>Basic Information → App-Level Tokens</strong>, generate a token with the <code>connections:write</code> scope. Copy the token starting with <code>xapp-</code>.</li>
            <li><strong>Install the app.</strong> In <strong>App Home</strong>, check that the <strong>Messages Tab</strong> is enabled and users can send messages from it. Then open <strong>Install App</strong>, choose <strong>Install to Workspace</strong>, and copy the <strong>Bot User OAuth Token</strong> starting with <code>xoxb-</code>.</li>
            <li><strong>Allow your account.</strong> In Slack, open your full profile, open the <strong>More</strong> menu, and select <strong>Copy member ID</strong>.</li>
            <li><strong>Save and test.</strong> In <code>.oma/agent/.env</code> under your OMA installation, set <code>SLACK_APP_TOKEN</code> to the <code>xapp-</code> token, <code>SLACK_BOT_TOKEN</code> to the <code>xoxb-</code> token, and <code>SLACK_ALLOWED_USERS</code> to your member ID. Give the gateway up to 30 seconds, then open your app under <strong>Apps</strong> in Slack and send <em>Hello</em> in <strong>Messages</strong>.</li>
          </ol>
          <p><strong>Can’t send a DM?</strong> Check the App Home Messages Tab settings. If you can send a message and get no reply, check that <code>message.im</code> is subscribed, reinstall after permission changes, and verify both tokens and your member ID. <a href="https://hermes-agent.nousresearch.com/docs/user-guide/messaging/slack#troubleshooting" target="_blank" rel="noreferrer">Hermes Slack troubleshooting</a></p>
        </>
      )}
      {platform === "signal" && (
        <ol>
          <li>On the OMA Agent host, install <a href="https://github.com/AsamK/signal-cli" target="_blank" rel="noreferrer">signal-cli</a> and run <code>signal-cli link -n OMA</code>. Link it from <strong>Signal → Settings → Linked Devices</strong>.</li>
          <li>Run <code>signal-cli --account +15551234567 daemon --http 127.0.0.1:8080</code> with your linked phone number and keep the daemon running.</li>
          <li>Enter the daemon’s loopback URL, linked phone number, and allowed sender numbers or UUIDs. Select <strong>Connect Signal</strong> and refresh the status.</li>
          <li>Message the linked account from an allowed sender. If you linked your personal account, allow your own number and test using <strong>Note to Self</strong>.</li>
        </ol>
      )}
    </details>
  );
}
