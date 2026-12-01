#!/usr/bin/env node
// Runs the user's OpenScreen prompt through an OMA/Hermes agent (OpenRouter) and times it.
// Writes $OUT/agent/{events.ndjson, agent-metrics.json, stderr.log} and whatever video the agent exports.
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const OUT = join(process.env.OUT ?? "/out", "agent");
mkdirSync(OUT, { recursive: true });
if (!process.env.OPENROUTER_API_KEY) { console.error("OPENROUTER_API_KEY is not set"); process.exit(2); }

const PROMPT = process.env.AGENT_PROMPT_FILE ? readFileSync(process.env.AGENT_PROMPT_FILE, "utf8") : [
	"Install the OpenScreen demo skill with `npx skills add getopenscreen/openscreen --skill openscreen-demo -y`, then follow it to make a demo video of this feature.",
	"",
	"The feature: in the web app at http://127.0.0.1:8765/index.html, a user schedules an approved draft post",
	"(click Schedule on the first draft, type a time in 'Publish at', click Confirm schedule; the status turns",
	`green and a toast appears). Save the final MP4 in ${OUT}. This host is a headless Ubuntu server:`,
	"there is no desktop, OpenScreen's MCP tools are already connected, Node, ffmpeg and Playwright",
	"(in /bench/node_modules, with its Chromium) are installed. You may install skills with npx.",
	"Do not post anything anywhere. When done, reply with the absolute path of the MP4.",
].join("\n");
writeFileSync(join(OUT, "prompt.txt"), PROMPT);

const model = process.env.AGENT_MODEL ?? "anthropic/claude-sonnet-5.5";
const args = [
	"chat", "-q", PROMPT, "-Q", "--format", "stream-json", "--yolo",
	"-m", model, "--provider", "openrouter",
	"-t", process.env.AGENT_TOOLSETS ?? "file,terminal,skills,memory,mcp-openscreen",
	"--max-turns", process.env.AGENT_MAX_TURNS ?? "120",
];
const t0 = Date.now();
const events = createWriteStream(join(OUT, "events.ndjson"));
const stderr = createWriteStream(join(OUT, "stderr.log"));
const tools = [];
let result = null;
let buf = "";

const child = spawn("hermes", args, {
	cwd: "/work",
	env: { ...process.env, PLAYWRIGHT_FROM: "/bench/package.json" },
	stdio: ["ignore", "pipe", "pipe"],
});
child.stderr.pipe(stderr);
child.stdout.on("data", (d) => {
	buf += d;
	let i;
	while ((i = buf.indexOf("\n")) >= 0) {
		const line = buf.slice(0, i);
		buf = buf.slice(i + 1);
		if (!line.trim()) continue;
		let e;
		try { e = JSON.parse(line); } catch { continue; }
		e.tSec = Number(((Date.now() - t0) / 1000).toFixed(2));
		if (e.type !== "text") events.write(`${JSON.stringify(e)}\n`);
		if (e.type === "tool_use") console.log(`[${e.tSec}s] -> ${e.name} ${JSON.stringify(e.input ?? {}).slice(0, 160)}`);
		if (e.type === "tool_result") {
			tools.push({ name: e.name, ms: e.duration_ms, error: e.is_error, atSec: e.tSec });
			console.log(`[${e.tSec}s] <- ${e.name} ${e.duration_ms}ms${e.is_error ? " ERROR" : ""}`);
		}
		if (e.type === "result") result = e;
	}
});
const code = await new Promise((r) => child.on("close", r));
const wallSec = (Date.now() - t0) / 1000;

const byTool = {};
for (const t of tools) {
	const b = (byTool[t.name] ??= { calls: 0, totalSec: 0, maxSec: 0, errors: 0 });
	b.calls += 1;
	b.totalSec += t.ms / 1000;
	b.maxSec = Math.max(b.maxSec, t.ms / 1000);
	b.errors += t.error ? 1 : 0;
}
for (const b of Object.values(byTool)) { b.totalSec = Number(b.totalSec.toFixed(2)); b.maxSec = Number(b.maxSec.toFixed(2)); }
const toolSec = tools.reduce((a, t) => a + t.ms / 1000, 0);

// Anywhere under OUT: agents often keep a folder per video.
const videos = readdirSync(OUT, { recursive: true }).filter((f) => /\.(mp4|gif)$/i.test(f)).map((f) => {
	const file = join(OUT, f);
	const p = JSON.parse(spawnSync("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file], { encoding: "utf8" }).stdout || "{}");
	const v = p.streams?.find((s) => s.width) ?? {};
	return { file: f, durationSec: Number(Number(p.format?.duration).toFixed(2)), width: v.width, height: v.height, fps: v.r_frame_rate, sizeMB: Number((statSync(file).size / 1e6).toFixed(2)) };
});

const tk = result?.tokens ?? {};
// OpenRouter list price for the model at test time (per token); cache reads are billed lower, so this is an upper bound.
const PRICE = { "anthropic/claude-sonnet-5.5": [2e-6, 1e-5] }[model];
const metrics = {
	model,
	exitCode: code,
	wallSeconds: Number(wallSec.toFixed(1)),
	toolSeconds: Number(toolSec.toFixed(1)),
	modelAndOverheadSeconds: Number((wallSec - toolSec).toFixed(1)),
	toolCalls: tools.length,
	toolErrors: tools.filter((t) => t.error).length,
	byTool,
	tokens: tk,
	estCostUSD: PRICE ? Number(((tk.input ?? 0) * PRICE[0] + (tk.output ?? 0) * PRICE[1]).toFixed(3)) : null,
	videos,
	finalText: result?.text,
	error: result?.error,
	timeline: tools,
};
writeFileSync(join(OUT, "agent-metrics.json"), JSON.stringify(metrics, null, 2));
console.log(JSON.stringify({ ...metrics, timeline: undefined, finalText: undefined }, null, 2));
process.exit(code ?? 1);
