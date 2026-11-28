import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { version } from "./package.json";
import { r2Url } from "./src/update";

if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("package.json must declare a stable CLI version (X.Y.Z).");
const r2Base = process.env.OMA_R2_PUBLIC_URL ?? "";
if (r2Base || process.env.GITHUB_REF_TYPE === "tag") r2Url("versions/index.json", r2Base);
const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== "--current")) throw new Error("Use build.ts [--current].");
const files = new Bun.Glob("**/*").scanSync({ cwd: join(import.meta.dir, "catalog"), onlyFiles: true });
const catalog = Object.fromEntries([...files].sort().map((file) =>
  [file, readFileSync(join(import.meta.dir, "catalog", file)).toString("base64")]));
const keys: unknown = JSON.parse(process.env.OMA_RELEASE_PUBLIC_KEYS || "[]");
if (!Array.isArray(keys) || !keys.every((key) => typeof key === "string")) throw new Error("OMA_RELEASE_PUBLIC_KEYS must be a JSON array of PEM keys.");
console.error(`==> Compiling oma-cli ${version}`);
mkdirSync("dist", { recursive: true });
const build = Bun.spawnSync([process.execPath, "build", "--compile", ...(args.length ? [] : ["--target=bun-linux-x64-baseline"]),
  "--no-compile-autoload-dotenv", "--no-compile-autoload-bunfig", "--define", `OMA_BUILD_R2_PUBLIC_URL=${JSON.stringify(r2Base)}`,
  "--define", "OMA_COMPILED=true", "--define", `OMA_BUNDLED_CATALOG=${JSON.stringify(catalog)}`, "--define", `OMA_RELEASE_KEYS=${JSON.stringify(keys)}`,
  "./src/cli.ts", "--outfile", "./dist/oma"], {
  cwd: import.meta.dir, stdout: "inherit", stderr: "inherit",
});
if (build.exitCode !== 0) process.exit(build.exitCode ?? 1);
console.error("==> Built dist/oma");
