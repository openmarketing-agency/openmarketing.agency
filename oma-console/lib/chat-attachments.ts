/**
 * Files attached to a chat message. Each is uploaded to the agent workspace first; the message then ends with a block
 * naming the saved paths, which the agent opens with its own tools. The transcript shows that block as file chips.
 */

export const maxAttachments = 5;
/** The largest file one request carries to the agent workspace (`uploads.MAX_BYTES`). Onboarding files stay within it. */
export const maxAttachmentBytes = 8 * 1024 * 1024;
/** The chat takes videos up to 1 GB and other files up to 100 MB (the agent's `VIDEO_MAX` and `FILE_MAX`). */
export const maxChatVideoBytes = 1024 ** 3;
export const maxChatFileBytes = 100 * 1024 ** 2;
/**
 * A chat file over `maxAttachmentBytes` goes in parts of this size, one request each. No single request can carry a
 * big file: the Console's proxy buffers a request body only up to 10 MB, and a Cloudflare tunnel refuses a request
 * over 100 MB.
 */
export const uploadChunkBytes = 8 * 1024 * 1024;

const videoName = /\.(?:mp4|m4v|mov|webm|mkv|avi|mpeg|mpg|wmv|flv|3gp|ogv)$/i;

/** A video by its media type, or by its name when the browser named no video type. */
export function isVideoFile({ name, type }: { name: string; type: string }) {
  return type.startsWith("video/") || videoName.test(name);
}

/** The largest chat file of this kind, in bytes. */
export function chatFileLimit(file: { name: string; type: string }) {
  return isVideoFile(file) ? maxChatVideoBytes : maxChatFileBytes;
}

/** What a refused file's chip says, or undefined when the chat takes the file. */
export function chatFileRefusal(file: { name: string; type: string; size: number }) {
  if (file.size <= chatFileLimit(file)) return undefined;
  return isVideoFile(file) ? `Larger than ${maxChatVideoBytes / 1024 ** 3} GB` : `Larger than ${maxChatFileBytes / 1024 ** 2} MB`;
}

export interface ChatAttachment {
  name: string;
  /** The file's media type, or "" when the browser didn't say. */
  type: string;
  size: number;
  /** Where the agent workspace saved it. */
  path: string;
  /** The upload's id, which onboarding sends to the agent in place of the path. */
  id?: string;
}

/** Uploads one file to a Console route that saves it in the agent workspace (`/api/chat/files`, `/api/onboarding/files`). */
export async function uploadAttachment(file: File, route: string): Promise<ChatAttachment> {
  const body = new FormData();
  body.set("file", file);
  const response = await fetch(route, { method: "POST", body });
  const result: unknown = await response.json().catch(() => null);
  const data = result && typeof result === "object" ? result as Record<string, unknown> : {};
  if (!response.ok || typeof data.path !== "string") {
    throw new Error(typeof data.error === "string" ? data.error : "Couldn’t attach this file. Try again.");
  }
  return { path: data.path, name: String(data.name ?? file.name), size: Number(data.size ?? file.size),
    type: String(data.type ?? file.type), ...(typeof data.id === "string" && { id: data.id }) };
}

const notAttached = "Couldn’t attach this file. Try again.";
/** How many times a part is sent again after a network error or a server error that can pass. */
const partRetries = 3;
/**
 * Answers that can pass in a moment: a part cut off on its way (408; the agent drops what arrived of it) and server
 * errors. A full disk (507) doesn't pass, so it is not tried again.
 */
const passing = new Set([408, 500, 502, 503, 504]);

/**
 * Uploads one file attached in the chat. A file up to `maxAttachmentBytes` goes in one request, as before, so an older
 * agent still takes it. A bigger one goes in parts of `uploadChunkBytes`, each starting where the agent says the file
 * has reached; `onProgress` hears how many bytes the agent holds. Aborting `signal` stops the upload.
 */
