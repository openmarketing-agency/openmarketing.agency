/** Verifies connection settings across console and agent builds and checks the settings view. */

import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { channelSettings } from "../lib/channel-settings";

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

test("Channels shows connections and setup help when the agent has saved routes", (t) => {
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
      slack: unconfigured,
      discord: unconfigured,
      signal: unconfigured,
      google_chat: unconfigured,
    },
  });
  const html = renderToStaticMarkup(createElement(ChannelsSettings, { initial: settings }));
  assert.match(html, /Connections/);
  assert.match(html, /Allowed Telegram user IDs/);
  assert.match(html, /Connect Slack/);
  assert.match(html, /Connect WhatsApp/);
  assert.match(html, /Connect Discord/);
  assert.match(html, /Connect Signal/);
  assert.match(html, /Connect Google Chat/);
  assert.match(html, /Service account JSON key/);
  assert.match(html, /Setup guide/);
  assert.doesNotMatch(html, /Chat routing|Chat ID|Add route/);
});
