/** The new-password policy and the bcrypt hashing that replaced Argon2id. */
import assert from "node:assert/strict";
import { test } from "node:test";

import * as argon2 from "argon2";
import * as bcrypt from "bcryptjs";

import { passwordPolicyError, passwordRequirements } from "../lib/password-policy";
import { hashPassword, validatePassword, verifyPassword } from "../lib/server/identity/password";

test("new passwords need 10 characters with upper, lower, number and symbol, up to 72 bytes", () => {
  assert.equal(passwordPolicyError("Correct-H0rse"), null);
  assert.equal(passwordPolicyError("Ünïcode-Pässwört-9"), null);
  assert.equal(passwordPolicyError("Sh0rt!aA"), "Password needs at least 10 characters");
  assert.equal(passwordPolicyError("alllowercase"), "Password needs an uppercase letter, a number, a symbol");
  assert.equal(passwordPolicyError("NoDigitsHere!"), "Password needs a number");
  assert.equal(passwordPolicyError("NoSymbols123"), "Password needs a symbol");
  assert.equal(passwordPolicyError("UPPER-ONLY-12"), "Password needs a lowercase letter");
  assert.match(passwordPolicyError(`Aa1!${"x".repeat(69)}`) ?? "", /at most 72 bytes/);
  assert.match(passwordPolicyError(`Aa1!${"é".repeat(35)}`) ?? "", /at most 72 bytes/);
  assert.equal(validatePassword("Correct-H0rse"), null);
  assert.deepEqual(passwordRequirements.map((rule) => rule.met("")), [false, false, false, false, false, true]);
  const bytesRule = passwordRequirements.find((rule) => rule.id === "bytes")!;
  // 36 characters but 72 bytes passes; one more two-byte letter fails, even though it is far below 72 characters.
  assert.equal(bytesRule.met("é".repeat(36)), true);
  assert.equal(bytesRule.met("é".repeat(37)), false);
});

test("passwords hash with bcrypt cost 12 and verify without an upgrade", async () => {
  const hash = await hashPassword("Correct-H0rse");
  assert.match(hash, /^\$2[aby]\$12\$/);
  assert.deepEqual(await verifyPassword("Correct-H0rse", hash), { verified: true, updatedHash: null });
  assert.deepEqual(await verifyPassword("Wrong-H0rse!", hash), { verified: false, updatedHash: null });
  assert.throws(() => hashPassword(`Aa1!${"x".repeat(69)}`), RangeError);
});

test("older Argon2id and low-cost bcrypt hashes verify and upgrade on sign-in", async () => {
  const legacy = await argon2.hash("old password", { type: argon2.argon2id });
  const upgraded = await verifyPassword("old password", legacy);
  assert.equal(upgraded.verified, true);
  assert.match(upgraded.updatedHash ?? "", /^\$2[aby]\$12\$/);
  assert.equal(await bcrypt.compare("old password", upgraded.updatedHash!), true);
  assert.deepEqual(await verifyPassword("not it", legacy), { verified: false, updatedHash: null });

  const cheap = await bcrypt.hash("Correct-H0rse", 4);
  assert.match((await verifyPassword("Correct-H0rse", cheap)).updatedHash ?? "", /^\$2[aby]\$12\$/);

  // bcrypt would truncate this, so it keeps its Argon2id hash instead of upgrading.
  const long = "a".repeat(100);
  assert.deepEqual(await verifyPassword(long, await argon2.hash(long)), { verified: true, updatedHash: null });
  // A bcrypt hash never matches a password that only agrees in its first 72 bytes.
  const truncated = await bcrypt.hash("b".repeat(72), 4);
  assert.deepEqual(await verifyPassword("b".repeat(80), truncated), { verified: false, updatedHash: null });
});
