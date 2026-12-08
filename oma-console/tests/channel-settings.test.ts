/** Verifies connection settings across console and agent builds and checks the settings view. */

import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import { test } from "node:test";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ChannelSetupGuide } from "../components/channel-setup-guide";
import { channelSettings, channelUpdate, whatsappLinkRequest, whatsappLinkStatus } from "../lib/channel-settings";

const unconfigured = {
  configured: false,
  disabled: false,
  state: null,
  allowedUsers: "",
  savedFields: [],
};

const beforeSlack = {
  connections: {
    telegram: { ...unconfigured, configured: true, state: "connected", savedFields: ["botToken"] },
    whatsapp_cloud: unconfigured,
    whatsapp: unconfigured,
  },
  phoneNumberId: "",
  routes: [{ platform: "telegram", chatId: "123456789", profile: "default" }],
  chats: { telegram: [{ id: "123456789", name: "Ops" }], whatsapp_cloud: [], whatsapp: [] },
  profiles: ["default"],
  gatewayRunning: true,
  servedProfiles: ["default"],
};

test("an agent without Slack support still supplies existing connections and routes", () => {
  const settings = channelSettings.parse(beforeSlack);
  assert.deepEqual(settings.connections, beforeSlack.connections);
  assert.deepEqual(settings.routes, beforeSlack.routes);
  assert.deepEqual(settings.chats, { ...beforeSlack.chats, slack: [] });
  assert.equal(settings.connections.discord, undefined);
  assert.equal(settings.connections.signal, undefined);
  assert.equal(settings.connections.google_chat, undefined);
});

test("a Slack-enabled agent supplies its connection and known chats", () => {
  const slackChats = [{ id: "C012ABC3456", name: "operations" }];
  const settings = channelSettings.parse({
    ...beforeSlack,
    connections: { ...beforeSlack.connections, slack: unconfigured },
    chats: { ...beforeSlack.chats, slack: slackChats },
  });
  assert.deepEqual(settings.connections.slack, unconfigured);
  assert.deepEqual(settings.chats.slack, slackChats);
});

test("missing required connections and invalid Slack data still fail validation", () => {
  for (const connections of [
    { ...beforeSlack.connections, telegram: undefined },
    { ...beforeSlack.connections, slack: { ...unconfigured, state: "unknown" } },
  ]) {
    assert.equal(channelSettings.safeParse({ ...beforeSlack, connections }).success, false);
  }
});

function renderGuide(platform: ComponentProps<typeof ChannelSetupGuide>["platform"]): string {
  return renderToStaticMarkup(createElement(ChannelSetupGuide, { platform }));
}

function guideText(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

test("every personal channel uses the shared two-stage guide and explains its connection", () => {
  const connectionSteps = {
    telegram: ["BotFather", "/newbot", "Allowed Telegram user IDs", "Connect Telegram", "Start"],
    whatsapp: ["Link WhatsApp", "Linked devices", "scan", "Save connection", "Message yourself"],
    discord: ["Privileged Gateway Intents", "Guild Install", "applications.commands", "Copy User ID", "Connect Discord"],
    slack: ["Create and Install", "Allowed Slack member IDs", "Connect Slack"],
  } satisfies Record<ComponentProps<typeof ChannelSetupGuide>["platform"], string[]>;

  for (const [platform, steps] of Object.entries(connectionSteps)) {
    const html = renderGuide(platform as keyof typeof connectionSteps);
    assert.match(html, /class="[^"]*\bchannel-guide-panel\b/, platform);
    assert.match(html, /class="[^"]*\bchannel-guide-stages\b/, platform);
    const stageLabels = [...html.matchAll(/<section\b[^>]*\baria-labelledby="([^"]+)"[^>]*>/g)]
      .map((match) => match[1]);
    assert.equal(stageLabels.length, 2, platform);
    assert.notEqual(stageLabels[0], stageLabels[1], platform);
    for (const label of stageLabels) assert.ok(html.includes(`id="${label}"`), `Missing ${platform} guide heading`);

    const text = guideText(html).toLowerCase();
    assert.doesNotMatch(text, /hermes/, platform);
    for (const step of steps) assert.ok(text.includes(step.toLowerCase()), `Missing ${platform} setup step: ${step}`);
  }
});

