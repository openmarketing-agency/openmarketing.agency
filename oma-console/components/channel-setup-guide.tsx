/** Guides operators through provider setup, credential entry, and a first test message. */

import { Gamepad2, Hash, Link2, QrCode, Send, ShieldCheck, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import type { PersonalChannel } from "@/lib/channel-settings";

function GuidePanel({ children, footer, jump }: { children: ReactNode; footer: ReactNode; jump?: ReactNode }) {
  return (
    <div className="channel-guide-panel">
      {jump}
      <div className="channel-guide-stages">{children}</div>
      <div className="channel-guide-footer">{footer}</div>
    </div>
  );
}

function GuideStage({ id, icon: Icon, title, children }: { id: string; icon: LucideIcon; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="channel-guide-stage">
      <h4 id={id}><Icon size={18} aria-hidden="true" /> {title}</h4>
      <ol>{children}</ol>
    </section>
  );
}

function GuideFields({ fields }: { fields: [label: string, value: ReactNode][] }) {
  return (
    <dl className="channel-guide-fields">
      {fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>
  );
}

function GuideCommands({ prefix }: { prefix: "/" | "!" }) {
  return (
    <dl className="channel-guide-commands" aria-label="Chat commands">
      <div><dt><code>{prefix}approval</code></dt><dd>Pending publications</dd></div>
      <div><dt><code>{prefix}blockers</code></dt><dd>Blocked tasks</dd></div>
    </dl>
  );
}

function GuideHelp({ children }: { children: ReactNode }) {
  return (
    <details className="channel-guide-help">
      <summary>Alerts and troubleshooting</summary>
      {children}
    </details>
  );
}

function TextAlertReplies() {
  return (
    <>
      <p>Reply to an alert with <em>approve</em>, your comment, or your answer. For a command approval, reply <em>approve</em> to run it once or <em>deny</em> to stop it.</p>
      <p>Reply to a blocker with <code>unblock</code> to resume the task, or use the command shown in the alert.</p>
    </>
  );
}

export function ChannelSetupGuide({ platform }: { platform: PersonalChannel | "slack" }) {
  return (
    <details className="channel-setup-guide">
      <summary>Setup guide</summary>
      {platform === "telegram" && (
        <GuidePanel footer={
          <>
            <GuideCommands prefix="/" />
            <GuideHelp>
              <p>To get alerts in this chat, keep only your own ID in <strong>Allowed Telegram user IDs</strong> and tap <strong>Start</strong> in your bot chat.</p>
              <p>On a blocker, tap <strong>Comment</strong> and reply to the bot’s prompt, or tap <strong>Unblock</strong> to resume the task.</p>
            </GuideHelp>
          </>
        }>
          <GuideStage id="telegram-create-bot" icon={Send} title="Set up your Telegram bot">
            <li>
              <strong>Create a bot</strong>
              <p>Send <code>/newbot</code> to <a href="https://t.me/BotFather" target="_blank" rel="noreferrer">@BotFather</a>. Follow the prompts and copy the bot token.</p>
            </li>
            <li>
              <strong>Find your user ID</strong>
              <p>Message <a href="https://t.me/userinfobot" target="_blank" rel="noreferrer">@userinfobot</a> and copy your numeric Telegram user ID.</p>
            </li>
          </GuideStage>
          <GuideStage id="telegram-connect-to-oma" icon={Link2} title="Connect to OMA">
            <li>
              <strong>Add your token and ID</strong>
              <GuideFields fields={[
                ["Bot token", "From BotFather"],
                ["Allowed Telegram user IDs", "Your Telegram ID"],
              ]} />
              <p>Select <strong>Connect Telegram</strong>.</p>
            </li>
            <li>
              <strong>Send a test message</strong>
              <p>Once <strong>Connected</strong>, open your bot in Telegram, tap <strong>Start</strong>, and send <code>Hello</code>.</p>
            </li>
          </GuideStage>
        </GuidePanel>
      )}
      {platform === "whatsapp" && (
        <GuidePanel footer={
          <GuideHelp>
            <p>Look for approval and blocker alerts in <strong>Message yourself</strong>.</p>
            <TextAlertReplies />
            <p><strong>QR expired?</strong> Select <strong>Link WhatsApp</strong> again. If the device was unlinked, select <strong>Relink WhatsApp</strong>.</p>
          </GuideHelp>
        }>
          <GuideStage id="whatsapp-link-device" icon={QrCode} title="Link your WhatsApp account">
            <li>
              <strong>Show the QR code</strong>
              <p>Open OMA on a screen you can scan with your phone. Select <strong>Link WhatsApp</strong>.</p>
            </li>
            <li>
              <strong>Scan the code</strong>
              <GuideFields fields={[
                ["iPhone", "WhatsApp → Settings → Linked devices"],
                ["Android", "WhatsApp → three-dot menu → Linked devices"],
              ]} />
              <p>Tap <strong>Link a device</strong> and scan OMA’s QR code.</p>
            </li>
          </GuideStage>
          <GuideStage id="whatsapp-connect-to-oma" icon={Link2} title="Save and start chatting">
            <li>
              <strong>Save in OMA</strong>
              <p>After WhatsApp accepts the scan, select <strong>Save connection</strong>. Wait up to 30 seconds, then select <strong>Refresh status</strong>.</p>
            </li>
            <li>
              <strong>Send a test message</strong>
              <p>In WhatsApp, tap <strong>New chat</strong> and choose your own contact labeled <strong>Message yourself</strong>. Send <code>Hello</code>.</p>
            </li>
          </GuideStage>
        </GuidePanel>
      )}
      {platform === "discord" && (
        <GuidePanel footer={
          <>
            <GuideCommands prefix="/" />
            <GuideHelp>
              <p>Keep only your own ID in <strong>Allowed Discord user IDs</strong> to get alerts in your DM. On a blocker, select <strong>Comment</strong> to open a form or <strong>Unblock</strong> to resume the task.</p>
              <p>Use these commands in chats where your OMA Agent allows them. Use <code>/approve</code> when the agent asks you to approve a tool command.</p>
              <p><strong>Need a server?</strong> Select <strong>+ → Create My Own → For me and my friends</strong>, name it, and select <strong>Create</strong>.</p>
              <p><strong>Bot offline or missing?</strong> Check the two bot intents and the server you picked for the install. After saving the intents, disconnect and reconnect Discord in OMA. If <strong>Public Bot</strong> is off, use the <a href="https://hermes-agent.nousresearch.com/docs/user-guide/messaging/discord#option-b-manual-url" target="_blank" rel="noreferrer">manual invite link</a>.</p>
              <p><strong>Chatting in a server channel?</strong> Mention the bot with <code>@YourBot hello</code>. Give it <strong>Create Public Threads</strong> and <strong>Send Messages in Threads</strong> so it can reply in a thread. <a href="https://hermes-agent.nousresearch.com/docs/user-guide/messaging/discord#troubleshooting" target="_blank" rel="noreferrer">Discord troubleshooting</a></p>
            </GuideHelp>
          </>
        }>
          <GuideStage id="discord-create-bot" icon={Gamepad2} title="Set up your Discord bot">
            <li>
              <strong>Create the app and copy its token</strong>
              <p>In the <a href="https://discord.com/developers/applications" target="_blank" rel="noreferrer">Discord Developer Portal</a>, select <strong>New Application</strong>, name it, and select <strong>Create</strong>. If you already made the app, open it.</p>
              <p>If you still need a token, select <strong>Bot → Reset Token</strong> and copy it.</p>
            </li>
            <li>
              <strong>Allow the bot to read messages</strong>
              <p>In <strong>Bot → Privileged Gateway Intents</strong>, enable <strong>Server Members Intent</strong> and <strong>Message Content Intent</strong>, then save.</p>
            </li>
            <li>
              <strong>Set up the invite link</strong>
              <p>Under <strong>Bot</strong>, turn on <strong>Public Bot</strong> and leave <strong>Require OAuth2 Code Grant</strong> off.</p>
              <p>In <strong>Installation</strong>, enable <strong>Guild Install</strong> and choose <strong>Discord Provided Link</strong>.</p>
              <p>Under <strong>Default Install Settings → Guild Install</strong>, add <code>bot</code> and <code>applications.commands</code>. Allow <strong>View Channels</strong>, <strong>Send Messages</strong>, <strong>Read Message History</strong>, <strong>Embed Links</strong>, and <strong>Attach Files</strong>. Save and copy the link.</p>
            </li>
            <li>
              <strong>Invite the bot</strong>
              <p>Open the link and select <strong>Add to Server</strong>. Choose your server, then select <strong>Continue → Authorize</strong>.</p>
            </li>
          </GuideStage>
          <GuideStage id="discord-connect-to-oma" icon={Link2} title="Connect to OMA">
            <li>
              <strong>Copy your Discord user ID</strong>
              <p>Turn on <strong>User Settings → Advanced → Developer Mode</strong>. Right-click your profile and choose <strong>Copy User ID</strong>.</p>
            </li>
            <li>
              <strong>Add your token and ID</strong>
              <GuideFields fields={[
                ["Discord bot token", "From the app’s Bot page"],
                ["Allowed Discord user IDs", "Your Discord ID"],
              ]} />
              <p>Select <strong>Connect Discord</strong> or <strong>Save credentials</strong> if you already connected the bot.</p>
            </li>
            <li>
              <strong>Send a test message</strong>
              <p>Select <strong>Refresh status</strong>. Once <strong>Connected</strong>, go to your server → <strong>Show Member List</strong> → bot profile → <strong>Message</strong>. Send <code>Hello</code>.</p>
            </li>
          </GuideStage>
        </GuidePanel>
      )}
      {platform === "slack" && (
        <GuidePanel
          jump={<a className="channel-guide-skip" href="#slack-connect-to-oma">Have tokens? Connect to OMA</a>}
          footer={
            <>
              <GuideCommands prefix="!" />
              <GuideHelp>
                <p>To get private alerts, enter only your own member ID. Use the buttons to approve or answer. On a blocker, select <strong>Comment</strong> to open a form or <strong>Unblock</strong> to resume the task.</p>
                <p><strong>Missing a token?</strong> Find <code>xoxb-</code> in <strong>OAuth &amp; Permissions</strong> and <code>xapp-</code> in <strong>Basic Information → App-Level Tokens</strong>. To generate an app-level token, select <strong>Generate Token and Scopes</strong>, add <code>connections:write</code>, and select <strong>Generate</strong>.</p>
                <p><strong>No reply?</strong> Check your saved member ID and the <code>message.im</code> bot event. <a href="https://hermes-agent.nousresearch.com/docs/user-guide/messaging/slack#troubleshooting" target="_blank" rel="noreferrer">Slack troubleshooting</a></p>
              </GuideHelp>
            </>
          }
        >
          <GuideStage id="slack-create-app" icon={Hash} title="Create a Slack app">
            <li>
              <strong>Start a new app</strong>
              <p><a href="https://api.slack.com/apps" target="_blank" rel="noreferrer">Slack App Management</a> → Create New App → Pick features.</p>
              <p>Select <strong>Continue</strong>, name your app, pick your workspace, and continue.</p>
            </li>
            <li>
              <strong>Add Bot Scopes</strong>
              <ul className="channel-guide-scopes" aria-label="Bot scopes">
                <li><code>chat:write</code></li>
                <li><code>im:history</code></li>
                <li><code>im:read</code></li>
                <li><code>im:write</code></li>
                <li><code>users:read</code></li>
              </ul>
              <p>Leave <strong>User scopes</strong> empty and continue.</p>
            </li>
            <li>
              <strong>Subscribe to direct messages</strong>
              <p>Add <code>message.im</code> under <strong>Bot events</strong>.</p>
              <p>Leave <strong>Workspace events</strong> empty and continue.</p>
            </li>
            <li>
              <strong>Review your app</strong>
              <p>Select <strong>Create and Install</strong>, then copy both tokens.</p>
            </li>
          </GuideStage>
          <GuideStage id="slack-connect-to-oma" icon={Link2} title="Connect to OMA">
            <li>
              <strong>Copy your member ID</strong>
              <p>Slack profile → More (⋯) → Copy member ID.</p>
            </li>
            <li>
              <strong>Fill in the three fields below</strong>
              <GuideFields fields={[
                ["App-Level Token", <><code>xapp-</code> token</>],
                ["Bot User OAuth Token", <><code>xoxb-</code> token</>],
                ["Allowed Slack member IDs", "Your member ID"],
              ]} />
              <p>Select <strong>Connect Slack</strong>. After up to 30 seconds, select <strong>Refresh status</strong>.</p>
            </li>
            <li>
              <strong>Send a test message</strong>
              <p>Once <strong>Connected</strong>, open your Slack app under <strong>Apps → Messages</strong> and send <code>Hello</code>.</p>
            </li>
          </GuideStage>
        </GuidePanel>
      )}
      {platform === "signal" && (
        <GuidePanel footer={
          <GuideHelp>
            <p>OMA sends alerts automatically when you save one allowed sender. If that is your linked number, look in <strong>Note to Self</strong>.</p>
            <TextAlertReplies />
            <p><strong>No reply?</strong> Check that <code>signal-cli</code> is running and that the sender is allowed in OMA.</p>
          </GuideHelp>
        }>
          <GuideStage id="signal-link-device" icon={ShieldCheck} title="Link Signal to your agent">
            <li>
              <strong>Link a device</strong>
              <p>Install <a href="https://github.com/AsamK/signal-cli" target="_blank" rel="noreferrer">signal-cli</a> on the OMA Agent host and run <code>signal-cli link -n OMA</code>. Link from <strong>Signal → Settings → Linked Devices</strong>.</p>
            </li>
            <li>
              <strong>Start the Signal service</strong>
              <p><code>signal-cli --account +15551234567 daemon --http 127.0.0.1:8080</code></p>
              <p>Replace the example with your linked number and keep the service running.</p>
            </li>
          </GuideStage>
          <GuideStage id="signal-connect-to-oma" icon={Link2} title="Connect to OMA">
            <li>
              <strong>Fill in the three fields below</strong>
              <GuideFields fields={[
                ["signal-cli HTTP URL", "http://127.0.0.1:8080"],
                ["Linked Signal phone number", "The number you linked"],
                ["Allowed Signal phone numbers or UUIDs", "The senders you want to allow"],
              ]} />
              <p>Select <strong>Connect Signal</strong>, then <strong>Refresh status</strong>.</p>
            </li>
            <li>
              <strong>Send a test message</strong>
              <p>Message the linked account from an allowed sender. If you allowed your linked number, send a message in <strong>Note to Self</strong>.</p>
            </li>
          </GuideStage>
        </GuidePanel>
      )}
    </details>
  );
}
