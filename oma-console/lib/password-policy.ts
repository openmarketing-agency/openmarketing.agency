/**
 * Rules for new Console passwords, shared by the server, Server Actions, and the
 * registration form so the three can't disagree. Sign-in doesn't apply them: a
 * password set under an older policy keeps working.
 */

export const PASSWORD_MIN_LENGTH = 10;
/** bcrypt only reads the first 72 bytes, so longer passwords are rejected, not truncated. */
export const PASSWORD_MAX_BYTES = 72;

export type PasswordRequirement = { id: string; label: string; phrase: string; met: (password: string) => boolean };

const byteLength = (value: string) => new TextEncoder().encode(value).length;

export const passwordRequirements: readonly PasswordRequirement[] = [
  { id: "length", label: `At least ${PASSWORD_MIN_LENGTH} characters`, phrase: `at least ${PASSWORD_MIN_LENGTH} characters`,
    met: (value) => [...value].length >= PASSWORD_MIN_LENGTH },
  { id: "upper", label: "An uppercase letter", phrase: "an uppercase letter", met: (value) => /\p{Lu}/u.test(value) },
  { id: "lower", label: "A lowercase letter", phrase: "a lowercase letter", met: (value) => /\p{Ll}/u.test(value) },
  { id: "number", label: "A number", phrase: "a number", met: (value) => /\p{Nd}/u.test(value) },
  { id: "symbol", label: "A symbol, such as ! ? # or a space", phrase: "a symbol", met: (value) => /[^\p{L}\p{N}]/u.test(value) },
  { id: "bytes", label: `No more than ${PASSWORD_MAX_BYTES} bytes (accented letters and emoji count as 2 to 4)`,
    phrase: `no more than ${PASSWORD_MAX_BYTES} bytes`, met: (value) => byteLength(value) <= PASSWORD_MAX_BYTES },
];

/** The first reason a new password is rejected, or null when it meets the policy. */
export function passwordPolicyError(password: string): string | null {
  if (byteLength(password) > PASSWORD_MAX_BYTES) {
    return `Password must be at most ${PASSWORD_MAX_BYTES} bytes (about ${PASSWORD_MAX_BYTES} letters, fewer with emoji or accents)`;
  }
  const missing = passwordRequirements.filter((requirement) => !requirement.met(password));
  if (!missing.length) return null;
  return `Password needs ${missing.map((requirement) => requirement.phrase).join(", ")}`;
}

export const passwordPolicySummary =
  `Use at least ${PASSWORD_MIN_LENGTH} characters with an uppercase letter, a lowercase letter, a number and a symbol.`;
