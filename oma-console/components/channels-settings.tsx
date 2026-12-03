/** Lets the workspace operator save messaging credentials and check connections. */

"use client";

import { ChevronDown, Gamepad2, Hash, MessageCircle, RefreshCw, Send, ShieldCheck } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";

import { WhatsAppLink } from "@/components/whatsapp-link";
import { ChannelSetupGuide } from "@/components/channel-setup-guide";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { ChannelSettings, ChannelUpdate, PersonalChannel } from "@/lib/channel-settings";

import "./channels-settings.css";

type ManagedChannel = PersonalChannel | "slack";
type CredentialChannel = Exclude<ManagedChannel, "whatsapp">;

const channelNames = {
  telegram: "Telegram",
  whatsapp: "WhatsApp",
  discord: "Discord",
  signal: "Signal",
  slack: "Slack",
} satisfies Record<ManagedChannel, string>;

const connectionDetails = {
  telegram: { icon: Send, allowedLabel: "Allowed Telegram user IDs", placeholder: "123456789, 987654321", button: "Connect Telegram" },
  discord: { icon: Gamepad2, allowedLabel: "Allowed Discord user IDs", placeholder: "284102345871466496", button: "Connect Discord" },
  signal: { icon: ShieldCheck, allowedLabel: "Allowed Signal phone numbers or UUIDs", placeholder: "+15551234567", button: "Connect Signal" },
  slack: { icon: Hash, allowedLabel: "Allowed Slack member IDs", placeholder: "U01ABC2DEF3", button: "Connect Slack" },
} satisfies Record<CredentialChannel, { icon: typeof Send; allowedLabel: string; placeholder: string; button: string }>;

const connectableChannels = Object.keys(connectionDetails) as CredentialChannel[];

function channelStatus(settings: ChannelSettings, platform: ManagedChannel) {
  const connection = settings.connections[platform];
  if (!connection) return "Agent update required";
  const { configured, disabled, state } = connection;
  if (disabled) return state === "connected" || state === "connecting" || state === "retrying"
    ? "Disconnecting" : "Disconnected";
  if (state === "connected") return "Connected";
  if (state === "fatal") {
    if (connection.issue === "discord_intents_required") return "Enable bot intents";
    if (connection.issue === "discord_auth_error") return "Token rejected";
    return "Connection error";
  }
  if (state === "connecting" || state === "retrying") return "Connecting";
  if (configured) return settings.gatewayRunning ? (platform === "whatsapp" ? "Link saved" : "Credentials saved") : "Gateway offline";
  return "Not connected";
}

function ConnectionToggle({ platform, settings, busy, save }: {
  platform: ManagedChannel;
  settings: ChannelSettings;
  busy: boolean;
  save: (update: ChannelUpdate) => Promise<boolean>;
}) {
  const connection = settings.connections[platform];
  if (!connection || !(connection.configured || connection.disabled || connection.state)) return null;
  const label = connection.disabled ? "Reconnect" : "Disconnect";
  return (
    <div>
      <Button type="button" variant={connection.disabled ? "default" : "outline"} disabled={busy}
        onClick={() => void save({ kind: "enabled", platform, enabled: connection.disabled })}>
        {label} {channelNames[platform]}
      </Button>
    </div>
  );
}

function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return <div className="channel-field"><label htmlFor={id}>{label}</label>{children}</div>;
}

function SecretField({ platform, field, label, saved, maxLength }: {
  platform: CredentialChannel;
  field: string;
  label: string;
  saved: boolean;
  maxLength: number;
}) {
  const id = `channel-${platform}-${field}`;
  return (
    <Field id={id} label={label}>
      <Input id={id} name={field} type="password" autoComplete="new-password" spellCheck={false}
        maxLength={maxLength} placeholder={saved ? "Saved. Enter a new value." : undefined}
        required={!saved} />
    </Field>
  );
}

