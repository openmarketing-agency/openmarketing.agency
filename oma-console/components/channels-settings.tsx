/** Lets the workspace operator save messaging credentials and check connections. */

"use client";

import { ChevronDown, RefreshCw } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";

import { WhatsAppLink } from "@/components/whatsapp-link";
import { ChannelSetupGuide } from "@/components/channel-setup-guide";
import { Cushion, logos } from "@/components/design-system";
import type { ChannelSettings, ChannelUpdate, PersonalChannel } from "@/lib/channel-settings";

import "./channels-settings.css";

type ManagedChannel = PersonalChannel | "slack";
type CredentialChannel = Exclude<ManagedChannel, "whatsapp">;
type ManagedChannelUpdate = ChannelUpdate & { platform: ManagedChannel };

const channelNames = {
  telegram: "Telegram",
  whatsapp: "WhatsApp",
  discord: "Discord",
  slack: "Slack",
} satisfies Record<ManagedChannel, string>;

const channelLines = {
  whatsapp: "Link your personal WhatsApp, then talk to your agent in Message yourself.",
  telegram: "Talk to your agent through your own Telegram bot.",
  discord: "Add the OMA bot to a server and talk to it in a private channel.",
  slack: "Install the OMA app in your workspace and message it directly.",
} satisfies Record<ManagedChannel, string>;

const connectionDetails = {
  telegram: { allowedLabel: "Allowed Telegram user IDs", placeholder: "123456789, 987654321", button: "Connect Telegram" },
  discord: { allowedLabel: "Allowed Discord user IDs", placeholder: "284102345871466496", button: "Connect Discord" },
  slack: { allowedLabel: "Allowed Slack member IDs", placeholder: "U01ABC2DEF3", button: "Connect Slack" },
} satisfies Record<CredentialChannel, { allowedLabel: string; placeholder: string; button: string }>;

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

/** A status's tone: green when connected, peach when something needs fixing. */
function statusTone(status: string) {
  if (status === "Connected") return "good";
  return ["Enable bot intents", "Token rejected", "Connection error", "Gateway offline", "Agent update required"].includes(status) ? "warn" : undefined;
}

/** A channel's row: its logo, name, what it does and its status. Opening it shows how to connect it. */
function ChannelFold({ platform, settings, children }: { platform: ManagedChannel; settings: ChannelSettings; children: ReactNode }) {
  const status = channelStatus(settings, platform);
  const logo = logos[platform]?.src;
  return (
    <details className="ds-fold channel-connection">
      <summary className="ds-fold-head">
        <span className="ds-ball" data-size="sm" aria-hidden="true">
          {/* eslint-disable-next-line @next/next/no-img-element -- a small SVG from the design system */}
          {logo ? <img src={logo} alt="" /> : <svg width="20" height="20" viewBox="0 0 24 24"><rect x="2" y="2" width="20" height="20" rx="5"
            fill="none" stroke="#C9C2B7" strokeWidth="2" strokeDasharray="3 3" /></svg>}
        </span>
        <div><strong>{channelNames[platform]}</strong><small>{channelLines[platform]}</small></div>
        <span className="ds-status" data-tone={statusTone(status)}><i aria-hidden="true" />{status}</span>
        <ChevronDown size={18} strokeWidth={2.2} aria-hidden="true" />
      </summary>
      <div className="ds-fold-body">{children}</div>
    </details>
  );
}

function ConnectionToggle({ platform, settings, busy, save }: {
  platform: ManagedChannel;
  settings: ChannelSettings;
  busy: boolean;
  save: (update: ManagedChannelUpdate) => Promise<boolean>;
}) {
  const connection = settings.connections[platform];
  if (!connection || !(connection.configured || connection.disabled || connection.state)) return null;
  const label = `${connection.disabled ? "Reconnect" : "Disconnect"} ${channelNames[platform]}`;
  const toggle = () => void save({ kind: "enabled", platform, enabled: connection.disabled });
  return connection.disabled
    ? <Cushion type="button" tone="navy" size="xs" disabled={busy} onClick={toggle}>{label}</Cushion>
    : <button type="button" className="ds-quiet" data-tone="danger" disabled={busy} onClick={toggle}>{label}</button>;
}

function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: ReactNode }) {
  return <div className="ds-field"><label htmlFor={id}>{label}</label>{children}{hint && <small>{hint}</small>}</div>;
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
    <Field id={id} label={label} hint={saved ? "Saved. Enter a new value to replace it." : undefined}>
      <input className="ds-input" id={id} name={field} type="password" autoComplete="new-password" spellCheck={false}
        maxLength={maxLength} placeholder={saved ? "••••••••••••" : undefined} required={!saved} />
    </Field>
  );
}

