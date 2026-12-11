/** Identifies a saved document and the types of generation feedback its viewer can send on retry. */

/** A campaign's full plan is designed like a document: `id` is the campaign. */
export type DocumentTarget = { kind: "brand" | "playbook" | "research" | "plan"; id: string; documentId?: string };

export const documentRetryHints = ["fresh", "structure", "components", "evidence", "composition"] as const;
export type DocumentRetryHint = typeof documentRetryHints[number];
