/** Edits the permitted fields of a saved brand, brand knowledge file, or strategy. */

"use client";

import { useActionState, useState } from "react";
import Link from "next/link";

import { saveWorkspaceEdit } from "@/app/actions/workspace";
import type { SavedBrand, SavedPlaybook } from "@/lib/server/agent-workspace";
import { Cushion } from "@/components/design-system";

type EditorProps = { path: string } & (
  | { collection: "brands" | "brand-knowledge"; record: SavedBrand }
  | { collection: "playbooks"; record: SavedPlaybook }
);

export function WorkspaceRecordEditor(props: EditorProps) {
  const { collection, record, path } = props;
  const [name, setName] = useState(record.name);
  const [description, setDescription] = useState(record.description);
  const [text, setText] = useState("knowledge" in record ? record.knowledge : record.strategy);
  const [state, action, pending] = useActionState(saveWorkspaceEdit.bind(null, collection, record.id), { message: "" });
  const editCopy = props.collection !== "brands" || props.record.knowledgeFile === undefined;
  const revision = collection === "brand-knowledge" && "knowledge" in record ? record.knowledgeRevision : record.revision;
  const saveLabel = collection === "brands" ? "Save brand" : collection === "playbooks" ? "Save strategy" : "Save brand knowledge";

  return (
    <form action={action} className="workspace-editor">
      <input type="hidden" name="revision" value={revision} />
      <fieldset disabled={pending}>
        {collection === "brands" && (
          <>
            <label>Brand name<input className="ds-input" name="name" value={name} onChange={(event) => setName(event.target.value)} required maxLength={120} /></label>
            <label>Description<textarea className="ds-input" name="description" value={description} onChange={(event) => setDescription(event.target.value)} maxLength={4000} rows={3} /></label>
          </>
        )}
        {editCopy && (
          <label>
            {collection === "playbooks" ? "Strategy" : "Brand knowledge"}
            <textarea className="ds-input" name={collection === "playbooks" ? "strategy" : "knowledge_base"} value={text}
              onChange={(event) => setText(event.target.value)} maxLength={48_000} rows={12} />
          </label>
        )}
        {state.message && <p className="ds-problem" role="alert">{state.message}</p>}
        <div className="workspace-editor-actions">
          <Cushion tone="navy" size="control" type="submit">{pending ? "Saving…" : saveLabel}</Cushion>
          <Cushion size="control" asChild><Link href={path}>Cancel</Link></Cushion>
        </div>
      </fieldset>
    </form>
  );
}
