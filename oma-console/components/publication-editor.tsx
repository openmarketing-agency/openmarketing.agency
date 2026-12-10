/**
 * The reviewer's own wording for a draft awaiting approval. Saving makes it the next revision, still awaiting approval,
 * so the Approve that follows covers exactly these words. A launch or directory listing is edited field by field, as
 * its board's form asks for it; the agent checks the edit the same way it checks its writer's save.
 */

"use client";

import { useActionState, useEffect, useId, useRef, useState } from "react";

import type { updateCampaignPublicationAction } from "@/app/actions/workspace";
import { Cushion } from "@/components/design-system";
import { launchFormFields } from "@/components/launch-preview";
import type { CampaignPublication } from "@/lib/server/agent-publications";
import { fieldCount, nameKey, submissionData, submissionFields, submissionText, type EditField } from "@/lib/submission-fields";

/** The publication schema's limits, as the agent checks them. */
const limits = { text: 16000, title: 256 } as const;
const kinds: Record<string, string> = { reply: "Reply", comment: "Comment", email: "Email",
  "directory-listing": "Listing copy", "product-launch": "Launch copy" };
const submissions = new Set(["directory-listing", "product-launch"]);

interface EditorProps {
  campaignId: string;
  item: CampaignPublication;
  update: typeof updateCampaignPublicationAction;
  onSaved: (message: string) => void;
  onCancel: () => void;
}

/** Whether a reviewer can edit this draft's copy: anything awaiting approval that has copy of its own to edit. */
export function canEditCopy(item: Pick<CampaignPublication, "status" | "kind" | "content">) {
  return item.status === "pending_approval" && (!submissions.has(item.kind) || Boolean(item.content.text.trim()));
}

export function PublicationEditor(props: EditorProps) {
  const { item } = props;
  const fields = submissions.has(item.kind)
    ? submissionFields(item.content.title, item.content.text, item.kind === "product-launch" ? launchFormFields(item.platform) : undefined)
    : null;
  return fields ? <FieldsEditor {...props} fields={fields} /> : <CopyEditor {...props} />;
}

/** The save action; it reports a save once, and the refresh that follows re-renders the card with the new revision. */
function useSave({ campaignId, item, update, onSaved }: EditorProps) {
  const [result, action, pending] = useActionState(update.bind(null, campaignId, item.id), {});
  const saved = useRef(false);
  useEffect(() => {
    if (!result.message || result.error || saved.current) return;
    saved.current = true;
    onSaved(result.message);
  }, [result, onSaved]);
  return { result, action, pending };
}

function Footer({ count, error, pending, ready, onCancel }: {
  count?: string; error?: string; pending: boolean; ready: boolean; onCancel: () => void;
}) {
  return (
    <div className="pub-edit-foot">
      {count && <span className="pub-edit-count">{count}</span>}
      {error && !pending && <p className="ds-problem" role="alert">{error}</p>}
      <span className="pub-edit-buttons">
        <button type="button" className="ds-quiet" disabled={pending} onClick={onCancel}>Cancel</button>
        <Cushion type="submit" tone="navy" size="control" disabled={pending || !ready}>
          {pending ? "Saving…" : "Save edit"}
        </Cushion>
      </span>
    </div>
  );
}

