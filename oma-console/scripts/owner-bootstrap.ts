/** Local administrator entry point, invoked by Docker exec. This is not an HTTP handler. */
import { DatabaseSync } from "node:sqlite";
import { consoleDatabasePath } from "../lib/db";
import { ApiError, ErrorCode } from "../lib/server/common/api-error";
import { isPlainObject } from "../lib/server/common/validation";
import { parseUserCreate } from "../lib/server/identity/user-input";
import { registerUser, resetOwnerPassword } from "../lib/server/identity/users";

const maxInputBytes = 4096;
type Reply = "ready" | "empty" | "registered" | "invalid-input" | "already-registered" | "password-reset" | "no-owner";

function ownerStatus(): Reply {
  // A missing or broken database isn't proof that registration is still vacant.
  const db = new DatabaseSync(consoleDatabasePath(), { readOnly: true, timeout: 5000 });
  try {
    const row = db.prepare("SELECT COUNT(*) AS total, COUNT(CASE WHEN slot = 1 THEN 1 END) AS owners FROM users").get();
    if (row?.total === 0) return "empty";
    if (row?.total === 1 && row.owners === 1) return "ready";
    throw new Error("Invalid installation owner slot.");
  } finally {
    db.close();
  }
}

/** Read one bounded JSON document from a pipe; undefined means the input is unusable. */
async function readInput(): Promise<unknown> {
  if (process.stdin.isTTY) return undefined;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > maxInputBytes) return undefined;
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
  } catch {
    return undefined;
  }
}

const invalidInput = (error: unknown) =>
  error instanceof ApiError && (error.status === 400 || error.status === 422);

async function register(): Promise<Reply> {
  const input = await readInput();
  if (input === undefined) return "invalid-input";
  try {
    await registerUser(parseUserCreate(input));
    return "registered";
  } catch (error) {
    if (invalidInput(error)) return "invalid-input";
    if (error instanceof ApiError && error.detail === ErrorCode.REGISTRATION_CLOSED) return "already-registered";
    throw error;
  }
}

async function resetPassword(): Promise<Reply> {
  const input = await readInput();
  if (!isPlainObject(input) || typeof input.password !== "string" || Object.keys(input).length !== 1) return "invalid-input";
  try {
    return (await resetOwnerPassword(input.password)) ? "password-reset" : "no-owner";
  } catch (error) {
    if (invalidInput(error)) return "invalid-input";
    throw error;
  }
}

async function main() {
  const [action, ...extra] = process.argv.slice(2);
  if (extra.length || (action !== "status" && action !== "register" && action !== "reset-password")) {
    throw new Error("Invalid bootstrap invocation.");
  }
  const result = action === "status" ? ownerStatus() : action === "register" ? await register() : await resetPassword();
  process.stdout.write(`oma-owner-bootstrap-v1:${result}\n`);
}

// Do not log exception objects or input; even malformed JSON may include a password.
void main().catch(() => { process.exitCode = 1; });
