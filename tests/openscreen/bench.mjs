#!/usr/bin/env node
// Timed OpenScreen pipeline on a headless Linux host:
//   headless capture (vendor/capture.mjs) -> `openscreen mcp` (createProject, setPointerTrack,
//   exportVideo at 720p and 1080p, getFrames) -> `openscreen export` from the CLI for comparison.
// Every stage is timed; every video is measured with ffprobe. Writes $OUT/metrics.json.
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const OUT = resolve(process.env.OUT ?? "/out");
const HERE = new URL(".", import.meta.url).pathname;
const EXE = process.env.OPENSCREEN_EXE ?? "openscreen";
const EXE_ARGS = ["--no-sandbox"];
const EXPORT_REPEATS = Number(process.env.EXPORT_REPEATS ?? 2);
const TOOL_TIMEOUT_MS = 60 * 60 * 1000;
mkdirSync(OUT, { recursive: true });

const metrics = { startedAt: new Date().toISOString(), host: {}, stages: [], videos: {}, errors: [] };
const save = () => writeFileSync(join(OUT, "metrics.json"), JSON.stringify(metrics, null, 2));
const sh = (cmd, args) => {
	const r = spawnSync(cmd, args, { encoding: "utf8" });
	return (r.stdout ?? "") + (r.stderr ?? "");
};

async function stage(name, fn, extra = {}) {
	const t0 = performance.now();
	const entry = { name, ...extra };
	try {
		entry.result = await fn();
		entry.ok = true;
	} catch (error) {
		entry.ok = false;
		entry.error = String(error?.stack ?? error);
		metrics.errors.push({ stage: name, error: entry.error });
	}
	entry.seconds = Number(((performance.now() - t0) / 1000).toFixed(2));
	metrics.stages.push(entry);
	console.log(`[${entry.ok ? "ok" : "FAIL"}] ${name}: ${entry.seconds}s`);
	save();
	return entry;
}

function probe(file) {
	const raw = sh("ffprobe", [
		"-v", "error", "-print_format", "json", "-show_format",
		"-show_entries", "stream=codec_name,width,height,r_frame_rate,nb_frames,duration", file,
	]);
	const j = JSON.parse(raw);
	const v = j.streams.find((s) => s.width) ?? {};
	const [n, d] = (v.r_frame_rate ?? "0/1").split("/").map(Number);
	return {
		file,
		durationSec: Number(Number(j.format.duration).toFixed(2)),
		width: v.width,
		height: v.height,
		fps: Number((n / d).toFixed(2)),
		frames: Number(v.nb_frames) || null,
		codec: v.codec_name,
		sizeMB: Number((statSync(file).size / 1e6).toFixed(2)),
		bitrateMbps: Number((Number(j.format.bit_rate) / 1e6).toFixed(2)),
	};
}

function run(cmd, args, opts = {}) {
	return new Promise((resolveRun, reject) => {
		const p = spawn(cmd, args, { ...opts, stdio: ["ignore", "pipe", "pipe"] });
		let out = "";
		let err = "";
		p.stdout.on("data", (d) => (out += d));
		p.stderr.on("data", (d) => (err += d));
		p.on("error", reject);
		p.on("close", (code) =>
			code === 0 ? resolveRun({ out, err }) : reject(new Error(`${cmd} exited ${code}\n${err.slice(-3000)}`)),
		);
	});
}

const textOf = (res) => res.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
const jsonOf = (res) => {
	const t = textOf(res);
	if (res.isError) throw new Error(t);
	const m = t.match(/\{[\s\S]*\}/);
	return m ? JSON.parse(m[0]) : { text: t };
};

// ---------- host ----------
const cpuinfo = (() => { try { return readFileSync("/proc/cpuinfo", "utf8"); } catch { return ""; } })();
metrics.host = {
	arch: os.arch(),
	kernel: os.release(),
	cpus: os.cpus().length,
	cpuModel: os.cpus()[0]?.model,
	memGB: Number((os.totalmem() / 1e9).toFixed(1)),
	emulated: /VirtualApple|Rosetta/i.test(cpuinfo) || /qemu/i.test(os.cpus()[0]?.model ?? ""),
	node: process.version,
	display: process.env.DISPLAY,
	vulkan: sh("vulkaninfo", ["--summary"]).split("\n").filter((l) => /deviceName|driverName|apiVersion/.test(l)).map((l) => l.trim()),
	ffmpeg: sh("ffmpeg", ["-version"]).split("\n")[0],
	openscreenDeb: sh("dpkg-query", ["-W", "-f=${Version}", "openscreen"]).trim() || undefined,
};
save();

