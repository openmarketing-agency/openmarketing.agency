/** Web Request/Response helpers shared by API adapters. Request bodies are bounded before decoding. */

import { KEEPALIVE_CONTENT_TYPE } from "../keepalive";
import { ApiError, apiError } from "./common/api-error";

const PRIVATE_HEADERS = { "Cache-Control": "private, no-store" };
const BODY_LIMIT = 100 * 1024;

export function json(value: unknown, status = 200): Response {
  return Response.json(value, { status, headers: PRIVATE_HEADERS });
}

/**
 * Answer a request that may outlast a proxy's idle limit (Cloudflare closes a response silent for about 100 s):
 * stream a `{"type":"ping"}` line every 15 s, then one `{"type":"result","status","body"}` line carrying the
 * JSON response `work` produced; `unwrapKeepAlive` in `lib/keepalive.ts` reads it back. `work` maps its own
 * failures to a response; anything it throws becomes a 503 with `failure`.
 */
export function keepAliveJson(work: () => Promise<Response>, failure: string): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const write = (line: object) => {
        if (!open) return;
        try { controller.enqueue(encoder.encode(JSON.stringify(line) + "\n")); } catch { open = false; }
      };
      const timer = setInterval(() => write({ type: "ping" }), 15_000);
      let result: { status: number; body: unknown };
      try {
        const response = await work();
        result = { status: response.status, body: await response.json() };
      } catch {
        result = { status: 503, body: { error: failure } };
      }
      clearInterval(timer);
      write({ type: "result", ...result });
      if (open) controller.close();
    },
  });
  return new Response(body, { headers: { ...PRIVATE_HEADERS, "Content-Type": KEEPALIVE_CONTENT_TYPE } });
}

export function empty(status = 204): Response {
  return new Response(null, { status, headers: PRIVATE_HEADERS });
}

/** Require a browser origin matching the Console, including its configured public origin. */
export function sameOriginPost(request: Request): boolean {
  const origin = request.headers.get("origin");
  const fetchSite = request.headers.get("sec-fetch-site");
  if (!origin || (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none")) return false;
  const url = new URL(request.url);
  const host = request.headers.get("host");
  const publicOrigin = host && `${url.protocol}//${host}`;
  const appOrigin = URL.parse(process.env.OMA_APP_URL ?? "")?.origin;
  return [url.origin, publicOrigin, appOrigin].includes(origin);
}

export async function readText(request: Request | Response, maxBytes = BODY_LIMIT): Promise<string> {
  if (Number(request.headers.get("content-length")) > maxBytes) {
    throw apiError(413, "Request body too large.");
  }

  const reader = request.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  try {
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      size += part.value.byteLength;
      if (size > maxBytes) {
        // Release the response without waiting for the sender to finish uploading.
        void reader.cancel().catch(() => {});
        throw apiError(413, "Request body too large.");
      }
      text += decoder.decode(part.value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

export async function readJson(request: Request, maxBytes = BODY_LIMIT): Promise<unknown> {
  const body = await readText(request, maxBytes);
  if (!body) return {};
  try {
    return JSON.parse(body);
  } catch {
    throw apiError(400, "Malformed JSON.");
  }
}

/** Convert known failures to the wire error contract. Unexpected messages can contain secrets. */
export async function apiResponse(operation: () => Response | Promise<Response>): Promise<Response> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof ApiError) return json({ detail: error.detail }, error.status);
    console.error("OMA request failed", error instanceof Error ? error.name : "Unknown error");
    return json({ detail: "Internal Server Error" }, 500);
  }
}
