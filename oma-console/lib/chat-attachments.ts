/**
 * Files attached to a chat message. Each is uploaded to the agent workspace first; the message then ends with a block
 * naming the saved paths, which the agent opens with its own tools. The transcript shows that block as file chips.
 */

export const maxAttachments = 5;
/** The agent workspace's limit on one file (`chat_files.MAX_BYTES`). */
export const maxAttachmentBytes = 8 * 1024 * 1024;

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