// ---------- 1. app cold start ----------
await stage("openscreen_help_cold_start", async () => {
	const { out, err } = await run(EXE, [...EXE_ARGS, "help"]);
	const txt = out + err;
	return { listsMcp: /\bmcp\b/.test(txt), firstLines: txt.split("\n").slice(0, 4) };
});

await stage("openscreen_sources", async () => {
	const file = join(OUT, "sources.json");
	await run(EXE, [...EXE_ARGS, "sources", "-o", file]);
	return JSON.parse(readFileSync(file, "utf8"));
});

// ---------- 2. headless capture ----------
const take = join(OUT, "take.mp4");
const cap = await stage("headless_capture_and_encode", async () => {
	const { out } = await run("node", [join(HERE, "vendor/skills/openscreen-capture/scripts/capture.mjs"), join(HERE, "storyboard.mjs"), take], {
		cwd: HERE,
	});
	return JSON.parse(out.trim().split("\n").at(-1));
});
if (!cap.ok) { console.error("capture failed; stopping"); process.exit(1); }
metrics.videos.take = probe(take);
save();

// ---------- 3. MCP server ----------
const mcpLog = createWriteStream(join(OUT, "openscreen-mcp.stderr.log"));
const transport = new StdioClientTransport({
	command: EXE,
	args: [...EXE_ARGS, "mcp"],
	env: { ...process.env },
	stderr: "pipe",
});
transport.stderr?.pipe(mcpLog);
const client = new Client({ name: "oma-openscreen-bench", version: "0.1.0" });
const call = (name, args) =>
	client.callTool({ name, arguments: args }, undefined, { timeout: TOOL_TIMEOUT_MS, resetTimeoutOnProgress: true });

await stage("mcp_connect_and_list_tools", async () => {
	await client.connect(transport, { timeout: 120000 });
	const { tools } = await client.listTools();
	writeFileSync(join(OUT, "mcp-tools.json"), JSON.stringify(tools, null, 2));
	return { toolCount: tools.length, tools: tools.map((t) => t.name) };
});

const created = await stage("mcp_createProject", async () =>
	jsonOf(await call("createProject", { title: "Schedule a post", videoPath: take })),
);
const projectId = created.result?.projectId;

await stage("mcp_setPointerTrack", async () => {
	const pointer = JSON.parse(readFileSync(`${take}.pointer.json`, "utf8"));
	return jsonOf(await call("setPointerTrack", { projectId, ...pointer }));
});

const exportsRun = [];
for (const quality of ["medium", "good"]) {
	const repeats = quality === "medium" ? EXPORT_REPEATS : 1;
	for (let i = 1; i <= repeats; i++) {
		const path = join(OUT, `export-${quality}-${i}.mp4`);
		const e = await stage(`mcp_exportVideo_${quality}_run${i}`, async () =>
			textOf(await call("exportVideo", { projectId, path, quality, fps: 30 })),
		{ quality, fps: 30 });
		if (e.ok) {
			const v = probe(path);
			metrics.videos[`export-${quality}-${i}`] = v;
			e.realtimeFactor = Number((e.seconds / v.durationSec).toFixed(2));
			exportsRun.push(e);
			save();
		}
	}
}

await stage("mcp_getFrames_3", async () => {
	const dur = metrics.videos.take.durationSec;
	const res = await call("getFrames", { projectId, atSec: [1, dur / 2, dur - 1].map((s) => Number(s.toFixed(1))) });
	let n = 0;
	for (const c of res.content) {
		if (c.type === "image") writeFileSync(join(OUT, `frame-${++n}.jpg`), Buffer.from(c.data, "base64"));
	}
	if (res.isError) throw new Error(textOf(res));
	return { images: n };
});

await client.close().catch(() => {});

// ---------- 4. CLI export of a minimal project (no pointer track) ----------
const minimal = join(OUT, "minimal.openscreen");
writeFileSync(minimal, JSON.stringify({ version: 2, media: { screenVideoPath: take }, editor: {} }));
const cliPath = join(OUT, "cli-export-720p.mp4");
const cli = await stage("cli_export_minimal_720p", async () => {
	const { out } = await run(EXE, [...EXE_ARGS, "export", minimal, "-o", cliPath, "--quality", "medium", "--fps", "30", "--json"]);
	return out.trim().split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l)).filter((e) => e.event !== "progress");
});
if (cli.ok) {
	metrics.videos["cli-export-720p"] = probe(cliPath);
	cli.realtimeFactor = Number((cli.seconds / metrics.videos["cli-export-720p"].durationSec).toFixed(2));
}

metrics.finishedAt = new Date().toISOString();
metrics.totalSeconds = Number(metrics.stages.reduce((a, s) => a + s.seconds, 0).toFixed(2));
save();
console.log(`\nwrote ${join(OUT, "metrics.json")}`);
process.exit(metrics.errors.length ? 1 : 0);
