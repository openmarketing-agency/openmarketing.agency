/** "Change it in words": sends the owner's note about the brand to oma-agent, in a new chat they can open. */

"use client";

import { useId, useState, type FormEvent } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Check, Send } from "lucide-react";

import { sendChatMessage } from "@/app/actions/chat";
import { maxChatMessageLength } from "@/lib/agent-chat";

/** Sent ahead of the note, so oma-agent knows which records to change. */
export const brandNotePrefix = "[About the brand and the playbook that every campaign shares. The brand is in "
  + "oma/brand/config.yaml, with its knowledge base file beside it, and the playbook is in oma/playbook/config.yaml. "
  + "Change them as I ask, keep the rest as it is, then tell me what you changed.]";

export function BrandNote() {
  const pathname = usePathname();
  const inputId = useId();
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<{ thread?: string; error?: string }>();

  async function send(event: FormEvent) {
    event.preventDefault();
    const words = note.trim();
    if (!words || sending) return;
    setSending(true);
    setResult(undefined);
    const thread = crypto.randomUUID();
    const sent = await sendChatMessage(thread, crypto.randomUUID(), `${brandNotePrefix}\n\n${words}`)
      .catch(() => ({ ok: false as const, message: "Couldn’t reach OMA. Try again." }));
    setSending(false);
    if (sent.ok) {
      setNote("");
      setResult({ thread });
    } else {
      setResult({ error: sent.message || "Couldn’t send it. Try again." });
    }
  }

  return (
    <form className="bp-ask" onSubmit={send}>
      <label className="sr-only" htmlFor={inputId}>Tell oma-agent what to change</label>
      <div className="bp-askl">
        <input id={inputId} value={note} onChange={(event) => setNote(event.target.value)} autoComplete="off"
          maxLength={maxChatMessageLength - brandNotePrefix.length - 2} placeholder="e.g. we don’t say AI-powered anymore" />
        <button type="submit" className="bp-send" aria-label="Send to oma-agent" disabled={sending || !note.trim()}>
          <Send size={16} strokeWidth={2.4} aria-hidden="true" />
        </button>
      </div>
      {result?.thread && (
        <p className="bp-flash" role="status">
          <Check size={16} strokeWidth={2.6} aria-hidden="true" />
          <span>
            Sent to oma-agent. It updates the brand and tells you what changed.{" "}
            <Link href={{ pathname, query: { chat: result.thread } }} scroll={false}>Open the chat</Link>
          </span>
        </p>
      )}
      {result?.error && <p className="ds-problem" role="alert">{result.error}</p>}
    </form>
  );
}