function ConnectionRow({ platform, settings, busy, save }: {
  platform: CredentialChannel;
  settings: ChannelSettings;
  busy: boolean;
  save: (update: ChannelUpdate) => Promise<boolean>;
}) {
  const { icon: Icon, allowedLabel, placeholder, button } = connectionDetails[platform];
  const connection = settings.connections[platform];
  const saved = (key: string) => connection?.savedFields.includes(key) ?? false;
  const fields = connection?.publicFields;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const read = (key: string) => String(data.get(key) ?? "").trim();
    const allowedUsers = read("allowedUsers");
    let update: ChannelUpdate;
    if (platform === "signal") {
      update = { kind: "connection", platform, values: { allowedUsers, httpUrl: read("httpUrl"), account: read("account") } };
    } else if (platform === "slack") {
      update = { kind: "connection", platform, values: { allowedUsers, botToken: read("botToken"), appToken: read("appToken") } };
    } else {
      update = { kind: "connection", platform, values: { allowedUsers, botToken: read("botToken") } };
    }
    if (await save(update)) {
      for (const input of form.querySelectorAll<HTMLInputElement>('input[type="password"]')) input.value = "";
    }
  }

  return (
    <details className="channel-connection">
      <summary>
        <Icon size={18} aria-hidden="true" />
        <h3>{channelNames[platform]}</h3>
        <span className="channel-status" data-live={connection?.state === "connected" && !connection.disabled}>
          {channelStatus(settings, platform)}
        </span>
        <ChevronDown className="channel-chevron" size={16} aria-hidden="true" />
      </summary>
      <form onSubmit={submit} className="channel-form">
        {platform === "discord" && connection?.state === "connected" && !connection.disabled && (
          <p>In Discord, open the server where you installed the bot. Find it in the member list, open its profile, and select <strong>Message</strong> to start a direct chat.</p>
        )}
        {!connection?.disabled && connection?.state === "fatal" && <p role="status">
          {connection.issue === "discord_intents_required"
            ? <>Discord blocked the connection. In the Developer Portal, open <strong>Bot → Privileged Gateway Intents</strong>. Turn on <strong>Server Members Intent</strong> and <strong>Message Content Intent</strong>, and select <strong>Save Changes</strong>. Then disconnect and reconnect Discord here.</>
            : connection.issue === "discord_auth_error"
              ? <>Discord rejected the bot token. In the Developer Portal, open <strong>Bot → Reset Token</strong>, then paste and save the new token here.</>
              : "The gateway could not start this channel. Check the credentials and agent logs."}
        </p>}
        <ChannelSetupGuide platform={platform} />
        {!connection && <p>Update OMA Agent to connect {channelNames[platform]}.</p>}
        {connection && !connection.disabled && <fieldset disabled={busy} className="channel-fields">
          {platform === "telegram" && (
            <SecretField platform={platform} field="botToken" label="Bot token" saved={saved("botToken")} maxLength={160} />
          )}
          {platform === "discord" && (
            <SecretField platform={platform} field="botToken" label="Discord bot token" saved={saved("botToken")} maxLength={512} />
          )}
          {platform === "slack" && (
            <>
              <SecretField platform={platform} field="appToken" label="App-Level Token (xapp-)" saved={saved("appToken")} maxLength={4096} />
              <SecretField platform={platform} field="botToken" label="Bot User OAuth Token (xoxb-)" saved={saved("botToken")} maxLength={4096} />
            </>
          )}
          {platform === "signal" && (
            <>
              <Field id="signal-http-url" label="signal-cli HTTP URL">
                <Input id="signal-http-url" name="httpUrl" type="url" maxLength={32} spellCheck={false}
                  defaultValue={fields?.httpUrl ?? (saved("httpUrl") ? "" : "http://127.0.0.1:8080")}
                  placeholder={saved("httpUrl") ? "Saved. Enter a loopback URL to replace it." : undefined}
                  required={!saved("httpUrl")} />
              </Field>
              <Field id="signal-account" label="Linked Signal phone number">
                <Input id="signal-account" name="account" type="tel" maxLength={16} defaultValue={fields?.account}
                  placeholder="+15551234567" required={!saved("account")} />
              </Field>
            </>
          )}
          <Field id={`${platform}-allowed-users`} label={allowedLabel}>
            <Input id={`${platform}-allowed-users`} name="allowedUsers" defaultValue={connection.allowedUsers} maxLength={4096}
              placeholder={placeholder} required />
          </Field>
          <p>{platform === "signal"
            ? "Include the country code in phone numbers and separate entries with commas."
            : "Separate entries with commas."} Existing gateway access rules still apply.</p>
          <div><Button type="submit">{connection.configured ? "Save credentials" : button}</Button></div>
        </fieldset>}
        {connection?.disabled && <p role="status">Reconnect this channel to resume messages and alerts.</p>}
        <ConnectionToggle platform={platform} settings={settings} busy={busy} save={save} />
      </form>
    </details>
  );
}

export function ChannelsSettings({ initial, initialError }: { initial?: ChannelSettings; initialError?: string }) {
  const [settings, setSettings] = useState(initial);
  const [error, setError] = useState(initialError ?? "");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  async function load(update?: ChannelUpdate) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/workspace/channels", update ? {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(update),
      } : { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) {
        setError(typeof payload?.error === "string" ? payload.error : "Could not reach the agent workspace.");
        return false;
      }
      const next = payload as ChannelSettings;
      setSettings(next);
      const message = update?.kind === "enabled"
        ? `${channelNames[update.platform]} ${update.enabled ? "reconnect" : "disconnect"} saved.`
        : update ? "Credentials saved." : "Channel status refreshed.";
      setNotice(update && next.gatewayRunning ? `${message} The gateway checks for changes every 30 seconds.` : message);
      return true;
    } catch {
      setError("Could not reach the agent workspace. Try again.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="channels-settings">
      <section aria-labelledby="connections-heading">
        <div className="channel-section-heading">
          <h2 id="connections-heading">Connections</h2>
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void load()}>
            <RefreshCw aria-hidden="true" /> Refresh status
          </Button>
        </div>
        {error && <Alert variant="destructive" className="mb-3"><AlertDescription>{error}</AlertDescription></Alert>}
        {(notice || busy) && <p className="notice" role="status">{busy ? "Updating Channels…" : notice}</p>}
        {settings && (
          <>
            {!settings.gatewayRunning && <p className="notice">The gateway is offline. Saved changes apply when it starts.</p>}
            <div className="channel-connections">
              <details className="channel-connection">
                <summary>
                  <MessageCircle size={18} aria-hidden="true" />
                  <h3>{channelNames.whatsapp}</h3>
                  <span className="channel-status" data-live={settings.connections.whatsapp.state === "connected" && !settings.connections.whatsapp.disabled}>
                    {channelStatus(settings, "whatsapp")}
                  </span>
                  <ChevronDown className="channel-chevron" size={16} aria-hidden="true" />
                </summary>
                <WhatsAppLink connection={settings.connections.whatsapp} updating={busy} onLinked={() => void load()}>
                  <ConnectionToggle platform="whatsapp" settings={settings} busy={busy} save={load} />
                </WhatsAppLink>
              </details>
              {connectableChannels.map((platform) => (
                <ConnectionRow key={platform} platform={platform} settings={settings} busy={busy} save={load} />
              ))}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
