/** Lets the workspace operator save messaging credentials and check connections. */

"use client";

import { ChevronDown, Gamepad2, Hash, MessageCircle, MessagesSquare, RefreshCw, Send, ShieldCheck } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";

import { ChannelSetupGuide } from "@/components/channel-setup-guide";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Channel, ChannelSettings, ChannelUpdate, ConnectableChannel } from "@/lib/channel-settings";

import "./channels-settings.css";

const channelNames = {
  telegram: "Telegram",
  slack: "Slack",
  whatsapp_cloud: "WhatsApp Business",
  whatsapp: "WhatsApp linked device",
  discord: "Discord",
  signal: "Signal",
  google_chat: "Google Chat",
} satisfies Record<Channel, string>;

const connectionDetails = {
  telegram: { icon: Send, allowedLabel: "Allowed Telegram user IDs", placeholder: "123456789, 987654321", button: "Connect Telegram" },
  slack: { icon: Hash, allowedLabel: "Allowed Slack member IDs", placeholder: "U012ABC3456, U078DEF9012", button: "Connect Slack" },
  whatsapp_cloud: { icon: MessageCircle, allowedLabel: "Allowed WhatsApp phone numbers", placeholder: "15551234567, 15557654321", button: "Connect WhatsApp" },
  discord: { icon: Gamepad2, allowedLabel: "Allowed Discord user IDs", placeholder: "284102345871466496", button: "Connect Discord" },
  signal: { icon: ShieldCheck, allowedLabel: "Allowed Signal phone numbers or UUIDs", placeholder: "+15551234567", button: "Connect Signal" },
  google_chat: { icon: MessagesSquare, allowedLabel: "Allowed Google Chat email addresses", placeholder: "you@example.com", button: "Connect Google Chat" },
} satisfies Record<ConnectableChannel, { icon: typeof Send; allowedLabel: string; placeholder: string; button: string }>;

const connectableChannels = Object.keys(connectionDetails) as ConnectableChannel[];
const serviceAccountFileLimit = 8192;

function channelStatus(settings: ChannelSettings, platform: Channel) {
  const connection = settings.connections[platform];
  if (!connection) return "Agent update required";
  const { configured, disabled, state } = connection;
  if (disabled) return "Disabled";
  if (state === "connected") return platform === "whatsapp_cloud" ? "Webhook listening" : "Connected";
  if (state === "fatal") return "Connection error";
  if (state === "connecting" || state === "retrying") return "Connecting";
  if (configured) return settings.gatewayRunning ? "Credentials saved" : "Gateway offline";
  return "Not connected";
}

function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return <div className="channel-field"><label htmlFor={id}>{label}</label>{children}</div>;
}

