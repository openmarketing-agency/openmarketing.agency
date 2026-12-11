#!/usr/bin/env node
// OpenScreen sidecar bridge
// =========================
// Streamable HTTP MCP on :8931 in front of ONE long-lived `openscreen mcp` (stdio).
//
//   Hermes (agent container) --HTTP + Bearer--> this bridge --stdio--> openscreen mcp (Electron)
//                                                   |
//                                                   +-- capture tool: Playwright + Chromium here
//
// Why one upstream process: OpenScreen keeps projects and checkpoints in that process's memory,
// so every HTTP request (stateless, one MCP server object per request) shares the same client.
//
// In OMA this runs as the `openscreen` catalog app behind Traefik's loopback-only entrypoint
// (http://127.0.0.1:<private_port>/openscreen, prefix stripped). Workspace is its only client:
// it forwards agents' MCP calls and moves files with the /files routes below.
//
// What the bridge adds on top of OpenScreen's own tools:
//   - auth:      every /mcp request needs `Authorization: Bearer $OPENSCREEN_API_KEY`
//   - paths:     every file argument must resolve inside $MEDIA_ROOT, the app's media volume
//                (symlinks are resolved before the check)
//   - files:     GET/PUT /files/<path inside MEDIA_ROOT>, streamed, for Workspace to copy exports
//                to an agent's saves/ and inputs (voiceover, logos) into the volume
//   - capture:   the openscreen-capture headless recipe as a tool, so agents need no browser
//   - defaults:  OMA's output defaults (16:9 projects, 30 fps exports), each one reported back
//                to the agent and in the log, and each one overridable by the agent
//
// Logging: one JSON object per line on stderr, so `docker logs` can be read or parsed.
// Every line has `ts` and `event`. Events:
//   bridge_start, upstream_connected, upstream_exited, upstream_failed, upstream_stderr, listening,
//   http_rejected (401/404/405/413/400), tool_refused (path policy), default_applied,
//   file_get, file_put (path, bytes, ms, ok),
//   tool_call (one per call: tool, ms, ok, args summary, result summary).
// Argument summaries never include storyboard source or annotation text in full, and the
// bearer key is never logged.
//
// Env: OPENSCREEN_API_KEY (required, >= 32 chars), MEDIA_ROOT (/srv/oma-media), PORT (8931),
//      OPENSCREEN_EXE (openscreen), CAPTURE_SCRIPT, OMA_ASPECT_RATIO (16:9), OMA_EXPORT_FPS (30).
import { spawn } from "node:child_process";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { pipeline } from "node:stream/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

// ---------- logging ----------
const log = (event, fields = {}) =>
	process.stderr.write(`${JSON.stringify({ ts: new Date().toISOString(), event, ...fields })}\n`);

// ---------- configuration ----------
const KEY = process.env.OPENSCREEN_API_KEY ?? "";
if (KEY.length < 32) { log("bridge_fatal", { reason: "OPENSCREEN_API_KEY must be at least 32 characters" }); process.exit(2); }
const MEDIA_ROOT = realpathSync(process.env.MEDIA_ROOT ?? "/srv/oma-media");
const PORT = Number(process.env.PORT ?? 8931);
const EXE = process.env.OPENSCREEN_EXE ?? "openscreen";
const CAPTURE = process.env.CAPTURE_SCRIPT ?? "/opt/openscreen-capture/capture.mjs";
// OMA output defaults: 16:9 at 1080p is what social and README embeds expect, and 30 fps halves
// the file against OpenScreen's 60 fps default with no visible loss for an interface.
const DEFAULT_ASPECT = process.env.OMA_ASPECT_RATIO ?? "16:9";
const DEFAULT_FPS = Number(process.env.OMA_EXPORT_FPS ?? 30);
const TOOL_TIMEOUT_MS = 60 * 60 * 1000; // exports render on the CPU (lavapipe) and can take minutes
const MAX_FILE_BYTES = Number(process.env.MAX_FILE_BYTES ?? 2 * 1024 ** 3); // per /files PUT
const CONTENT_TYPES = { ".mp4": "video/mp4", ".gif": "image/gif", ".mov": "video/quicktime", ".webm": "video/webm",
	".m4a": "audio/mp4", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".png": "image/png", ".jpg": "image/jpeg",
	".jpeg": "image/jpeg", ".webp": "image/webp", ".svg": "image/svg+xml", ".json": "application/json" };
