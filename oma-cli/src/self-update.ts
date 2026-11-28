import { chmodSync, copyFileSync, linkSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { run } from "./docker";
import { extract, withVerifiedArchive, type Latest } from "./update";

export const cliPath = "/usr/local/bin/oma";
declare const OMA_COMPILED: boolean;

function pathInfo(path: string) {
  return lstatSync(path, { throwIfNoEntry: false });
}

function requireSafePath(path: string, file = false) {
  const st = pathInfo(path);
  if (!st || st.uid !== 0 || (st.mode & 0o022) !== 0 || (file ? !st.isFile() : !st.isDirectory())) {
    throw new Error(`${path} must be a root-owned ${file ? "regular file" : "directory"}, not a symlink, and not writable by group or others.`);
  }
  return st;
}

export async function installCli(): Promise<boolean> {
  if (process.platform !== "linux" || !["x64", "arm64"].includes(process.arch) || process.getuid?.() !== 0) {
    throw new Error("Run the extracted CLI as root on x86-64 or ARM64 Linux: sudo ./oma cli install");
  }
  if (typeof OMA_COMPILED === "undefined" || !OMA_COMPILED) throw new Error("Use a compiled OMA CLI binary to install.");
  for (const path of ["/usr", "/usr/local", "/usr/local/bin"]) {
    if (path !== "/usr" && !pathInfo(path)) {
      try { mkdirSync(path, { mode: 0o755 }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    }
    requireSafePath(path);
  }
  // Refer to the running executable, not a name that could have been replaced after launch.
  const source = "/proc/self/exe";
  if (pathInfo(cliPath)) {
    const existing = requireSafePath(cliPath, true);
    const destination = Bun.file(cliPath);
    if ((existing.mode & 0o111) === 0o111 &&
        Buffer.from(await destination.arrayBuffer()).equals(Buffer.from(await Bun.file(source).arrayBuffer()))) return false;
    throw new Error(`${cliPath} already exists; use sudo oma cli upgrade to update a managed installation.`);
  }
  const stage = mkdtempSync(join(dirname(cliPath), ".oma-install-"));
  try {
    const binary = join(stage, "oma");
    copyFileSync(source, binary);
    chmodSync(binary, 0o755);
    // A competing install must not overwrite an executable that appeared while staging.
    linkSync(binary, cliPath);
  } finally { rmSync(stage, { recursive: true, force: true }); }
  return true;
}

export function requireManagedCli(): string {
  if (process.platform !== "linux" || process.arch !== "x64" || process.getuid?.() !== 0) {
    throw new Error("CLI upgrades require root on x86-64 Linux. Run sudo oma cli upgrade.");
  }
  if (realpathSync(process.execPath) !== cliPath) throw new Error(`Install the CLI at ${cliPath} before using self-upgrade.`);
  for (const path of ["/usr", "/usr/local", "/usr/local/bin", cliPath]) requireSafePath(path, path === cliPath);
  return cliPath;
}

export async function replaceCli(release: Latest, destination: string): Promise<void> {
  await withVerifiedArchive(release, "cli", (archive) => {
    // Stage on the destination filesystem so rename is atomic and leaves the old CLI intact on failure.
    const stage = mkdtempSync(join(dirname(destination), ".oma-upgrade-"));
    try {
      const executable = join(stage, "oma");
      extract(archive, `${release.asset.slice(0, -7)}/oma`, executable);
      chmodSync(executable, 0o755);
      if (run(executable, ["--version"], true).trim() !== release.version) {
        throw new Error("Downloaded CLI version does not match the published release tag.");
      }
      console.error(`==> Replacing ${destination}`);
      renameSync(executable, destination);
    } finally { rmSync(stage, { recursive: true, force: true }); }
  });
}
