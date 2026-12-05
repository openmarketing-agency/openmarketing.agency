/** Hashes and verifies account passwords using Argon2id and upgrades older hashes on login. */

import * as argon2 from "argon2";
import * as bcrypt from "bcryptjs";

import { withPasswordWork } from "./login-throttle";

const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 65536,
  timeCost: 3,
  parallelism: 4,
  hashLength: 32,
} satisfies argon2.HashOptions;
const CURRENT_HASH_PREFIX = "$argon2id$v=19$m=65536,t=3,p=4$";

export function validatePassword(password: string): string | null {
  if (password.length < PASSWORD_MIN_LENGTH) {
    return `Password must be at least ${PASSWORD_MIN_LENGTH} characters long`;
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    return `Password must be at most ${PASSWORD_MAX_LENGTH} characters long`;
  }
  return null;
}

/**
 * Argon2id with 64 MiB, 3 passes and 4 lanes (RFC 9106's memory-constrained profile).
 * The memory cost is what makes a stolen hash expensive to crack on GPUs, so it stays;
 * `withPasswordWork` bounds how many run at once instead.
 */
export function hashPassword(password: string, trusted = false): Promise<string> {
  return withPasswordWork(() => argon2.hash(password, ARGON2_OPTIONS), trusted);
}

/**
 * A malformed stored hash counts as a mismatch, but that is decided inside the queued
 * work: a 429 from the work queue must reach the caller rather than look like a wrong
 * password and charge the failed-sign-in budget.
 */
export async function verifyPassword(
  password: string,
  hash: string,
  trusted = false,
): Promise<{ verified: boolean; updatedHash: string | null }> {
  if (hash.startsWith("$2")) {
    const verified = await withPasswordWork(() => bcrypt.compare(password, hash).catch(() => false), trusted);
    return { verified, updatedHash: verified ? await hashPassword(password, trusted) : null };
  }

  const verified = await withPasswordWork(() => argon2.verify(hash, password).catch(() => false), trusted);
  const update = verified && !hash.startsWith(CURRENT_HASH_PREFIX);
  return { verified, updatedHash: update ? await hashPassword(password, trusted) : null };
}