const CAPTURE_TIMEOUT_MS = 10 * 60 * 1000;
log("bridge_start", { port: PORT, mediaRoot: MEDIA_ROOT, defaults: { aspectRatio: DEFAULT_ASPECT, fps: DEFAULT_FPS } });

// ---------- upstream: one `openscreen mcp` for the life of the container ----------
let upstream = null; // { client, tools } once connected
let connecting = null;
async function connectUpstream() {
	const client = new Client({ name: "oma-openscreen-bridge", version: "0.1.0" });
	const transport = new StdioClientTransport({ command: EXE, args: ["--no-sandbox", "mcp"], env: { ...process.env }, stderr: "pipe" });
	// OpenScreen's own diagnostics (Chromium, D-Bus, Vulkan) are annotated line by line.
	createInterface({ input: transport.stderr }).on("line", (line) => line.trim() && log("upstream_stderr", { line }));
	transport.onclose = () => {
		log("upstream_exited", { note: "reconnecting now; open projects are lost" });
		upstream = null;
		// Reconnect at once, not on the next call: /health stays 503 until then, and a person waits on
		// it ("starting"). If OpenScreen cannot start again, the bridge ends and so does the container,
		// which Docker then starts again from a clean state.
		setTimeout(() => getUpstream().catch(fail), 2000).unref();
	};
	const t0 = Date.now();
	await client.connect(transport, { timeout: 120000 });
	const { tools } = await client.listTools();
	log("upstream_connected", { ms: Date.now() - t0, tools: tools.length });
	return { client, tools };
}
async function getUpstream() {
	if (upstream) return upstream;
	connecting ??= connectUpstream().then((u) => (upstream = u)).finally(() => (connecting = null));
	return connecting;
}

// ---------- path policy: tools only touch the shared media folder ----------
const PATH_ARGS = ["path", "videoPath", "audioPath", "imagePath", "outputPath", "mediaPath", "filePath"];
function insideMedia(p) {
	if (typeof p !== "string" || !isAbsolute(p)) return false;
	const abs = resolve(p);
	// Resolve the deepest existing parent so a symlink cannot point out of MEDIA_ROOT.
	let probe = abs;
	while (!existsSync(probe)) probe = dirname(probe);
	const real = join(realpathSync(probe), abs.slice(probe.length));
	return real === MEDIA_ROOT || real.startsWith(`${MEDIA_ROOT}/`);
}
function pathProblem(args) {
	for (const k of PATH_ARGS) if (k in (args ?? {}) && !insideMedia(args[k])) return { arg: k, message: `${k} must be an absolute path inside ${MEDIA_ROOT}` };
	return null;
}