function ConnectionRow({ platform, settings, busy, save }: {
  platform: CredentialChannel;
  settings: ChannelSettings;
  busy: boolean;
  save: (update: ManagedChannelUpdate) => Promise<boolean>;
}) {
  const { allowedLabel, placeholder, button } = connectionDetails[platform];
  const connection = settings.connections[platform];
  const saved = (key: string) => connection?.savedFields.includes(key) ?? false;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const read = (key: string) => String(data.get(key) ?? "").trim();
    const allowedUsers = read("allowedUsers");
    let update: ManagedChannelUpdate;
    if (platform === "slack") {
      update = { kind: "connection", platform, values: { allowedUsers, botToken: read("botToken"), appToken: read("appToken") } };
    } else {
      update = { kind: "connection", platform, values: { allowedUsers, botToken: read("botToken") } };
    }
    if (await save(update)) {
      for (const input of form.querySelectorAll<HTMLInputElement>('input[type="password"]')) input.value = "";
    }
  }

  return (
    <ChannelFold platform={platform} settings={settings}>
      <form onSubmit={submit} className="channel-form">
        {platform === "discord" && connection?.state === "connected" && !connection.disabled && (
          <p>In Discord, open the server where you installed the bot. Find it in the member list, open its profile, and select <strong>Message</strong> to start a direct chat.</p>
        )}
        {!connection?.disabled && connection?.state === "fatal" && <p className="ds-warn" role="status">
          {connection.issue === "discord_intents_required"
            ? <>Discord blocked the connection. In the Developer Portal, open <strong>Bot → Privileged Gateway Intents</strong>. Turn on <strong>Server Members Intent</strong> and <strong>Message Content Intent</strong>, and select <strong>Save Changes</strong>. Then disconnect and reconnect Discord here.</>
            : connection.issue === "discord_auth_error"
              ? <>Discord rejected the bot token. In the Developer Portal, open <strong>Bot → Reset Token</strong>, then paste and save the new token here.</>
              : "The gateway could not start this channel. Check the credentials and agent logs."}
        </p>}
        <ChannelSetupGuide platform={platform} />
        {!connection && <p>Update OMA Agent to connect {channelNames[platform]}.</p>}
        {connection && !connection.disabled && <fieldset disabled={busy} className="channel-fields">
          <div className="ds-two">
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
            <Field id={`${platform}-allowed-users`} label={allowedLabel} hint="Separate with commas. Messages from anyone else are ignored.">
              <input className="ds-input" id={`${platform}-allowed-users`} name="allowedUsers" defaultValue={connection.allowedUsers} maxLength={4096}
                placeholder={placeholder} required />
            </Field>
          </div>
        </fieldset>}
        {connection?.disabled && <p role="status">Reconnect this channel to resume messages and alerts.</p>}
        <div className="channel-actions">
          {connection && !connection.disabled && <Cushion type="submit" tone="navy" size="xs" disabled={busy}>
            {connection.configured ? "Save credentials" : button}
          </Cushion>}
          <ConnectionToggle platform={platform} settings={settings} busy={busy} save={save} />
        </div>
      </form>
    </ChannelFold>
  );
}

export function ChannelsSettings({ initial, initialError }: { initial?: ChannelSettings; initialError?: string }) {
  const [settings, setSettings] = useState(initial);
  const [error, setError] = useState(initialError ?? "");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  async function load(update?: ManagedChannelUpdate) {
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
    <section className="ds-panel ds-section channels-settings" aria-labelledby="connections-heading">
      <div className="ds-section-title">
        <h3 id="connections-heading">Connections</h3>
        <Cushion type="button" size="xs" disabled={busy} onClick={() => void load()}>
          <RefreshCw size={14} strokeWidth={2.4} aria-hidden="true" /> Refresh status
        </Cushion>
      </div>
      <p className="ds-lead">Message your agents from the apps you already use. Each channel only answers the people you allow.</p>
      {error && <p className="ds-warn" data-tone="bad" role="alert">{error}</p>}
      {(notice || busy) && <p className="ds-saved" role="status">{busy ? "Updating Channels…" : notice}</p>}
      {settings && (
        <>
          {!settings.gatewayRunning && <p className="ds-warn">The gateway is offline. Saved changes apply when it starts.</p>}
          <div className="channel-connections">
            <ChannelFold platform="whatsapp" settings={settings}>
              <WhatsAppLink connection={settings.connections.whatsapp} updating={busy} onLinked={() => void load()}>
                <div className="channel-actions"><ConnectionToggle platform="whatsapp" settings={settings} busy={busy} save={load} /></div>
              </WhatsAppLink>
            </ChannelFold>
            {connectableChannels.map((platform) => (
              <ConnectionRow key={platform} platform={platform} settings={settings} busy={busy} save={load} />
            ))}
          </div>
        </>
      )}
    </section>
  );
}