/** A post, reply or email, or a listing whose copy is plain text: one block of text, and its title when it has one. */
function CopyEditor(props: EditorProps) {
  const { item, onCancel } = props;
  const id = useId();
  const { result, action, pending } = useSave(props);
  const [text, setText] = useState(item.content.text);
  const [title, setTitle] = useState(item.content.title ?? "");
  const titled = item.content.title !== undefined;
  const dirty = text.trim() !== item.content.text.trim() || (titled && title.trim() !== (item.content.title ?? "").trim());
  const characters = [...text.trim()].length;

  return (
    <form className="pub-edit" action={action} aria-label="Edit the draft">
      <input type="hidden" name="operation" value="edit" />
      <input type="hidden" name="revision" value={item.revision} />
      {titled && <div className="ds-field">
        <label htmlFor={`${id}-title`}>{submissions.has(item.kind) ? "Name" : "Title"}</label>
        <input id={`${id}-title`} className="ds-input" name="title" value={title} maxLength={limits.title} required
          disabled={pending} onChange={(event) => setTitle(event.target.value)} />
      </div>}
      <div className="ds-field">
        <label htmlFor={`${id}-text`}>{kinds[item.kind] ?? "Post"}</label>
        <textarea id={`${id}-text`} className="ds-input pub-edit-text" name="text" value={text} maxLength={limits.text} required
          rows={Math.min(14, Math.max(5, text.split("\n").length + 1))} disabled={pending} autoFocus
          onChange={(event) => setText(event.target.value)} />
      </div>
      <Footer count={`${characters.toLocaleString()} ${characters === 1 ? "character" : "characters"}`} error={result.error}
        pending={pending} ready={dirty && Boolean(text.trim())} onCancel={onCancel} />
    </form>
  );
}

const rowsFor = (field: EditField, value: string) => field.kind === "list"
  ? Math.min(8, Math.max(2, value.split("\n").length + 1)) : Math.min(12, Math.max(4, value.split("\n").length + 1));

/** A launch or listing, field by field; fields it doesn't show (makers, flags, numbers) go back as they were drafted. */
function FieldsEditor(props: EditorProps & { fields: EditField[] }) {
  const { item, fields, onCancel } = props;
  const id = useId();
  const { result, action, pending } = useSave(props);
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(fields.map(({ key, value }) => [key, value])));
  const title = values[nameKey] ?? "";
  const text = submissionText(item.content.text, fields, values);
  const dirty = title.trim() !== (item.content.title ?? "").trim() || text !== JSON.stringify(submissionData(item.content.text));
  const over = fields.filter((field) => fieldCount(field, values[field.key] ?? "")?.bad).length;

  return (
    <form className="pub-edit" action={action} aria-label={item.kind === "product-launch" ? "Edit the launch" : "Edit the listing"}>
      <input type="hidden" name="operation" value="edit" />
      <input type="hidden" name="revision" value={item.revision} />
      <input type="hidden" name="title" value={title} />
      <input type="hidden" name="text" value={text} />
      {fields.map((field, index) => {
        const value = values[field.key] ?? "";
        const fieldId = `${id}-${index}`;
        const count = fieldCount(field, value);
        const set = (next: string) => setValues((current) => ({ ...current, [field.key]: next }));
        return (
          <div key={field.key} className="ds-field pub-edit-field">
            <label htmlFor={fieldId}>
              {field.label}{field.required && <span className="pub-edit-required" aria-hidden="true"> *</span>}
              {count && <span className="pub-edit-count" data-over={count.bad || undefined}>{count.used}/{count.max}</span>}
            </label>
            {field.kind === "choice"
              ? <select id={fieldId} className="ds-input" value={value} disabled={pending} onChange={(event) => set(event.target.value)}>
                {(!value || !field.required) && <option value="" disabled={field.required}>{field.required ? "Choose one" : "Not set"}</option>}
                {field.options?.map(([option, label]) => <option key={option} value={option}>{label}</option>)}
              </select>
              : field.kind === "line"
                ? <input id={fieldId} className="ds-input" value={value} required={field.required} disabled={pending}
                  autoFocus={index === 0} onChange={(event) => set(event.target.value)} />
                : <textarea id={fieldId} className="ds-input pub-edit-text" value={value} required={field.required}
                  disabled={pending} data-kind={field.kind} rows={rowsFor(field, value)} onChange={(event) => set(event.target.value)} />}
            {(field.kind === "list" || field.hint) && <p className="pub-edit-hint">
              {[field.kind === "list" && "One per line.", field.hint].filter(Boolean).join(" ")}
            </p>}
          </div>
        );
      })}
      <Footer count={over ? `${over} ${over === 1 ? "field is" : "fields are"} outside the board’s limits` : undefined}
        error={result.error} pending={pending} ready={dirty && Boolean(title.trim())} onCancel={onCancel} />
    </form>
  );
}
