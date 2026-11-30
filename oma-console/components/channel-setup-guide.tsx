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
    </details>
  );
}