export async function uploadChatFile(file: File, { onProgress, signal }: {
  onProgress?: (received: number) => void; signal?: AbortSignal;
} = {}): Promise<ChatAttachment> {
  try {
    signal?.throwIfAborted();
    const saved = file.size <= maxAttachmentBytes ? await uploadAttachment(file, "/api/chat/files")
      : await uploadParts(file, onProgress, signal);
    signal?.throwIfAborted();
    return saved;
  } catch (error) {
    signal?.throwIfAborted();
    // A network failure: the browser's own words for it are no help.
    throw error instanceof TypeError ? new Error(notAttached) : error;
  }
}

async function uploadParts(file: File, onProgress?: (received: number) => void, signal?: AbortSignal): Promise<ChatAttachment> {
  let data = await answer(await fetch("/api/chat/files/uploads", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: file.name, type: file.type, size: file.size }), signal,
  }));
  const id = data.id;
  if (typeof id !== "string" || !/^[a-f0-9]{16}$/.test(id)) throw new Error(notAttached);
  let offset = -1;
  for (;;) {
    // Each answer must move on, and only the last part's answer says where the file is.
    const received = data.received;
    if (typeof received !== "number" || !Number.isSafeInteger(received) || received <= offset || received >= file.size) {
      throw new Error(notAttached);
    }
    offset = received;
    onProgress?.(offset);
    signal?.throwIfAborted();
    data = await answer(await sendPart(`/api/chat/files/uploads/${id}?offset=${offset}`,
      file.slice(offset, offset + uploadChunkBytes), signal));
    if (typeof data.path === "string") {
      onProgress?.(file.size);
      return { path: data.path, name: String(data.name ?? file.name), size: Number(data.size ?? file.size),
        type: String(data.type ?? file.type), id };
    }
  }
}

/** Sends one part, and again after a network error or a server error, waiting a little longer each time. */
async function sendPart(url: string, part: Blob, signal?: AbortSignal): Promise<Response> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const response = await fetch(url, { method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: part, signal });
      if (!passing.has(response.status) || attempt === partRetries) return response;
    } catch (error) {
      if (signal?.aborted || attempt === partRetries) throw error;
    }
    await pause(500 * 2 ** attempt, signal);
  }
}

/** A Console upload route's JSON; an error answer throws its message. */
async function answer(response: Response): Promise<Record<string, unknown>> {
  const result: unknown = await response.json().catch(() => null);
  const data = result && typeof result === "object" ? result as Record<string, unknown> : {};
  if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : notAttached);
  return data;
}

/** Waits `ms`, or stops at once when the upload is called off. */
function pause(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal?.throwIfAborted();
    const stop = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal?.addEventListener("abort", stop, { once: true });
  });
}

const heading = "[Attached files: open each with read_file, or vision_analyze for images]";
const line = /^- (.+) \(([^,()]*), ([^()]*)\): (\S.*)$/;
const units = ["B", "KB", "MB", "GB"];

/** "820 B", "14 KB", "2.4 MB". */
export function fileSize(bytes: number) {
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit && value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

/** The message as sent: the person's words, then the block naming each attached file. */
export function withAttachments(text: string, files: ChatAttachment[]) {
  if (!files.length) return text;
  const block = [heading, ...files.map(({ name, type, size, path }) =>
    `- ${name.replace(/\s+/g, " ")} (${type.replace(/[,()]/g, "") || "file"}, ${fileSize(size)}): ${path}`)].join("\n");
  return text.trim() ? `${text.trim()}\n\n${block}` : block;
}

/** A sent message split back into the person's words and the files it carried. */
export function splitAttachments(text: string): { text: string; files: { name: string; type: string; size: string }[] } {
  const at = text.lastIndexOf(heading);
  if (at < 0 || (at > 0 && text.slice(at - 2, at) !== "\n\n")) return { text, files: [] };
  const lines = text.slice(at + heading.length).split("\n").slice(1);
  const files = lines.map((entry) => line.exec(entry)).filter((match) => match !== null)
    .map(([, name, type, size]) => ({ name, type, size }));
  if (!files.length || files.length !== lines.filter((entry) => entry.trim()).length) return { text, files: [] };
  return { text: text.slice(0, at).trimEnd(), files };
}
