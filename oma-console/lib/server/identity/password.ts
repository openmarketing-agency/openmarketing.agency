/**
 * Hashes and verifies account passwords with bcrypt (cost 12).
 *
 * Accounts created before the switch have Argon2id hashes. They still verify, and a
 * successful sign-in rewrites them as bcrypt. bcrypt only reads the first 72 bytes of
 * a password, so new passwords are limited to 72 bytes instead of being truncated.
 * Each check is CPU-heavy by design; `withPasswordWork` bounds how many run at once,
 * and `trusted` (loopback) work is queued ahead of public work and never refused.
 */

import * as argon2 from "argon2";
import * as bcrypt from "bcryptjs";

import { PASSWORD_MAX_BYTES, passwordPolicyError } from "../../password-policy";

import { withPasswordWork } from "./login-throttle";

/** Upper bound accepted at sign-in, for older Argon2id passwords of up to 128 characters. */
export const PASSWORD_MAX_LENGTH = 128;
export const BCRYPT_ROUNDS = 12;

const bytes = (value: string) => Buffer.byteLength(value, "utf8");
const isBcrypt = (hash: string) => /^\$2[aby]\$\d{2}\$/.test(hash);

/** The policy for a new password, or null when it may be saved. */
export function validatePassword(password: string): string | null {
  return passwordPolicyError(password);
}

export function hashPassword(password: string, trusted = false): Promise<string> {
  if (bytes(password) > PASSWORD_MAX_BYTES) throw new RangeError("bcrypt passwords are limited to 72 bytes");
  return withPasswordWork(() => bcrypt.hash(password, BCRYPT_ROUNDS), trusted);
}

let timingHash: Promise<string> | undefined;

/**
 * Spend about the cost of checking a current (cost 12) bcrypt hash, so an unknown email
 * isn't easy to tell apart by timing. Accounts still on a legacy hash take a different
 * time until their next sign-in upgrades them.
 */
export async function equalizeVerificationTime(password: string, trusted = false): Promise<void> {
  timingHash ??= bcrypt.hash("oma-timing-equalizer", BCRYPT_ROUNDS);
  const hash = await timingHash;
  await withPasswordWork(() => bcrypt.compare(password.slice(0, PASSWORD_MAX_BYTES), hash).catch(() => false), trusted);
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
  let verified: boolean;
  if (isBcrypt(hash)) {
    // A longer password could only match by truncation; no bcrypt password here is that long.
    if (bytes(password) > PASSWORD_MAX_BYTES) return { verified: false, updatedHash: null };
    verified = await withPasswordWork(() => bcrypt.compare(password, hash).catch(() => false), trusted);
  } else {
    verified = await withPasswordWork(() => argon2.verify(hash, password).catch(() => false), trusted);
  }

  // Move older hashes to the current algorithm and cost when the password allows it.
  const stale = !isBcrypt(hash) || bcrypt.getRounds(hash) < BCRYPT_ROUNDS;
  const upgrade = verified && stale && bytes(password) <= PASSWORD_MAX_BYTES;
  return { verified, updatedHash: upgrade ? await hashPassword(password, trusted) : null };
}
