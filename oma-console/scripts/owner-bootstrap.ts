/** Local administrator entry point, invoked by Docker exec. This is not an HTTP handler. */
import { DatabaseSync } from "node:sqlite";
import { consoleDatabasePath } from "../lib/db";
import { ApiError, ErrorCode } from "../lib/server/common/api-error";
import { parseUserCreate } from "../lib/server/identity/user-input";
import { registerUser } from "../lib/server/identity/users";

const maxInputBytes = 4096;
type Reply = "ready" | "empty" | "registered" | "invalid-input" | "already-registered";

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

async function register(): Promise<Reply> {
  if (process.stdin.isTTY) return "invalid-input";
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > maxInputBytes) return "invalid-input";
    chunks.push(chunk);
  }
  try {
    const input: unknown = JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
    await registerUser(parseUserCreate(input));
    return "registered";
  } catch (error) {
    if (error instanceof SyntaxError || (error instanceof ApiError && (error.status === 400 || error.status === 422))) {
      return "invalid-input";
    }
    if (error instanceof ApiError && error.detail === ErrorCode.REGISTRATION_CLOSED) return "already-registered";
    throw error;
  }
}

async function main() {
  const [action, ...extra] = process.argv.slice(2);
  if (extra.length || (action !== "status" && action !== "register")) throw new Error("Invalid bootstrap invocation.");
  const result = action === "status" ? ownerStatus() : await register();
  process.stdout.write(`oma-owner-bootstrap-v1:${result}\n`);
}

// Do not log exception objects or input; even malformed JSON may include a password.
void main().catch(() => { process.exitCode = 1; });