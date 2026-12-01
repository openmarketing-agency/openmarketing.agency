#!/usr/bin/env node
// Timed pipeline across the container boundary: a client with no OpenScreen and no browser
// drives the sidecar over HTTP MCP. Writes $MEDIA_ROOT/bench/metrics.json.
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const URL_ = process.env.OPENSCREEN_URL ?? "http://openscreen:8931/mcp";
const KEY = process.env.OPENSCREEN_API_KEY;
const MEDIA = process.env.MEDIA_ROOT ?? "/srv/oma-media";
const OUT = join(MEDIA, "bench");
const DEMO_URL = process.env.DEMO_URL ?? "http://demo-app:8765/index.html";
mkdirSync(OUT, { recursive: true });

const metrics = { startedAt: new Date().toISOString(), endpoint: URL_, stages: [], videos: {}, errors: [] };
const save = () => writeFileSync(join(OUT, "metrics.json"), JSON.stringify(metrics, null, 2));
async function stage(name, fn) {
	const t0 = performance.now();
	const e = { name };
	try { e.result = await fn(); e.ok = true; } catch (err) { e.ok = false; e.error = String(err?.stack ?? err); metrics.errors.push({ stage: name, error: e.error }); }
	e.seconds = Number(((performance.now() - t0) / 1000).toFixed(2));
	metrics.stages.push(e); save();
	console.log(`[${e.ok ? "ok" : "FAIL"}] ${name}: ${e.seconds}s${e.ok ? "" : `\n${e.error.slice(0, 600)}`}`);
	return e;
}
const textOf = (r) => r.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
const jsonOf = (r) => { const t = textOf(r); if (r.isError) throw new Error(t); const m = t.match(/\{[\s\S]*\}/); return m ? JSON.parse(m[0]) : { text: t }; };
function probe(file) {
	const j = JSON.parse(spawnSync("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file], { encoding: "utf8" }).stdout);
	const v = j.streams.find((s) => s.width);
	return { durationSec: Number(Number(j.format.duration).toFixed(2)), width: v.width, height: v.height, fps: v.r_frame_rate, frames: Number(v.nb_frames), sizeMB: Number((statSync(file).size / 1e6).toFixed(2)) };
}

const client = new Client({ name: "oma-openscreen-bench-http", version: "0.1.0" });
const call = (name, args) => client.callTool({ name, arguments: args }, undefined, { timeout: 3600000, resetTimeoutOnProgress: true });

await stage("unauthorized_request_rejected", async () => {
	const r = await fetch(URL_, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
	if (r.status !== 401) throw new Error(`expected 401, got ${r.status}`);
	return { status: r.status };
});
await stage("http_connect_and_list_tools", async () => {
	await client.connect(new StreamableHTTPClientTransport(new URL(URL_), { requestInit: { headers: { Authorization: `Bearer ${KEY}` } } }));
	const { tools } = await client.listTools();
	return { toolCount: tools.length, hasCapture: tools.some((t) => t.name === "capture") };
});
await stage("path_outside_media_rejected", async () => {
	const r = await call("createProject", { videoPath: "/etc/passwd" });
	if (!r.isError) throw new Error("expected a refusal");
	return { refused: textOf(r) };
});

const storyboard = readFileSync(new URL("../storyboard.mjs", import.meta.url), "utf8").replace(
	/export const url = .*;/, `export const url = ${JSON.stringify(DEMO_URL)};`);
const take = join(OUT, "take.mp4");
const cap = await stage("capture_in_sidecar", async () => jsonOf(await call("capture", { storyboard, out: take })));
if (!cap.ok) process.exit(1);
metrics.videos.take = probe(take);

const created = await stage("createProject", async () => jsonOf(await call("createProject", { title: "Schedule a post", videoPath: take })));
const projectId = created.result?.projectId;
await stage("setPointerTrack", async () => jsonOf(await call("setPointerTrack", { projectId, ...JSON.parse(readFileSync(`${take}.pointer.json`, "utf8")) })));
for (const [quality, runs] of [["medium", 2], ["good", 1]]) {
	for (let i = 1; i <= runs; i++) {
		const path = join(OUT, `export-${quality}-${i}.mp4`);
		const e = await stage(`exportVideo_${quality}_run${i}`, async () => jsonOf(await call("exportVideo", { projectId, path, quality })));
		if (e.ok) {
			const v = probe(path);
			metrics.videos[`export-${quality}-${i}`] = v;
			// OMA defaults from the bridge: 16:9 frame and 30 fps when the caller passes neither.
			const want = { medium: [1280, 720], good: [1920, 1080] }[quality];
			if (v.width !== want[0] || v.height !== want[1] || v.fps !== "30/1") {
				e.ok = false;
				e.error = `expected ${want.join("x")} at 30/1, got ${v.width}x${v.height} at ${v.fps}`;
				metrics.errors.push({ stage: e.name, error: e.error });
				console.log(`[FAIL] ${e.name}: ${e.error}`);
			}
			e.realtimeFactor = Number((e.seconds / metrics.videos.take.durationSec).toFixed(2));
			save();
		}
	}
}
await stage("getFrames_3", async () => {
	const r = await call("getFrames", { projectId, atSec: [1, 6, 11] });
	if (r.isError) throw new Error(textOf(r));
	const imgs = r.content.filter((c) => c.type === "image");
	imgs.forEach((c, i) => writeFileSync(join(OUT, `frame-${i + 1}.jpg`), Buffer.from(c.data, "base64")));
	return { images: imgs.length, responseKB: Math.round(JSON.stringify(r).length / 1024) };
});
// /files routes (catalog image only): what Workspace uses to move files in and out of the volume.
const FILES = URL_.replace(/\/mcp$/, "/files");
const auth = { Authorization: `Bearer ${KEY}` };
await stage("files_put_get_roundtrip", async () => {
	const probe = await fetch(`${FILES}/bench/upload-check.txt`, { method: "GET", headers: auth });
	if (probe.status === 404 && (await probe.text()).includes("not found")) return { skipped: "this image has no /files routes" };
	const body = Buffer.from(`oma ${Date.now()}\n`.repeat(1000));
	const put = await fetch(`${FILES}/bench/upload-check.txt`, { method: "PUT", headers: { ...auth, "content-length": String(body.length) }, body });
	if (!put.ok) throw new Error(`PUT ${put.status} ${await put.text()}`);
	const got = Buffer.from(await (await fetch(`${FILES}/bench/upload-check.txt`, { headers: auth })).arrayBuffer());
	if (!got.equals(body)) throw new Error("GET returned different bytes");
	const outside = await fetch(`${FILES}/..%2F..%2Fetc%2Fpasswd`, { headers: auth });
	const noKey = await fetch(`${FILES}/bench/upload-check.txt`);
	if (outside.status !== 400 || noKey.status !== 401) throw new Error(`guards: outside ${outside.status}, no key ${noKey.status}`);
	return { bytes: body.length, outside: outside.status, noKey: noKey.status };
});
await stage("files_get_export", async () => {
	const t0 = performance.now();
	const r = await fetch(`${FILES}/bench/export-good-1.mp4`, { headers: auth });
	if (r.status === 404) return { skipped: "no export or no /files routes" };
	const bytes = (await r.arrayBuffer()).byteLength;
	if (!r.ok || bytes !== statSync(join(OUT, "export-good-1.mp4")).size) throw new Error(`status ${r.status}, ${bytes} bytes`);
	return { bytes, contentType: r.headers.get("content-type"), mbPerSec: Number((bytes / 1e6 / ((performance.now() - t0) / 1000)).toFixed(1)) };
});
await client.close();
metrics.totalSeconds = Number(metrics.stages.reduce((a, s) => a + s.seconds, 0).toFixed(2));
save();
process.exit(metrics.errors.length ? 1 : 0);
