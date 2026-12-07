import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { version } from "./package.json";
import { r2ReleaseBase } from "./src/release";

if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("package.json must declare a stable CLI version (X.Y.Z).");
const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== "--current")) throw new Error("Use build.ts [--current].");
const files = new Bun.Glob("**/*").scanSync({ cwd: join(import.meta.dir, "catalog"), onlyFiles: true });
const catalog = Object.fromEntries([...files].sort().map((file) =>
  [file, readFileSync(join(import.meta.dir, "catalog", file)).toString("base64")]));
const keys: unknown = JSON.parse(process.env.OMA_RELEASE_PUBLIC_KEYS || "[]");
if (!Array.isArray(keys) || !keys.every((key) => typeof key === "string")) throw new Error("OMA_RELEASE_PUBLIC_KEYS must be a JSON array of PEM keys.");
const r2Base = process.env.OMA_R2_PUBLIC_URL || process.env.GITHUB_REF_TYPE === "tag" ? r2ReleaseBase() : "";
console.error(`==> Compiling oma-cli ${version}`);
mkdirSync("dist", { recursive: true });
// Keep the historical Linux default; a Mac build must emit a Mach-O CLI.
const explicitTarget = !args.length && process.platform === "linux" ? "bun-linux-x64-baseline" : undefined;
// Build in-process: the bundled catalog is larger than one command-line argument may be (128 KiB on Linux).
const build = await Bun.build({
  entrypoints: ["./src/cli.ts"],
  root: import.meta.dir,
  compile: { ...(explicitTarget && { target: explicitTarget }), outfile: "./dist/oma", autoloadDotenv: false, autoloadBunfig: false },
  define: {
    OMA_COMPILED: "true",
    OMA_BUNDLED_CATALOG: JSON.stringify(catalog),
    OMA_RELEASE_KEYS: JSON.stringify(keys),
    OMA_BUILD_R2_PUBLIC_URL: JSON.stringify(r2Base),
  },
  throw: false,
});
if (!build.success) {
  for (const log of build.logs) console.error(log);
  process.exit(1);
}
console.error("==> Built dist/oma");
