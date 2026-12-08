/** Request and response shapes for model-provider account sign-in. */

import { z } from "zod";

const provider = z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,63}$/);
const sessionId = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/);

export const providerAuthRequest = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("start"), provider }),
  z.strictObject({ action: z.literal("poll"), provider, sessionId }),
  z.strictObject({ action: z.literal("cancel"), sessionId }),
  z.strictObject({ action: z.literal("disconnect"), provider }),
]);

export const providerAuthStarted = z.object({
  sessionId,
  userCode: z.string().max(64),
  verificationUrl: z.string().max(2048).regex(/^https:\/\/\S+$/),
  expiresIn: z.number().int().positive(),
  pollInterval: z.number().int().min(1).max(60),
});

export const providerAuthStatus = z.object({
  status: z.enum(["pending", "approved", "denied", "expired", "cancelled", "error", "signed_out"]),
  message: z.string().max(300),
});

export type ProviderAuthStarted = z.infer<typeof providerAuthStarted>;
export type ProviderAuthStatus = z.infer<typeof providerAuthStatus>;
