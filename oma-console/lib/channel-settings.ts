/** Defines the public channel settings view and the console's allowed updates. */

import { z } from "zod";

const routeChannel = z.enum(["telegram", "slack", "whatsapp_cloud", "whatsapp"]);
const profile = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
const route = z.object({ platform: routeChannel, chatId: z.string().min(1).max(64), profile });
const connection = z.object({
  configured: z.boolean(),
  disabled: z.boolean(),
  state: z.enum(["connecting", "connected", "retrying", "fatal"]).nullable(),
  issue: z.enum(["discord_intents_required", "discord_auth_error"]).optional(),
  allowedUsers: z.string(),
  savedFields: z.array(z.string()),
  publicFields: z.object({
    httpUrl: z.string().optional(),
    account: z.string().optional(),
    subscriptionName: z.string().optional(),
  }).optional(),
});
const knownChats = z.array(z.object({ id: z.string().min(1).max(64), name: z.string().max(100) }));

export const channelSettings = z.object({
  // Native agent and console can run different builds during a development update.
  connections: z.object({
    telegram: connection,
    slack: connection.optional(),
    whatsapp_cloud: connection,
    whatsapp: connection,
    discord: connection.optional(),
    signal: connection.optional(),
    google_chat: connection.optional(),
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
    kind: z.literal("enabled"),
    platform: z.enum(["telegram", "discord", "signal", "whatsapp", "slack"]),
    enabled: z.boolean(),
  }),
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
    kind: z.literal("connection"),
    platform: z.literal("discord"),
    values: z.strictObject({ allowedUsers, botToken: z.string().trim().max(512).optional() }),
  }),
  z.strictObject({
    kind: z.literal("connection"),
    platform: z.literal("signal"),
    values: z.strictObject({
      allowedUsers,
      httpUrl: z.string().trim().max(32).optional(),
      account: z.string().trim().max(16).optional(),
    }),
  }),
  z.strictObject({
    kind: z.literal("connection"),
    platform: z.literal("google_chat"),
    values: z.strictObject({
      allowedUsers,
      subscriptionName: z.string().trim().max(320).optional(),
      serviceAccountJson: z.string().max(8192).optional(),
    }),
  }),
  z.strictObject({
    kind: z.literal("route"),
    platform: routeChannel,
    chatId: z.string().trim().min(1).max(64),
    expectedProfile: profile.nullable(),
    profile: profile.nullable(),
  }),
]);

export type ChannelSettings = z.infer<typeof channelSettings>;
export type Channel = keyof ChannelSettings["connections"];
export type ChannelUpdate = z.infer<typeof channelUpdate>;
export type PersonalChannel = "telegram" | "discord" | "signal" | "whatsapp";

const pairingId = z.string().regex(/^[A-Za-z0-9_-]{22}$/);
export const whatsappLinkRequest = z.union([
  z.strictObject({ action: z.literal("start"), reset: z.boolean() }),
  z.strictObject({ action: z.enum(["status", "apply", "cancel"]), pairingId }),
]);
export const whatsappLinkStatus = z.object({
  pairingId,
  state: z.enum(["starting", "waiting", "connected", "error", "expired", "cancelled"]),
  qr: z.array(z.string().regex(/^[01]{29,185}$/)).min(29).max(185)
    .refine((rows) => rows.every((row) => row.length === rows.length)).nullable(),
  error: z.string().nullable(),
});
export const whatsappLinkReceipt = z.object({ ok: z.literal(true) });
export type WhatsAppLinkRequest = z.infer<typeof whatsappLinkRequest>;
export type WhatsAppLinkStatus = z.infer<typeof whatsappLinkStatus>;
