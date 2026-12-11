/** Shared by the server's `keepAliveJson` answers and their browser readers. */

export const KEEPALIVE_CONTENT_TYPE = "application/x-ndjson";

/** The stream ended before its result line, for example because a proxy cut it. */
export class KeepAliveCutError extends Error {
  constructor() { super("The connection closed before the change finished. Check its status and try again."); }
}

function resultLine(value: unknown): { status: number; body: unknown } | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { type, status, body } = value as { type?: unknown; status?: unknown; body?: unknown };
  return type === "result" && Number.isInteger(status) && (status as number) >= 200 && (status as number) <= 599
    ? { status: status as number, body } : undefined;
}

/** Turn a kept-alive answer back into the JSON response it carries. Any other response passes through unchanged. */
export async function unwrapKeepAlive(response: Response): Promise<Response> {
  if (!response.headers.get("content-type")?.startsWith(KEEPALIVE_CONTENT_TYPE)) return response;
  const last = (await response.text()).split("\n").filter((line) => line.trim()).at(-1);
  let parsed: unknown;
  try { parsed = JSON.parse(last ?? "null"); } catch { /* A cut stream can end mid-line. */ }
  const result = resultLine(parsed);
  if (!result) throw new KeepAliveCutError();
  return Response.json(result.body, { status: result.status, headers: { "Cache-Control": "private, no-store" } });
}
