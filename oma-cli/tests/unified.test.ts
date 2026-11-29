import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = new URL("../src/cli.ts", import.meta.url).pathname;
const run = (...args: string[]) => Bun.spawnSync([process.execPath, cli, ...args]);

test("app commands use the selected existing home and preserve the legacy JSON envelope", () => {
  const home = mkdtempSync(join(tmpdir(), "oma-apps-"));
  try {
    const opts = ["apps", "--home", home, "history"];
    const current = run(...opts, "--output", "json");
    const legacy = run(...opts, "--json");
    expect(current.exitCode).toBe(0);
    expect(legacy.exitCode).toBe(0);
    for (const result of [current, legacy]) {
      expect(JSON.parse(result.stdout.toString())).toMatchObject({
        ok: true, command: "history", data: { operations: [] },
      });
    }
    expect(run("apps", "--help").stdout.toString()).toContain("oma apps");
    const catalog = JSON.parse(readFileSync(new URL("../catalog/catalog.json", import.meta.url), "utf8"));
    const plan = run("apps", "--home", home, "init", "--plan", "--output", "json");
    expect(JSON.parse(plan.stdout.toString()).data.steps).toContain(`Use bundled catalog ${catalog.version}`);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('CLI binary status is independent of the stack', () => {
  expect(run('cli', '--help').stdout.toString()).toContain('oma cli upgrade');
  expect(JSON.parse(run('cli', 'status', '--output', 'json').stdout.toString())).toHaveProperty('version');
});
