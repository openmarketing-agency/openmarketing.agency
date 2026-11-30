/** Identifies a saved document and the types of generation feedback its viewer can send on retry. */

export type DocumentTarget = { kind: "brand" | "playbook" | "research"; id: string; documentId?: string };

export const documentRetryHints = ["fresh", "structure", "components", "evidence", "composition"] as const;
export type DocumentRetryHint = typeof documentRetryHints[number];
