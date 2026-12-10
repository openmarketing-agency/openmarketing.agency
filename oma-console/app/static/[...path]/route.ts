/**
 * Serves files agents publish for anyone with the link (`hermes_cli.oma_workspace.public_files`), such as images a
 * social network or an email client fetches by URL. They need no session. The Agent writes them under a random ID
 * into the directory mounted here read-only; nothing in this route can change them.
 *
 * Agent-made HTML or SVG must not run with the Console's origin, so every response carries a CSP sandbox.
 */
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { extname, join, sep } from "node:path";
import { Readable } from "node:stream";

const id = /^[a-f0-9]{32}$/;
const unsafePart = /^\.|[\\/:\x00-\x1f\x7f]/;

const mediaTypes: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
  ".avif": "image/avif", ".svg": "image/svg+xml", ".ico": "image/x-icon",
  ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".mp3": "audio/mpeg", ".wav": "audio/wav",
  ".ogg": "audio/ogg", ".m4a": "audio/mp4",
  ".pdf": "application/pdf", ".json": "application/json", ".csv": "text/csv; charset=utf-8",
  ".txt": "text/plain; charset=utf-8", ".md": "text/markdown; charset=utf-8",
  ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".xml": "application/xml",
  ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf", ".zip": "application/zip",
};

const headers = {
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "sandbox",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "cross-origin",
  "Access-Control-Allow-Origin": "*",
};

const notFound = () => new Response("Not found.", { status: 404, headers: { ...headers, "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

/** The requested byte range, `null` for the whole file, or `false` when it can't be served. */
function byteRange(header: string | null, size: number): { start: number; end: number } | null | false {
  const match = header?.match(/^bytes=(\d*)-(\d*)$/);
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start <= end && start < size ? { start, end } : false;
}

async function serve(request: Request, path: string[], withBody: boolean): Promise<Response> {
  const root = process.env.OMA_STATIC_DIR;
  if (!root || path.length < 2 || path.length > 17 || !id.test(path[0]) || path.some((part) => !part || unsafePart.test(part))) {
    return notFound();
  }
  let base: string;
  try { base = await realpath(root); } catch { return notFound(); }
  const file = join(base, ...path);
  let handle;
  try {
    // A symlink anywhere on the path could point outside the published files.
    if (await realpath(file) !== file || !file.startsWith(base + sep)) return notFound();
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch { return notFound(); }
  try {
    const info = await handle.stat();
    if (!info.isFile()) { await handle.close(); return notFound(); }
    const range = byteRange(request.headers.get("range"), info.size);
    const fileHeaders = {
      ...headers, "Content-Type": mediaTypes[extname(file).toLowerCase()] ?? "application/octet-stream",
      // Each publish has its own ID and never changes.
      "Cache-Control": "public, max-age=31536000, immutable", "Accept-Ranges": "bytes",
      "Last-Modified": info.mtime.toUTCString(),
    };
    if (range === false) {
      await handle.close();
      return new Response(null, { status: 416, headers: { ...fileHeaders, "Content-Range": `bytes */${info.size}` } });
    }
    const { start, end } = range ?? { start: 0, end: info.size - 1 };
    const length = info.size ? end - start + 1 : 0;
    const responseHeaders = new Headers({ ...fileHeaders, "Content-Length": String(length) });
    if (range) responseHeaders.set("Content-Range", `bytes ${start}-${end}/${info.size}`);
    if (!withBody || !length) {
      await handle.close();
      return new Response(null, { status: range ? 206 : 200, headers: responseHeaders });
    }
    const body = Readable.toWeb(handle.createReadStream({ start, end, autoClose: true })) as ReadableStream<Uint8Array>;
    return new Response(body, { status: range ? 206 : 200, headers: responseHeaders });
  } catch {
    await handle.close().catch(() => {});
    return notFound();
  }
}

type Context = { params: Promise<{ path: string[] }> };

export async function GET(request: Request, { params }: Context) {
  return serve(request, (await params).path, true);
}

export async function HEAD(request: Request, { params }: Context) {
  return serve(request, (await params).path, false);
}
