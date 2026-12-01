/** Guides operators through provider setup, credential entry, and a first test message. */

import type { ConnectableChannel } from "@/lib/channel-settings";

export function ChannelSetupGuide({ platform }: { platform: ConnectableChannel }) {
  return (
    <details className="channel-setup-guide">
      <summary>Setup guide</summary>
      {platform === "telegram" && (
        <ol>
          <li>Open <a href="https://t.me/BotFather" target="_blank" rel="noreferrer">@BotFather</a>, send <code>/newbot</code>, and follow the prompts. Copy the bot token.</li>
          <li>Get your numeric Telegram user ID from <a href="https://t.me/userinfobot" target="_blank" rel="noreferrer">@userinfobot</a>. Enter it with the bot token below and select <strong>Connect Telegram</strong>.</li>
          <li>Refresh the status, then open your bot in Telegram, select <strong>Start</strong>, and send a message. For a group, add the bot and mention it in your test message.</li>
        </ol>
      )}
      {platform === "slack" && (
        <ol>
          <li>Create an app in <a href="https://api.slack.com/apps" target="_blank" rel="noreferrer">Slack App Management</a> and choose your workspace.</li>
          <li>Under <strong>Socket Mode</strong>, enable it and generate an app-level token with <code>connections:write</code>. Copy the <code>xapp-</code> token.</li>
          <li>Under <strong>OAuth &amp; Permissions</strong>, add the bot scopes <code>chat:write</code>, <code>app_mentions:read</code>, <code>channels:read</code>, <code>channels:history</code>, <code>groups:read</code>, <code>groups:history</code>, <code>im:read</code>, <code>im:history</code>, and <code>users:read</code>.</li>
          <li>Under <strong>Event Subscriptions</strong>, enable events and subscribe the bot to <code>app_mention</code>, <code>message.channels</code>, <code>message.groups</code>, and <code>message.im</code>. Enable the <strong>Messages</strong> tab and direct messages in <strong>App Home</strong>.</li>
          <li>Install the app to your workspace and copy the <code>xoxb-</code> Bot User OAuth Token. In Slack, open your profile’s <strong>More</strong> menu and select <strong>Copy member ID</strong>. Enter both tokens and your member ID below.</li>
          <li>Connect Slack and refresh the status. DM the bot, or invite it to a channel with <code>/invite @your-bot</code> and mention it in a test message.</li>
        </ol>
      )}
      {platform === "whatsapp_cloud" && (
        <ol>
          <li>In your <a href="https://developers.facebook.com/apps/" target="_blank" rel="noreferrer">Meta app</a>, add WhatsApp and copy the phone number ID and access token from <strong>API Setup</strong>. Copy the app secret from <strong>App settings → Basic</strong>.</li>
          <li>Choose a webhook verify token and enter it below with the Meta credentials and the phone numbers allowed to message the agent. Select <strong>Connect WhatsApp</strong>.</li>
          <li>Expose the WhatsApp webhook through a public HTTPS reverse proxy or tunnel on the gateway host. The default local endpoint is <code>http://127.0.0.1:8090/whatsapp/webhook</code>.</li>
          <li>In Meta’s WhatsApp configuration, set the public callback URL and the same verify token. Verify the callback and subscribe to <code>messages</code>. Send a WhatsApp message from an allowed phone number to verify the full connection.</li>
        </ol>
      )}
      {platform === "discord" && (
        <ol>
          <li>Create an application in the <a href="https://discord.com/developers/applications" target="_blank" rel="noreferrer">Discord Developer Portal</a>. Under <strong>Bot</strong>, enable <strong>Server Members Intent</strong> and <strong>Message Content Intent</strong>, then copy the bot token.</li>
          <li>Use the installation link to add the bot to your server. Grant it channel access, permission to read and send messages, and permission to create and reply in threads.</li>
          <li>In Discord, enable <strong>Settings → Advanced → Developer Mode</strong>, then right-click your profile and select <strong>Copy User ID</strong>. Paste the token and your user ID below.</li>
          <li>Select <strong>Connect Discord</strong> and refresh the status. DM the bot or mention it in a server channel to test.</li>
        </ol>
      )}
      {platform === "signal" && (
        <ol>
          <li>On the OMA Agent host, install <a href="https://github.com/AsamK/signal-cli" target="_blank" rel="noreferrer">signal-cli</a> and run <code>signal-cli link -n OMA</code>. Link it from <strong>Signal → Settings → Linked Devices</strong>.</li>
          <li>Run <code>signal-cli --account +15551234567 daemon --http 127.0.0.1:8080</code> with your linked phone number and keep the daemon running.</li>
          <li>Enter the daemon’s loopback URL, linked phone number, and allowed sender numbers or UUIDs. Select <strong>Connect Signal</strong> and refresh the status.</li>
          <li>Message the linked account from an allowed sender. If you linked your personal account, allow your own number and test using <strong>Note to Self</strong>.</li>
        </ol>
      )}
      {platform === "google_chat" && (
        <ol>
          <li>In a Google Cloud project, enable the <strong>Google Chat API</strong> and <strong>Cloud Pub/Sub API</strong>. Create a service account and download its JSON key.</li>
          <li>Create a topic and a <strong>Pull</strong> subscription. On the topic, grant <code>chat-api-push@system.gserviceaccount.com</code> <strong>Pub/Sub Publisher</strong>. On the subscription, grant your service account <strong>Pub/Sub Subscriber</strong> and <strong>Pub/Sub Viewer</strong>.</li>
          <li>In <strong>Google Chat API → Configuration</strong>, enable direct messages, choose <strong>Cloud Pub/Sub</strong>, and enter the topic name. Make the app visible to your Workspace test users. <a href="https://developers.google.com/workspace/chat/quickstart/pub-sub" target="_blank" rel="noreferrer">Google Cloud setup guide</a></li>
          <li>Paste the full subscription name, upload the JSON key, and enter allowed Workspace email addresses. Select <strong>Connect Google Chat</strong>, refresh the status, and DM the app to test.</li>
        </ol>
      )}
    </details>
  );
}