function SecretField({ platform, field, label, saved, maxLength }: {
  platform: ConnectableChannel;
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
  platform: ConnectableChannel;
  settings: ChannelSettings;
  busy: boolean;
  save: (update: ChannelUpdate) => Promise<boolean>;
}) {
  const { icon: Icon, allowedLabel, placeholder, button } = connectionDetails[platform];
  const connection = settings.connections[platform];
  const saved = (key: string) => connection?.savedFields.includes(key) ?? false;
  const fields = connection?.publicFields;
  const [fileError, setFileError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const read = (key: string) => String(data.get(key) ?? "").trim();
    const allowedUsers = read("allowedUsers");
    let update: ChannelUpdate;
    switch (platform) {
      case "telegram":
      case "discord":
        update = { kind: "connection", platform, values: { allowedUsers, botToken: read("botToken") } };
        break;
      case "slack":
        update = { kind: "connection", platform, values: { allowedUsers, botToken: read("botToken"), appToken: read("appToken") } };
        break;
      case "whatsapp_cloud":
        update = { kind: "connection", platform, values: {
          allowedUsers, phoneNumberId: read("phoneNumberId"), accessToken: read("accessToken"),
          appSecret: read("appSecret"), verifyToken: read("verifyToken"),
        } };
        break;
      case "signal":
        update = { kind: "connection", platform, values: { allowedUsers, httpUrl: read("httpUrl"), account: read("account") } };
        break;
      case "google_chat": {
        const file = data.get("serviceAccountJson");
        let serviceAccountJson = "";
        setFileError("");
        if (file instanceof File && file.name) {
          if (file.size === 0 || file.size > serviceAccountFileLimit) {
            setFileError("Choose a service account JSON file between 1 byte and 8 KB.");
            return;
          }
          try {
            serviceAccountJson = await file.text();
          } catch {
            setFileError("Couldn’t read the key file. Choose it again and retry.");
            return;
          }
        }
        update = { kind: "connection", platform, values: { allowedUsers, subscriptionName: read("subscriptionName"), serviceAccountJson } };
        break;
      }
    }
    if (await save(update)) {
      for (const input of form.querySelectorAll<HTMLInputElement>('input[type="password"], input[type="file"]')) input.value = "";
    }
  }

  return (
    <details className="channel-connection">
      <summary>
        <Icon size={18} aria-hidden="true" />
        <h3>{channelNames[platform]}</h3>
        <span className="channel-status" data-live={connection?.state === "connected"}>
          {channelStatus(settings, platform)}
        </span>
        <ChevronDown className="channel-chevron" size={16} aria-hidden="true" />
      </summary>
      <form onSubmit={submit} className="channel-form">
        <ChannelSetupGuide platform={platform} />
        {connection ? <fieldset disabled={busy || connection.disabled} className="channel-fields">
          {platform === "telegram" && (
            <SecretField platform={platform} field="botToken" label="Bot token" saved={saved("botToken")} maxLength={160} />
          )}
          {platform === "discord" && (
            <SecretField platform={platform} field="botToken" label="Discord bot token" saved={saved("botToken")} maxLength={512} />
          )}
          {platform === "slack" && (
            <>
              <SecretField platform={platform} field="botToken" label="Bot User OAuth Token (xoxb-)" saved={saved("botToken")} maxLength={4096} />
              <SecretField platform={platform} field="appToken" label="App-level token (xapp-)" saved={saved("appToken")} maxLength={4096} />
            </>
          )}
          {platform === "whatsapp_cloud" && (
            <>
              <Field id="channel-phone-number-id" label="Phone number ID">
                <Input id="channel-phone-number-id" name="phoneNumberId" defaultValue={settings.phoneNumberId}
                  inputMode="numeric" maxLength={25} required />
              </Field>
              <SecretField platform={platform} field="accessToken" label="Access token" saved={saved("accessToken")} maxLength={4096} />
              <SecretField platform={platform} field="appSecret" label="App secret" saved={saved("appSecret")} maxLength={32} />
              <SecretField platform={platform} field="verifyToken" label="Webhook verify token (16 or more characters)" saved={saved("verifyToken")} maxLength={256} />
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
          {platform === "google_chat" && (
            <>
              <Field id="google-chat-subscription" label="Pub/Sub subscription name">
                <Input id="google-chat-subscription" name="subscriptionName" maxLength={320} spellCheck={false}
                  defaultValue={fields?.subscriptionName} placeholder="projects/my-project/subscriptions/chat-events"
                  required={!saved("subscriptionName")} />
              </Field>
              <Field id="google-chat-service-key" label="Service account JSON key">
                <Input id="google-chat-service-key" name="serviceAccountJson" type="file" accept=".json,application/json"
                  aria-invalid={Boolean(fileError)} aria-describedby="google-chat-key-help"
                  onChange={() => setFileError("")} required={!saved("serviceAccountJson")} />
              </Field>
              <p id="google-chat-key-help" role={fileError ? "alert" : undefined}>
                {fileError || (saved("serviceAccountJson") ? "Key saved. Choose a new file to replace it." : "Choose the JSON key downloaded from Google Cloud.")}
              </p>
            </>
          )}
          <Field id={`${platform}-allowed-users`} label={allowedLabel}>
            <Input id={`${platform}-allowed-users`} name="allowedUsers" defaultValue={connection.allowedUsers} maxLength={4096}
              placeholder={placeholder} required />
          </Field>
          <p>{platform === "whatsapp_cloud" || platform === "signal"
            ? "Include the country code in phone numbers and separate entries with commas."
            : "Separate entries with commas."} Existing gateway access rules still apply.</p>
          <div><Button type="submit">{connection.configured ? "Save credentials" : button}</Button></div>
        </fieldset> : <p>Update OMA Agent to connect {channelNames[platform]}.</p>}
        {connection?.disabled && <p role="status">This channel is disabled in the gateway configuration.</p>}
        {connection?.state === "fatal" && <p role="status">The gateway could not start this channel. Check the credentials and agent logs.</p>}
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
      const message = update ? "Credentials saved." : "Channel status refreshed.";
      setNotice(update && next.gatewayRunning ? `${message} The gateway checks for changes every 30 seconds.` : message);
      return true;
    } catch {
      setError("Could not reach the agent workspace. Try again.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  const hasBridge = settings?.connections.whatsapp.configured || settings?.connections.whatsapp.state;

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
              {connectableChannels.map((platform) => (
                <ConnectionRow key={platform} platform={platform} settings={settings} busy={busy} save={load} />
              ))}
            </div>
            {hasBridge && <p className="channel-help">WhatsApp linked device · {channelStatus(settings, "whatsapp")}</p>}
          </>
        )}
      </section>
    </div>
  );
}
