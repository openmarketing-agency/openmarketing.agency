/** Defines the public channel settings view and the console's allowed updates. */

import { z } from "zod";

export const channel = z.enum(["telegram", "slack", "whatsapp_cloud", "whatsapp"]);
const profile = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
const route = z.object({ platform: channel, chatId: z.string().min(1).max(64), profile });
const connection = z.object({
  configured: z.boolean(),
  disabled: z.boolean(),
  state: z.enum(["connecting", "connected", "retrying", "fatal"]).nullable(),
  allowedUsers: z.string(),
  savedFields: z.array(z.string()),
});
const knownChats = z.array(z.object({ id: z.string().min(1).max(64), name: z.string().max(100) }));

export const channelSettings = z.object({
  // Native agent and console can run different builds during a development update.
  connections: z.object({
    telegram: connection,
    slack: connection.optional(),
    whatsapp_cloud: connection,
    whatsapp: connection,
  }),
  phoneNumberId: z.string(),
  routes: z.array(route),
  chats: z.object({
    telegram: knownChats,
    slack: knownChats.default([]),
    whatsapp_cloud: knownChats,
    whatsapp: knownChats,
  }),
  profiles: z.array(profile),
  gatewayRunning: z.boolean(),
  servedProfiles: z.array(z.string()).nullable(),
});

const allowedUsers = z.string().trim().min(1).max(4096);
export const channelUpdate = z.union([
  z.strictObject({
    kind: z.literal("connection"),
    platform: z.literal("telegram"),
    values: z.strictObject({ allowedUsers, botToken: z.string().trim().max(160).optional() }),
  }),
  z.strictObject({
    kind: z.literal("connection"),
    platform: z.literal("slack"),
    values: z.strictObject({
      allowedUsers,
      botToken: z.string().trim().max(4096).optional(),
      appToken: z.string().trim().max(4096).optional(),
    }),
  }),
  z.strictObject({
    kind: z.literal("connection"),
    platform: z.literal("whatsapp_cloud"),
    values: z.strictObject({
      allowedUsers,
      phoneNumberId: z.string().trim().max(25).optional(),
      accessToken: z.string().trim().max(4096).optional(),
      appSecret: z.string().trim().max(32).optional(),
      verifyToken: z.string().trim().max(256).optional(),
    }),
  }),
  z.strictObject({
    kind: z.literal("route"),
    platform: channel,
    chatId: z.string().trim().min(1).max(64),
    expectedProfile: profile.nullable(),
    profile: profile.nullable(),
  }),
]);

export type ChannelSettings = z.infer<typeof channelSettings>;
export type Channel = z.infer<typeof channel>;
export type ChannelUpdate = z.infer<typeof channelUpdate>;
export type ConnectableChannel = Extract<ChannelUpdate, { kind: "connection" }>["platform"];
