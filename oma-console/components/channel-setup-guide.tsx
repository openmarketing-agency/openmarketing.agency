/** Guides operators through provider setup, credential entry, and a first test message. */

import type { PersonalChannel } from "@/lib/channel-settings";

export function ChannelSetupGuide({ platform }: { platform: PersonalChannel }) {
  return (
    <details className="channel-setup-guide">
      <summary>Setup guide</summary>
      {platform === "telegram" && (
        <ol>
          <li>Open <a href="https://t.me/BotFather" target="_blank" rel="noreferrer">@BotFather</a>, send <code>/newbot</code>, and follow the prompts. Copy the bot token.</li>
          <li>Get your numeric Telegram user ID from <a href="https://t.me/userinfobot" target="_blank" rel="noreferrer">@userinfobot</a>. Enter it with the bot token below and select <strong>Connect Telegram</strong>.</li>
          <li>Refresh the status, then open your bot in Telegram, select <strong>Start</strong>, and send a message.</li>
        </ol>
      )}
      {platform === "whatsapp" && (
        <ol>
          <li>Select <strong>Link WhatsApp</strong> on this page.</li>
          <li>On your phone, open <strong>WhatsApp → Linked devices → Link a device</strong> and scan the QR code.</li>
          <li>After scanning, select <strong>Save connection</strong>. In WhatsApp, open <strong>Message yourself</strong> and send a message to your agent.</li>
        </ol>
      )}
      {platform === "discord" && (
        <ol>
          <li>Create an application in the <a href="https://discord.com/developers/applications" target="_blank" rel="noreferrer">Discord Developer Portal</a>. Under <strong>Bot</strong>, enable <strong>Server Members Intent</strong> and <strong>Message Content Intent</strong>, then copy the bot token.</li>
          <li>Use the installation link to add the bot to a private server so you can find it and open a direct message.</li>
          <li>In Discord, enable <strong>Settings → Advanced → Developer Mode</strong>, then right-click your profile and select <strong>Copy User ID</strong>. Paste the token and your user ID below.</li>
          <li>Select <strong>Connect Discord</strong> and refresh the status. Open the bot’s profile, select Message, and send a test message.</li>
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
    </details>
  );
}