test("Telegram setup gives users the commands and automatic alert steps in the UI", () => {
  const html = renderGuide("telegram");
  const text = guideText(html);
  assert.match(text, /\/approval\b/);
  assert.match(text, /\/blockers\b/);
  assert.match(text, /\bget alerts\b.*\bAllowed Telegram user IDs\b.*\bStart\b/i);
  assert.doesNotMatch(html, /Save credentials|config\.yaml|chat_id|user_id|oma_notifications/);
});

test("personal channel guides explain how to respond to automatic alerts", () => {
  const telegram = guideText(renderGuide("telegram"));
  assert.match(telegram, /\bComment\b.*\breply\b/i);
  assert.match(telegram, /\bUnblock\b.*\bresume\b/i);

  for (const platform of ["discord", "slack"] as const) {
    const text = guideText(renderGuide(platform));
    assert.match(text, /\bComment\b.*\bform\b/i);
    assert.match(text, /\bUnblock\b.*\bresume\b/i);
  }

  const whatsapp = guideText(renderGuide("whatsapp"));
  for (const action of [/\breply\b/i, /\bapprove\b/i, /\bdeny\b/i, /\bcomment\b/i, /\banswer\b/i, /\bunblock\b/i]) {
    assert.match(whatsapp, action, "The WhatsApp guide is missing an alert action");
  }
});

test("Slack setup shows the app wizard and the three OMA fields before optional help", () => {
  const html = renderGuide("slack");
  const [steps, help] = html.split(/<details\b[^>]*class="[^"]*\bchannel-guide-help\b[^"]*"[^>]*>/);
  assert.ok(help, "Missing optional alerts and troubleshooting");
  assert.doesNotMatch(steps, /Socket Mode|Messages Tab|Interactivity/);

  const text = guideText(steps);
  for (const step of [
    "Pick features", "Add Bot Scopes", "User scopes", "Bot events", "Workspace events",
    "chat:write", "im:history", "im:read", "im:write", "users:read", "message.im", "Review your app", "Create and Install",
    "Copy member ID", "App-Level Token", "xapp-", "Bot User OAuth Token", "xoxb-", "Allowed Slack member IDs",
    "Connect Slack", "Refresh status", "Hello", "!approval", "!blockers",
  ]) {
    assert.ok(text.includes(step), `Missing Slack guide step: ${step}`);
  }
  assert.match(guideText(help), /Missing a token\?.*connections:write/);
  assert.doesNotMatch(html, /manifest|\.oma\/agent-runtime|hermes slack/);
});

