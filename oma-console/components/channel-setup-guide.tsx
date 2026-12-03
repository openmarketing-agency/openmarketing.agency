/** Guides operators through provider setup, credential entry, and a first test message. */

import type { PersonalChannel } from "@/lib/channel-settings";

export function ChannelSetupGuide({ platform }: { platform: PersonalChannel | "slack" }) {
  return (
    <details className="channel-setup-guide">
      <summary>Setup guide</summary>
      {platform === "telegram" && (
        <>
          <ol>
            <li>Open <a href="https://t.me/BotFather" target="_blank" rel="noreferrer">@BotFather</a>, send <code>/newbot</code>, and follow the prompts. Copy the bot token.</li>
            <li>Message <a href="https://t.me/userinfobot" target="_blank" rel="noreferrer">@userinfobot</a> to find your numeric Telegram user ID. In OMA, paste it into <strong>Allowed Telegram user IDs</strong>, paste the bot token, then select <strong>Connect Telegram</strong>.</li>
            <li>When OMA shows <strong>Connected</strong>, open your bot in Telegram, tap <strong>Start</strong>, and send <code>Hello</code>.</li>
            <li>Send <code>/approval</code> to see posts waiting for approval or <code>/blockers</code> to see blocked tasks.</li>
          </ol>
          <p><strong>Get alerts in this chat.</strong> Keep only your own ID in <strong>Allowed Telegram user IDs</strong>. Once you tap <strong>Start</strong> in the bot chat, OMA automatically sends approval and blocker alerts there.</p>
          <p><strong>Handle a blocker.</strong> Tap <strong>Comment</strong> and reply to the bot’s prompt, or tap <strong>Unblock</strong> to resume the task.</p>
        </>
      )}
      {platform === "whatsapp" && (
        <>
          <ol>
            <li><strong>Show the QR code.</strong> Open OMA on a screen you can scan with your phone and select <strong>Link WhatsApp</strong>.</li>
            <li><strong>Link from your phone.</strong> In WhatsApp, open <strong>Settings</strong> on iPhone or the <strong>three-dot menu</strong> on Android. Tap <strong>Linked devices → Link a device</strong> and scan OMA’s QR code.</li>
            <li><strong>Save in OMA.</strong> After WhatsApp accepts the scan, select <strong>Save connection</strong>. Give the gateway up to 30 seconds, then select <strong>Refresh status</strong> and look for <strong>Connected</strong>.</li>
            <li><strong>Send a test message.</strong> In WhatsApp, tap <strong>New chat</strong>, choose your own contact labeled <strong>Message yourself</strong>, and send <em>Hello</em>. Look for replies and automatic approval and blocker alerts in that chat.</li>
          </ol>
          <p><strong>Act on an alert.</strong> Reply to the alert with <em>approve</em>, your comment, or your answer. For a command approval, reply <em>approve</em> to run it once or <em>deny</em> to stop it.</p>
          <p><strong>Handle a blocker.</strong> Reply to the blocker alert with your comment or send <code>unblock</code> as a reply to resume it. You can also use the command shown in the alert.</p>
          <p><strong>QR expired?</strong> Select <strong>Link WhatsApp</strong> again. If the device was unlinked and OMA shows a connection error, select <strong>Relink WhatsApp</strong>.</p>
        </>
      )}
      {platform === "discord" && (
        <>
          <p>If you need a server, click <strong>+</strong> in Discord’s left sidebar. Choose <strong>Create My Own → For me and my friends</strong>, give your server a name, and click <strong>Create</strong>.</p>
          <ol>
            <li><strong>Create the bot.</strong> In the <a href="https://discord.com/developers/applications" target="_blank" rel="noreferrer">Discord Developer Portal</a>, click <strong>New Application</strong>. Give it a name you’ll recognize, then click <strong>Create</strong>. If you already made the app, open it.</li>
            <li><strong>Let the bot read messages.</strong> Open <strong>Bot</strong> in the sidebar and scroll to <strong>Privileged Gateway Intents</strong>. Turn on <strong>Server Members Intent</strong> and <strong>Message Content Intent</strong>. Click <strong>Save Changes</strong>.</li>
            <li><strong>Get the bot token.</strong> Under <strong>Bot → Token</strong>, click <strong>Reset Token</strong> and copy the token. If you already saved the token in OMA, skip this step.</li>
            <li><strong>Make an invite link.</strong> In <strong>Bot</strong>, turn on <strong>Public Bot</strong> and leave <strong>Require OAuth2 Code Grant</strong> off. In <strong>Installation</strong>, turn on <strong>Guild Install</strong> and choose <strong>Discord Provided Link</strong>.</li>
            <li><strong>Choose what the bot can do.</strong> Under <strong>Default Install Settings → Guild Install</strong>, add <code>bot</code> and <code>applications.commands</code>. Select <strong>View Channels</strong>, <strong>Send Messages</strong>, <strong>Read Message History</strong>, <strong>Embed Links</strong>, and <strong>Attach Files</strong>. Save changes, then copy the install link.</li>
            <li><strong>Add the bot to your server.</strong> Open the copied link, select <strong>Add to Server</strong>, pick your server, then click <strong>Continue → Authorize</strong>. Complete the CAPTCHA if Discord asks.</li>
            <li><strong>Enter your details in OMA.</strong> In Discord, turn on <strong>User Settings → Advanced → Developer Mode</strong>. Right-click your own profile and select <strong>Copy User ID</strong>. Paste that number into <strong>Allowed Discord user IDs</strong> below. Paste the token and click <strong>Connect Discord</strong>, or leave the saved token blank and click <strong>Save credentials</strong>.</li>
            <li><strong>Start chatting.</strong> In OMA, click <strong>Refresh status</strong> and look for <strong>Connected</strong>. In Discord, open your server and click <strong>Show Member List</strong>. Click the bot, select <strong>Message</strong>, and send <em>Hello</em>.</li>
          </ol>
          <p><strong>Get alerts in a DM.</strong> Keep only your own ID in <strong>Allowed Discord user IDs</strong>. OMA sends approvals, blockers, and Console questions to your private chat with the bot.</p>
          <p><strong>Handle a blocker.</strong> Read the details above the alert. Select <strong>Comment</strong> to open a form or <strong>Unblock</strong> to resume the task.</p>
          <p><strong>Chatting in a server channel?</strong> Type <code>@YourBot hello</code> and select the bot’s name from Discord’s suggestions. The bot may open a thread for its reply. Give it <strong>Create Public Threads</strong> and <strong>Send Messages in Threads</strong> in that channel.</p>
          <p><strong>Checking OMA items?</strong> Use <code>/approval</code> for pending publications and <code>/blockers</code> for blocked tasks in any chat where Hermes allows you to run commands. Use <code>/approve</code> when the agent asks you to approve a tool command.</p>
          <p><strong>Bot still offline?</strong> Check step 2 first. After saving the two switches, select <strong>Disconnect Discord</strong> in OMA, then <strong>Reconnect Discord</strong> once it shows <strong>Disconnected</strong>.</p>
          <p><strong>Bot missing from the member list?</strong> Open the invite link again and check that you picked the right server. <a href="https://hermes-agent.nousresearch.com/docs/user-guide/messaging/discord#troubleshooting" target="_blank" rel="noreferrer">Hermes Discord troubleshooting</a></p>
          <p>If you keep <strong>Public Bot</strong> off, use the <a href="https://hermes-agent.nousresearch.com/docs/user-guide/messaging/discord#option-b-manual-url" target="_blank" rel="noreferrer">manual invite link</a> for steps 4–6.</p>
        </>
      )}
      {platform === "slack" && (
        <>
          <p>Use a Slack workspace where you can install an app.</p>
          <ol>
            <li><strong>Create from a manifest.</strong> Run <code>hermes slack manifest --agent-view &gt; slack-manifest.json</code>. If <code>hermes</code> is unavailable on your path, use the bundled <code>bin/hermes</code> in your OMA Agent release under <code>.oma/agent-runtime/releases/</code>. In <a href="https://api.slack.com/apps" target="_blank" rel="noreferrer">Slack App Management</a>, choose <strong>Create New App → From an app manifest</strong>, select your workspace, and paste the JSON. The manifest sets up Socket Mode, bot permissions, and message events.</li>
            <li><strong>Generate an app-level token.</strong> In <strong>Basic Information → App-Level Tokens</strong>, generate a token with the <code>connections:write</code> scope. Copy the token starting with <code>xapp-</code>.</li>
            <li><strong>Install the app.</strong> In <strong>App Home</strong>, check that the <strong>Messages Tab</strong> is enabled and users can send messages from it. Then open <strong>Install App</strong>, choose <strong>Install to Workspace</strong>, and copy the <strong>Bot User OAuth Token</strong> starting with <code>xoxb-</code>.</li>
            <li><strong>Allow your account.</strong> In Slack, open your full profile, open the <strong>More</strong> menu, and select <strong>Copy member ID</strong>.</li>
            <li><strong>Connect in OMA.</strong> Fill in <strong>App-Level Token (xapp-)</strong>, <strong>Bot User OAuth Token (xoxb-)</strong>, and <strong>Allowed Slack member IDs</strong> below. Select <strong>Connect Slack</strong>. Give the gateway up to 30 seconds, then select <strong>Refresh status</strong>.</li>
            <li><strong>Send a test message.</strong> Once OMA shows <strong>Connected</strong>, open your app under <strong>Apps</strong> in Slack and send <em>Hello</em> in <strong>Messages</strong>.</li>
          </ol>
          <p><strong>Get alerts in a DM.</strong> Keep only your own ID in <strong>Allowed Slack member IDs</strong>. OMA sends approvals, blockers, and questions to the app’s <strong>Messages</strong> tab. Use the buttons on each alert to approve, comment, or answer.</p>
          <p><strong>Handle a blocker.</strong> Select <strong>Comment</strong> to open a form or <strong>Unblock</strong> to resume the task.</p>
          <p><strong>Can’t send a DM?</strong> Check the App Home Messages Tab settings. If you can send a message and get no reply, check that <code>message.im</code> is subscribed, reinstall after permission changes, and verify both tokens and your member ID. <a href="https://hermes-agent.nousresearch.com/docs/user-guide/messaging/slack#troubleshooting" target="_blank" rel="noreferrer">Hermes Slack troubleshooting</a></p>
        </>
      )}
      {platform === "signal" && (
        <ol>
          <li>On the OMA Agent host, install <a href="https://github.com/AsamK/signal-cli" target="_blank" rel="noreferrer">signal-cli</a> and run <code>signal-cli link -n OMA</code>. Link it from <strong>Signal → Settings → Linked Devices</strong>.</li>
          <li>Run <code>signal-cli --account +15551234567 daemon --http 127.0.0.1:8080</code> with your linked phone number and keep the daemon running.</li>
          <li>Enter the daemon’s loopback URL, linked phone number, and allowed sender numbers or UUIDs. Select <strong>Connect Signal</strong> and refresh the status.</li>
          <li>Message the linked account from an allowed sender. OMA sends approvals, blockers, and questions there when you save just one sender. If that’s your linked number, look in <strong>Note to Self</strong>.</li>
          <li>Reply to the alert with <em>approve</em>, your comment, or your answer. For a command approval, reply <em>approve</em> to run it once or <em>deny</em> to stop it.</li>
          <li>Reply to a blocker alert with <code>unblock</code> to resume the task. You can also use the command shown in the alert.</li>
        </ol>
      )}
    </details>
  );
}
