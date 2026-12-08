/**
 * The reviewer's own wording for a post or reply awaiting approval. Saving makes it the next revision, still
 * awaiting approval, so the Approve that follows covers exactly these words.
 */

"use client";

import { useActionState, useEffect, useId, useRef, useState } from "react";

import type { updateCampaignPublicationAction } from "@/app/actions/workspace";
import { Cushion } from "@/components/design-system";
import type { CampaignPublication } from "@/lib/server/agent-publications";

/** The publication schema's limits, as the agent checks them. */
const limits = { text: 16000, title: 256 } as const;
const kinds: Record<string, string> = { reply: "Reply", comment: "Comment", email: "Email" };

export function PublicationEditor({ campaignId, item, update, onSaved, onCancel }: {
  campaignId: string;
  item: CampaignPublication;
  update: typeof updateCampaignPublicationAction;
  onSaved: (message: string) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [result, action, pending] = useActionState(update.bind(null, campaignId, item.id), {});
  const [text, setText] = useState(item.content.text);
  const [title, setTitle] = useState(item.content.title ?? "");
  const titled = item.content.title !== undefined;
  const dirty = text.trim() !== item.content.text.trim() || (titled && title.trim() !== (item.content.title ?? "").trim());
  const characters = [...text.trim()].length;
  // Report a save once; the refresh it triggers re-renders the card with the new revision.
  const saved = useRef(false);
  useEffect(() => {
    if (!result.message || result.error || saved.current) return;
    saved.current = true;
    onSaved(result.message);
  }, [result, onSaved]);

  return (
    <form className="pub-edit" action={action} aria-label="Edit the draft">
      <input type="hidden" name="operation" value="edit" />
      <input type="hidden" name="revision" value={item.revision} />
      {titled && <div className="ds-field">
        <label htmlFor={`${id}-title`}>Title</label>
        <input id={`${id}-title`} className="ds-input" name="title" value={title} maxLength={limits.title} required
          disabled={pending} onChange={(event) => setTitle(event.target.value)} />
      </div>}
      <div className="ds-field">
        <label htmlFor={`${id}-text`}>{kinds[item.kind] ?? "Post"}</label>
        <textarea id={`${id}-text`} className="ds-input pub-edit-text" name="text" value={text} maxLength={limits.text} required
          rows={Math.min(14, Math.max(5, text.split("\n").length + 1))} disabled={pending} autoFocus
          onChange={(event) => setText(event.target.value)} />
      </div>
      <div className="pub-edit-foot">
        <span className="pub-edit-count">{characters.toLocaleString()} {characters === 1 ? "character" : "characters"}</span>
        {result.error && !pending && <p className="ds-problem" role="alert">{result.error}</p>}
        <span className="pub-edit-buttons">
          <button type="button" className="ds-quiet" disabled={pending} onClick={onCancel}>Cancel</button>
          <Cushion type="submit" tone="navy" size="control" disabled={pending || !dirty || !text.trim()}>
            {pending ? "Saving…" : "Save edit"}
          </Cushion>
        </span>
      </div>
    </form>
  );
}