test("Channels shows Slack credentials, status, and controls with the other connections", (t) => {
  const require = createRequire(import.meta.url);
  const style = require.resolve("../components/channels-settings.css");
  const previous = require.cache[style];
  const stub = new Module(style);
  stub.exports = {};
  stub.loaded = true;
  require.cache[style] = stub;
  t.after(() => {
    if (previous) require.cache[style] = previous;
    else delete require.cache[style];
  });

  const { ChannelsSettings } = require("../components/channels-settings") as typeof import("../components/channels-settings");
  const settings = channelSettings.parse({
    ...beforeSlack,
    connections: {
      ...beforeSlack.connections,
      slack: { ...unconfigured, configured: true, state: "connected", savedFields: ["botToken", "appToken"] },
      discord: { ...unconfigured, configured: true, state: "connected", savedFields: ["botToken"] },
      signal: { ...unconfigured, configured: true, disabled: true, savedFields: ["httpUrl", "account"] },
      google_chat: unconfigured,
    },
  });
  const html = renderToStaticMarkup(createElement(ChannelsSettings, { initial: settings }));
  assert.match(html, /Connections/);
  assert.match(html, /Allowed Telegram user IDs/);
  assert.match(html, /Link WhatsApp/);
  assert.match(html, /Message yourself/);
  assert.match(html, /Find it in the member list/);
  assert.match(html, /Guild Install/);
  assert.match(html, /Disconnect Telegram/);
  assert.match(html, /Disconnect Discord/);
  assert.match(html, /Disconnect Slack/);
  assert.equal(settings.connections.signal?.configured, true);
  assert.doesNotMatch(html, /<strong>Signal<\/strong>|Connect Signal|Reconnect Signal|signal-cli/);
  assert.doesNotMatch(html, /Disconnect WhatsApp/);
  assert.match(html, /Setup guide/);
  assert.match(html, /class="[^"]*\bchannel-guide-panel\b/);
  assert.doesNotMatch(html, /Asked for a passkey\?|Hermes passkey setup/);
  assert.match(html, /<strong>Slack<\/strong>/);
  assert.match(html, /App-Level Token \(xapp-\)/);
  assert.match(html, /Bot User OAuth Token \(xoxb-\)/);
  assert.match(html, /Allowed Slack member IDs/);
  assert.doesNotMatch(html, /Chat routing|Chat ID|Add route|Google Chat|WhatsApp Business|Access token/);

  const newSlack = { ...settings, connections: { ...settings.connections, slack: unconfigured } };
  const newSlackHtml = renderToStaticMarkup(createElement(ChannelsSettings, { initial: newSlack }));
  assert.match(newSlackHtml, /<button[^>]+type="submit"[^>]*>Connect Slack<\/button>/);
  assert.doesNotMatch(newSlackHtml, /Disconnect Slack/);

  assert.ok(settings.connections.slack);
  const disconnectedSlack = {
    ...settings,
    connections: { ...settings.connections, slack: { ...settings.connections.slack, state: null, disabled: true } },
  };
  const disconnectedSlackHtml = renderToStaticMarkup(createElement(ChannelsSettings, { initial: disconnectedSlack }));
  assert.match(disconnectedSlackHtml, /Reconnect Slack/);

  const oldAgentHtml = renderToStaticMarkup(createElement(ChannelsSettings, { initial: channelSettings.parse(beforeSlack) }));
  assert.match(oldAgentHtml, /Update OMA Agent to connect Slack/);
  assert.doesNotMatch(oldAgentHtml, /<button[^>]+type="submit"[^>]*>Connect Slack<\/button>/);

  const failedDiscord = channelSettings.parse({
    ...settings,
    connections: { ...settings.connections, discord: { ...unconfigured, state: "fatal", issue: "discord_intents_required" } },
  });
  const errorHtml = renderToStaticMarkup(createElement(ChannelsSettings, { initial: failedDiscord }));
  assert.match(errorHtml, /Enable bot intents/);
  assert.match(errorHtml, /Discord blocked the connection/);
  assert.match(errorHtml, /Then disconnect and reconnect Discord here/);
});

test("connection toggle accepts an explicit boolean and a supported channel", () => {
  const update = { kind: "enabled", platform: "whatsapp", enabled: false };
  assert.equal(channelUpdate.safeParse(update).success, true);
  assert.equal(channelUpdate.safeParse({ ...update, enabled: true }).success, true);
  assert.equal(channelUpdate.safeParse({ ...update, enabled: "false" }).success, false);
  assert.equal(channelUpdate.safeParse({ ...update, platform: "whatsapp_cloud" }).success, false);
  assert.equal(channelUpdate.safeParse({ ...update, values: {} }).success, false);
});

test("WhatsApp setup accepts only personal pairing actions and square QR matrices", () => {
  const pairingId = "x".repeat(22);
  assert.equal(whatsappLinkRequest.safeParse({ action: "start", reset: false }).success, true);
  assert.equal(whatsappLinkRequest.safeParse({ action: "apply", pairingId }).success, true);
  assert.equal(whatsappLinkRequest.safeParse({ action: "start", reset: false, mode: "bot" }).success, false);
  assert.equal(whatsappLinkRequest.safeParse({ action: "status", pairingId: "../start" }).success, false);
  const status = { pairingId, state: "waiting", error: null };
  const qr = Array.from({ length: 29 }, () => "0".repeat(29));
  assert.equal(whatsappLinkStatus.safeParse({ ...status, qr }).success, true);
  assert.equal(whatsappLinkStatus.safeParse({ ...status, qr: [...qr, "1".repeat(29)] }).success, false);
});
