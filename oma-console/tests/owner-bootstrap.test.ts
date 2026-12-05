/** Exercise the private process against the same isolated SQLite file as the Console. */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { text } from "node:stream/consumers";
import { test, type TestContext } from "node:test";

import { getDb } from "../lib/db";
import { controlPlane } from "../lib/server/control-plane";

const cwd = join(import.meta.dirname, "..");
const argv = ["--import", "tsx", "scripts/owner-bootstrap.ts"];
const password = "Test-only\nowner\"Passw0rd";
const login = { email: " Owner@Example.Test ", password };

function dataDirectory(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "oma-owner-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function run(directory: string, action: string, input?: string) {
  return spawnSync(process.execPath, [...argv, action], {
    cwd, input, encoding: "utf8", timeout: 10_000, env: consoleEnv(directory),
  });
}

function consoleEnv(directory: string) {
  return { ...process.env, OMA_DATA_DIR: directory, OMA_APP_URL: "https://console.example.test",
    OMA_CONSOLE_DB_ROLLBACK: "1", OMA_REGISTRATION_ENABLED: "false" };
}

async function registerConcurrently(directory: string, email: string) {
  const child = spawn(process.execPath, [...argv, "register"], { cwd, env: consoleEnv(directory), timeout: 10_000 });
  const result = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
    child.stdin.once("error", reject);
  });
  child.stdin.end(JSON.stringify({ email, password }));
  const stdout = text(child.stdout);
  child.stderr.resume();
  assert.equal(await result, 0);
  return stdout;
}

function reply(result: ReturnType<typeof run>, status: string) {
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, `oma-owner-bootstrap-v1:${status}\n`);
}

function request(path: string, body: unknown) {
  return controlPlane(new Request(`https://console.example.test/api/v1/auth/${path}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }), ["auth", ...path.split("/")]);
}

// This file runs in its own test worker; the API and child get the same SQLite location.
test("private bootstrap creates the Console login while HTTPS web signup stays closed", async t => {
  const directory = dataDirectory(t);
  process.env.OMA_DATA_DIR = directory;
  process.env.OMA_APP_URL = "https://console.example.test";
  process.env.OMA_REGISTRATION_ENABLED = "false";
  process.env.OMA_CONSOLE_DB_ROLLBACK = "1";
  const db = getDb();
  t.after(() => db.close());
  reply(run(directory, "status"), "empty");
  assert.equal((await request("register", login)).status, 404);
  reply(run(directory, "register", JSON.stringify(login)), "registered");
  reply(run(directory, "status"), "ready");
  reply(run(directory, "register", JSON.stringify({ email: "other@example.test", password })), "already-registered");
  const response = await request("jwt/login", { username: "owner@example.test", password });
  assert.equal(response.status, 200);
  const session = await response.json();
  assert.deepEqual(Object.keys(session).sort(), ["access_token", "expires_in", "token_type"]);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM users").get()?.count, 1);

  // A host-side password reset ends sessions issued before it, and the new password works.
  const me = (token: string) => controlPlane(new Request("https://console.example.test/api/v1/users/me", {
    headers: { authorization: `Bearer ${token}` },
  }), ["users", "me"]);
  assert.equal((await me(session.access_token)).status, 200);
  reply(run(directory, "reset-password", JSON.stringify({ password: "Replacement-Passw0rd" })), "password-reset");
  assert.equal((await me(session.access_token)).status, 401);
  assert.equal((await request("jwt/login", { username: "owner@example.test", password })).status, 400);
  assert.equal((await request("jwt/login", { username: "owner@example.test", password: "Replacement-Passw0rd" })).status, 200);
});

test("invalid and oversized input never creates an owner or gets echoed", t => {
  const directory = dataDirectory(t);
  const path = join(directory, "oma.sqlite");
  for (const input of [JSON.stringify({ email: "invalid-email", password }), JSON.stringify({ ...login, password: "short" }),
    `"${password}`, JSON.stringify({ ...login, password: password.repeat(300) })]) {
    const result = run(directory, "register", input);
    reply(result, "invalid-input");
    assert.equal(result.stderr.includes(password), false);
    if (existsSync(path)) {
      const db = new DatabaseSync(path, { readOnly: true });
      try { assert.equal(db.prepare("SELECT COUNT(*) AS count FROM users").get()?.count, 0); }
      finally { db.close(); }
    }
  }
});

test("missing or inconsistent database fails the probe instead of reporting vacant", t => {
  const directory = dataDirectory(t);
  const missing = run(directory, "status");
  assert.equal(missing.status, 1);
  assert.equal(missing.stdout, "");
  assert.equal(existsSync(join(directory, "oma.sqlite")), false);

  // Simulate corrupted or manually edited schema that lost the slot constraint.
  const db = new DatabaseSync(join(directory, "oma.sqlite"));
  db.exec("CREATE TABLE users (slot INTEGER); INSERT INTO users VALUES (1), (1)");
  db.close();
  const inconsistent = run(directory, "status");
  assert.equal(inconsistent.status, 1);
  assert.equal(inconsistent.stdout, "");
});

test("concurrent private subprocesses can only create one owner", async t => {
  const directory = dataDirectory(t);
  const results = await Promise.all(["one@example.test", "two@example.test"].map(email => registerConcurrently(directory, email)));
  assert.deepEqual(results.sort(), ["oma-owner-bootstrap-v1:already-registered\n", "oma-owner-bootstrap-v1:registered\n"]);
  reply(run(directory, "status"), "ready");
});

test("private password reset replaces the owner's password and ends existing sessions", async t => {
  const directory = dataDirectory(t);
  const reset = (input: string) => run(directory, "reset-password", input);
  reply(reset(JSON.stringify({ password: "Replacement-Passw0rd" })), "no-owner");
  reply(run(directory, "register", JSON.stringify(login)), "registered");
  const owner = () => {
    const db = new DatabaseSync(join(directory, "oma.sqlite"), { readOnly: true });
    try { return db.prepare("SELECT hashed_password, session_version FROM users WHERE slot = 1").get() as { hashed_password: string; session_version: number }; }
    finally { db.close(); }
  };
  const before = owner();
  for (const input of [JSON.stringify({ password: "short" }), JSON.stringify({ password: "Replacement-Passw0rd", email: "x@example.test" }),
    JSON.stringify({}), `"${password}`]) {
    const result = reset(input);
    reply(result, "invalid-input");
    assert.equal(result.stderr.includes(password), false);
  }
  assert.deepEqual(owner(), before);
  reply(reset(JSON.stringify({ password: "Replacement-Passw0rd" })), "password-reset");
  const after = owner();
  assert.equal(after.session_version, before.session_version + 1);
  const bcrypt = await import("bcryptjs");
  assert.match(after.hashed_password, /^\$2[aby]\$12\$/);
  assert.equal(await bcrypt.compare("Replacement-Passw0rd", after.hashed_password), true);
  assert.equal(await bcrypt.compare(password, after.hashed_password), false);
});