// ---------- helpers for results and log summaries ----------
const text = (t, isError = false) => ({ content: [{ type: "text", text: t }], ...(isError ? { isError } : {}) });
const textOf = (res) => (res?.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
const jsonIn = (t) => { try { return JSON.parse(t.match(/\{[\s\S]*\}/)?.[0] ?? "null"); } catch { return null; } };
// What the log keeps of a call's arguments: identifiers and settings, never long text.
const ARG_KEYS = ["projectId", "id", "zoomId", "annotationId", "checkpointId", ...PATH_ARGS, "out", "quality", "fps", "aspectRatio", "atSec", "count", "startSec", "endSec", "title"];
function argSummary(name, args) {
	const s = Object.fromEntries(ARG_KEYS.filter((k) => k in args).map((k) => [k, args[k]]));
	if (typeof args.storyboard === "string") s.storyboardBytes = Buffer.byteLength(args.storyboard);
	if (Array.isArray(args.events)) s.events = args.events.length;
	if (Array.isArray(args.regions)) s.regions = args.regions.length;
	if (typeof args.text === "string") s.textChars = args.text.length;
	return s;
}
function resultSummary(name, res) {
	const out = { isError: !!res?.isError, images: (res?.content ?? []).filter((c) => c.type === "image").length };
	const j = jsonIn(textOf(res));
	for (const k of ["projectId", "path", "width", "height", "format", "durationSec", "autoZooms", "autoZoomsAdded", "seconds", "capturedFps", "size"])
		if (j && k in j) out[k] = j[k];
	if (name === "exportVideo" && j?.path && existsSync(j.path)) out.sizeMB = Number((statSync(j.path).size / 1e6).toFixed(2));
	if (out.isError) out.message = textOf(res).slice(0, 300);
	return out;
}

// ---------- capture: the openscreen-capture headless recipe, run here ----------
const CAPTURE_TOOL = {
	name: "capture",
	description: [
		"Record a web page headlessly in this OpenScreen container, as the openscreen-capture skill's headless recipe does: Chromium with no window, a screenshot loop at the storyboard's scale, encoded to an H.264 MP4 at 30 fps, plus the pointer log for setPointerTrack.",
		"Use it instead of running scripts/capture.mjs yourself: this host has no browser. `storyboard` is the storyboard module's source, written exactly as the skill describes (export url, optional viewport, scale, colorScheme, prepare(page), run(s)). The page must be reachable from this container.",
		`Returns the capture summary (seconds, capturedFps, size, clicksAtSec), the video path and the pointer file, whose recordingStartedAt and events go to setPointerTrack as they are. \`out\` must be an absolute .mp4 path inside ${MEDIA_ROOT}.`,
	].join("\n"),
	inputSchema: {
		type: "object",
		properties: {
			storyboard: { type: "string", description: "Source of the storyboard ES module." },
			out: { type: "string", description: `Absolute path of the take, ending in .mp4, inside ${MEDIA_ROOT}.` },
		},
		required: ["storyboard", "out"],
		additionalProperties: false,
	},
	annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
};

function runCapture({ storyboard, out }) {
	return new Promise((done) => {
		if (typeof storyboard !== "string" || !storyboard.includes("export")) return done(text("storyboard must be the source of an ES module that exports url and run.", true));
		if (typeof out !== "string" || !out.endsWith(".mp4") || !insideMedia(out)) return done(text(`out must be an absolute .mp4 path inside ${MEDIA_ROOT}.`, true));
		mkdirSync(dirname(out), { recursive: true });
		const dir = mkdtempSync(join(tmpdir(), "storyboard-"));
		const file = join(dir, "storyboard.mjs");
		writeFileSync(file, storyboard);
		const t0 = Date.now();
		const p = spawn("node", [CAPTURE, file, out], {
			cwd: dir,
			env: { ...process.env, PLAYWRIGHT_FROM: process.env.PLAYWRIGHT_FROM ?? "/bench/package.json" },
			stdio: ["ignore", "pipe", "pipe"],
		});
		let so = "", se = "";
		p.stdout.on("data", (d) => (so += d));
		p.stderr.on("data", (d) => (se += d));
		const kill = setTimeout(() => p.kill("SIGKILL"), CAPTURE_TIMEOUT_MS);
		p.on("close", (code) => {
			clearTimeout(kill);
			rmSync(dir, { recursive: true, force: true });
			const seconds = ((Date.now() - t0) / 1000).toFixed(1);
			if (code !== 0) return done(text(`Capture failed after ${seconds}s (exit ${code}):\n${se.slice(-4000)}`, true));
			done(text(`${so.trim().split("\n").at(-1)}\n(capture took ${seconds}s in the OpenScreen container)`));
		});
	});
}

// ---------- OMA defaults: applied by the bridge, reported to the agent ----------
// After createProject: set the frame to DEFAULT_ASPECT, so a 1080p export is 1920x1080 rather
// than OpenScreen's padded default (1752x1080). The agent can call setAspectRatio again.
async function applyProjectDefaults(client, res, reqId) {
	const created = jsonIn(textOf(res));
	if (res.isError || !created?.projectId) return res;
	const r = await client.callTool({ name: "setAspectRatio", arguments: { projectId: created.projectId, aspectRatio: DEFAULT_ASPECT } });
	const applied = !r.isError;
	log("default_applied", { reqId, tool: "createProject", setting: "aspectRatio", value: DEFAULT_ASPECT, ok: applied, ...(applied ? {} : { message: textOf(r).slice(0, 300) }) });
	if (!applied) return res;
	return { ...res, content: [...res.content, { type: "text", text: `OMA default applied: aspect ratio ${DEFAULT_ASPECT}. Call setAspectRatio to change it (for example 9:16 for Reels or Shorts).` }] };
}
// Before exportVideo: an MP4 export without fps gets DEFAULT_FPS (OpenScreen's own default is 60).
function exportDefaults(args, reqId) {
	if (typeof args.path === "string" && args.path.toLowerCase().endsWith(".gif")) return { args, note: null };
	if (args.fps !== undefined) return { args, note: null };
	log("default_applied", { reqId, tool: "exportVideo", setting: "fps", value: DEFAULT_FPS });
	return { args: { ...args, fps: DEFAULT_FPS }, note: `OMA default applied: ${DEFAULT_FPS} fps. Pass fps (24, 30 or 60) to choose another rate.` };
}

// ---------- one MCP server object per HTTP request, all sharing the upstream ----------
function mcpServer(reqId) {
	const server = new Server({ name: "openscreen", version: "0.1.0" }, { capabilities: { tools: {} } });
	server.setRequestHandler(ListToolsRequestSchema, async () => {
		const { tools } = await getUpstream();
		return { tools: [...tools, CAPTURE_TOOL] };
	});
	server.setRequestHandler(CallToolRequestSchema, async (req) => {
		const { name } = req.params;
		let args = req.params.arguments ?? {};
		const t0 = Date.now();
		let res;
		try {
			if (name === "capture") {
				res = await runCapture(args);
			} else {
				const problem = pathProblem(args);
				if (problem) {
					log("tool_refused", { reqId, tool: name, arg: problem.arg, value: args[problem.arg] });
					res = text(problem.message, true);
				} else {
					const { client } = await getUpstream();
					let note = null;
					if (name === "exportVideo") ({ args, note } = exportDefaults(args, reqId));
					res = await client.callTool({ name, arguments: args }, undefined, { timeout: TOOL_TIMEOUT_MS, resetTimeoutOnProgress: true });
					if (name === "createProject") res = await applyProjectDefaults(client, res, reqId);
					if (note && !res.isError) res = { ...res, content: [...res.content, { type: "text", text: note }] };
				}
			}
			return res;
		} catch (error) {
			res = text(`OpenScreen bridge error: ${error?.message ?? error}`, true);
			return res;
		} finally {
			log("tool_call", { reqId, tool: name, ms: Date.now() - t0, ok: !res?.isError, args: argSummary(name, args), result: resultSummary(name, res) });
		}
	});
	return server;
}

// ---------- HTTP ----------
function authorized(req) {
	const got = Buffer.from(req.headers.authorization ?? "");
	const want = Buffer.from(`Bearer ${KEY}`);
	return got.length === want.length && timingSafeEqual(got, want);
}
function reject(res, req, status, reason, headers = {}) {
	log("http_rejected", { status, reason, method: req.method, path: req.url, remote: req.socket.remoteAddress });
	res.writeHead(status, { "content-type": "application/json", ...headers });
	res.end(JSON.stringify({ error: reason }));
}

// /files/<relative path>: one regular file inside MEDIA_ROOT, streamed both ways.
async function serveFile(req, res) {
	const t0 = Date.now();
	let rel;
	try { rel = decodeURIComponent(new URL(req.url, "http://bridge").pathname.slice("/files/".length)); } catch { rel = ""; }
	const target = resolve(MEDIA_ROOT, rel);
	if (!rel || rel.includes("\0") || !insideMedia(target) || target === MEDIA_ROOT) return reject(res, req, 400, "path must be a file inside the media volume");
	if (req.method === "GET") {
		let info;
		try { info = lstatSync(target); } catch { return reject(res, req, 404, "no such file"); }
		if (!info.isFile()) return reject(res, req, 404, "no such file");
		res.writeHead(200, { "content-type": CONTENT_TYPES[target.slice(target.lastIndexOf(".")).toLowerCase()] ?? "application/octet-stream",
			"content-length": info.size, "cache-control": "no-store" });
		try {
			await pipeline(createReadStream(target), res);
			log("file_get", { path: target, bytes: info.size, ms: Date.now() - t0, ok: true });
		} catch (error) {
			log("file_get", { path: target, bytes: info.size, ms: Date.now() - t0, ok: false, message: String(error?.message ?? error) });
		}
		return;
	}
	if (req.method === "PUT") {
		const length = Number(req.headers["content-length"]);
		if (!Number.isInteger(length) || length < 0) return reject(res, req, 411, "content-length required");
		if (length > MAX_FILE_BYTES) return reject(res, req, 413, `file over ${MAX_FILE_BYTES} bytes`);
		mkdirSync(dirname(target), { recursive: true });
		if (!insideMedia(target)) return reject(res, req, 400, "path must be a file inside the media volume");
		const temp = `${target}.upload-${randomUUID().slice(0, 8)}`;
		let bytes = 0;
		try {
			await pipeline(req, async function* (source) {
				for await (const chunk of source) {
					bytes += chunk.length;
					if (bytes > length) throw new Error("body longer than content-length");
					yield chunk;
				}
			}, createWriteStream(temp, { flags: "wx", mode: 0o640 }));
			if (bytes !== length) throw new Error("body shorter than content-length");
			renameSync(temp, target);
		} catch (error) {
			try { unlinkSync(temp); } catch {}
			log("file_put", { path: target, bytes, ms: Date.now() - t0, ok: false, message: String(error?.message ?? error) });
			return reject(res, req, 400, "upload failed");
		}
		log("file_put", { path: target, bytes, ms: Date.now() - t0, ok: true });
		res.writeHead(200, { "content-type": "application/json" });
		return res.end(JSON.stringify({ path: target, bytes }));
	}
	return reject(res, req, 405, "GET or PUT only", { allow: "GET, PUT" });
}

const httpServer = http.createServer(async (req, res) => {
	// Health: 200 only once `openscreen mcp` is connected (the container's HEALTHCHECK uses it).
	if (req.url === "/health") {
		const ok = !!upstream;
		res.writeHead(ok ? 200 : 503, { "content-type": "application/json" });
		return res.end(JSON.stringify({ ok, tools: upstream ? upstream.tools.length + 1 : 0 }));
	}
	if (req.url?.startsWith("/files/")) {
		if (!authorized(req)) return reject(res, req, 401, "unauthorized");
		return serveFile(req, res);
	}
	if (!req.url?.startsWith("/mcp")) return reject(res, req, 404, "not found");
	if (!authorized(req)) return reject(res, req, 401, "unauthorized");
	if (req.method !== "POST") return reject(res, req, 405, "POST only", { allow: "POST" });
	let body = "";
	for await (const chunk of req) {
		body += chunk;
		if (body.length > 8 * 1024 * 1024) return reject(res, req, 413, "request body over 8 MB");
	}
	let parsed;
	try { parsed = JSON.parse(body); } catch { return reject(res, req, 400, "invalid JSON"); }
	const reqId = randomUUID().slice(0, 8); // ties a request's default_applied and tool_call lines together
	const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
	const server = mcpServer(reqId);
	res.on("close", () => { transport.close(); server.close(); });
	await server.connect(transport);
	await transport.handleRequest(req, res, parsed);
});
// Exports run for minutes on CPU rendering: no request timeout on this private port.
httpServer.requestTimeout = 0;
httpServer.headersTimeout = 60000;
httpServer.keepAliveTimeout = 65000;

function fail(error) {
	log("upstream_failed", { error: String(error?.message ?? error), note: "the container starts again" });
	process.exit(1);
}
await getUpstream().catch(fail);
httpServer.listen(PORT, "0.0.0.0", () => log("listening", { url: `http://0.0.0.0:${PORT}/mcp` }));
