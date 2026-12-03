/** Verifies connection settings across console and agent builds and checks the settings view. */

import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import { test } from "node:test";
import { createElement } from "react";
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

test("Telegram setup gives users the commands and automatic alert steps in the UI", () => {
  const html = renderToStaticMarkup(createElement(ChannelSetupGuide, { platform: "telegram" }));
  assert.match(html, /<code>\/approval<\/code>/);
  assert.match(html, /<code>\/blockers<\/code>/);
  assert.match(html, /tap <strong>Start<\/strong> in the bot chat, OMA automatically sends approval and blocker alerts there/);
  assert.doesNotMatch(html, /Save credentials|config\.yaml|chat_id|user_id|oma_notifications/);
});

test("personal channel guides explain how to respond to automatic alerts", () => {
  const telegram = renderToStaticMarkup(createElement(ChannelSetupGuide, { platform: "telegram" }));
  assert.match(telegram, /<strong>Comment<\/strong> and reply to the bot’s prompt/);
  assert.match(telegram, /<strong>Unblock<\/strong> to resume the task/);

  for (const platform of ["discord", "slack"] as const) {
    const html = renderToStaticMarkup(createElement(ChannelSetupGuide, { platform }));
    assert.match(html, /<strong>Comment<\/strong> to open a form/);
    assert.match(html, /<strong>Unblock<\/strong> to resume the task/);
  }

  for (const platform of ["signal", "whatsapp"] as const) {
    const html = renderToStaticMarkup(createElement(ChannelSetupGuide, { platform }));
    assert.match(html, /Reply to the alert with <em>approve<\/em>, your comment, or your answer/);
    assert.match(html, /<em>deny<\/em> to stop it/);
    assert.match(html, /<code>unblock<\/code>/);
    assert.match(html, /use the command shown in the alert/);
  }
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
  assert.match(html, /Reconnect Signal/);
  assert.doesNotMatch(html, /Disconnect WhatsApp/);
  assert.match(html, /Setup guide/);
  assert.match(html, /Get alerts in this chat/);
  assert.doesNotMatch(html, /Asked for a passkey\?|Hermes passkey setup/);
  assert.match(html, /<h3>Slack<\/h3>/);
  assert.match(html, /App-Level Token \(xapp-\)/);
  assert.match(html, /Bot User OAuth Token \(xoxb-\)/);
  assert.match(html, /Allowed Slack member IDs/);
  assert.doesNotMatch(html, /Chat routing|Chat ID|Add route|Google Chat|WhatsApp Business|Access token/);

  const newSlack = { ...settings, connections: { ...settings.connections, slack: unconfigured } };
  const newSlackHtml = renderToStaticMarkup(createElement(ChannelsSettings, { initial: newSlack }));
  assert.match(newSlackHtml, /<button[^>]+type="submit"[^>]*>Connect Slack<\/button>/);
  assert.doesNotMatch(newSlackHtml, /Disconnect Slack/);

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
