/** Pieces every open item in Approvals shares: its header with the pager, who it is from, and a box to answer in. */

"use client";

import { useId, useState, type FormEvent, type ReactNode } from "react";
import { ArrowUp, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";

import { CrewAvatar } from "@/components/design-system";

export type Pager = { index: number; total: number; move: (step: number) => void };

/** The open item's first line: where it goes, what it is, its campaign, and "2 of 5" with arrows. */
export function DetailHead({ mark, place, kind, campaign, pager, children }: {
  mark: ReactNode; place: string; kind?: string; campaign?: string; pager: Pager; children?: ReactNode;
}) {
  return (
    <div className="ap-dh">
      {mark}
      <strong>{place}</strong>
      {kind && <span className="k">{kind}</span>}
      {campaign && <span className="cp">{campaign}</span>}
      {children}
      {pager.total > 0 && <span className="pg">
        <button type="button" aria-label="Previous" aria-disabled={pager.index <= 0} onClick={() => pager.index > 0 && pager.move(-1)}>
          <ChevronLeft size={16} aria-hidden="true" /></button>
        <span>{pager.index + 1} of {pager.total}</span>
        <button type="button" aria-label="Next" aria-disabled={pager.index >= pager.total - 1}
          onClick={() => pager.index < pager.total - 1 && pager.move(1)}><ChevronRight size={16} aria-hidden="true" /></button>
      </span>}
    </div>
  );
}

/** Who wrote or asked it, and when, in words: "Responder · u/kdelta commented 5 hours ago". */
export function ByLine({ role, name, when }: { role: string; name: string; when: string }) {
  return <div className="ap-by"><CrewAvatar role={role} size={26} title="" /><span><b>{name}</b>{when && <> · <span suppressHydrationWarning>{when}</span></>}</span></div>;
}

/** One line to send to an agent, with a round send button, as the design's "Ask for changes" and "tell them" boxes. */
export function AskBox({ label, placeholder, busy, onSend, maxLength = 4000, autoFocus }: {
  label: string; placeholder: string; busy?: boolean; onSend: (text: string) => Promise<boolean> | boolean; maxLength?: number; autoFocus?: boolean;
}) {
  const id = useId();
  const [text, setText] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    const note = text.trim();
    if (!note || busy) return;
    if (await onSend(note)) setText("");
  }
  return (
    <form className="askb" onSubmit={submit}>
      <label htmlFor={id} className="sr-only">{label}</label>
      {/* Typing here is what the person came to do once they open the box. */}
      <input id={id} placeholder={placeholder} value={text} maxLength={maxLength} autoFocus={autoFocus} disabled={busy}
        onChange={(event) => setText(event.target.value)} />
      <button type="submit" className="cb pri q-cush ap-send" aria-label="Send" disabled={busy || !text.trim()}>
        <ArrowUp size={17} strokeWidth={2.6} aria-hidden="true" /></button>
    </form>
  );
}

/** The raw facts behind an item, folded away: ids, the platform's own error and where to look further. */
export function Technical({ lines, children }: { lines: string[]; children?: ReactNode }) {
  const shown = lines.filter(Boolean);
  if (!shown.length && !children) return null;
  return (
    <details className="tech">
      <summary><ChevronDown size={15} strokeWidth={2.6} aria-hidden="true" />Technical details</summary>
      {shown.length > 0 && <pre>{shown.join("\n")}</pre>}
      {children}
    </details>
  );
}
