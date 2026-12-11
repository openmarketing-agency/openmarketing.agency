/** Streams an agent-designed OpenUI page for a saved brand, playbook, research document or campaign plan as the model writes it. */

import { z } from "zod";

import { getSessionUser } from "@/lib/dal";
import { documentRetryHints, type DocumentTarget } from "@/lib/document-target";
import { loadAgentWorkspace, loadBrandDocument, workspaceId, WorkspaceRequestError } from "@/lib/server/agent-workspace";
import { documentHash, DocumentLayoutValidationError, generateDocumentLayout, readDocumentLayout } from "@/lib/server/document-layout";
import { planLayoutMessage } from "@/lib/plan-layout";

const headers = { "Cache-Control": "private, no-store" };
const target = z.object({
  kind: z.enum(["brand", "playbook", "research", "plan"]),
  id: workspaceId,
  documentId: z.string().regex(/^[a-f0-9]{16}$/).optional(),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  reuseExisting: z.boolean().optional(),
  retryHint: z.enum(documentRetryHints).optional(),
});

/** Read the saved Markdown again on the server, so the design always matches what is stored. */
async function loadMarkdown({ kind, id, documentId }: DocumentTarget) {
  if (kind === "research") {
    if (!documentId) return undefined;
    const result = await loadBrandDocument(id, documentId);
    if (!result.document) throw new WorkspaceRequestError(result.status, result.error);
    return result.document.content;
  }
  const { records, error } = await loadAgentWorkspace();
  if (!records) throw new WorkspaceRequestError(503, error || "The agent workspace is unavailable. Try again.");
  if (kind === "plan") {
    const campaign = records.campaigns.find((item) => item.id === id);
    return campaign?.plans.length ? planLayoutMessage(campaign) : undefined;
  }
  return kind === "brand"
    ? records.brands.find((brand) => brand.id === id)?.knowledge
    : records.playbooks.find((playbook) => playbook.id === id)?.strategy;
}

async function resolveDocument(input: unknown) {
  const parsed = target.safeParse(input);
  if (!parsed.success) throw new WorkspaceRequestError(404, "This document was not found.");
  const markdown = await loadMarkdown(parsed.data);
  if (markdown === undefined) throw new WorkspaceRequestError(404, "This document was not found.");
  if (parsed.data.contentHash && parsed.data.contentHash !== documentHash(markdown)) {
    throw new WorkspaceRequestError(409, "The document changed. Reload to design the latest version.");
  }
  return { markdown, kind: parsed.data.kind, id: parsed.data.id, reuseExisting: parsed.data.reuseExisting, retryHint: parsed.data.retryHint };
}

function errorResponse(error: unknown) {
  if (!(error instanceof WorkspaceRequestError)) throw error;
  return Response.json({ error: error.message }, { status: error.status, headers });
}

/** Poll an existing generation without issuing another model request when a different tab holds the lease. */
export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return Response.json({ error: "Sign in to view page designs." }, { status: 401, headers });
  try {
    const { markdown, kind } = await resolveDocument(Object.fromEntries(new URL(request.url).searchParams));
    return Response.json(readDocumentLayout(user.id, markdown, kind), { headers });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return Response.json({ error: "Sign in to design pages." }, { status: 401, headers });
  // A JSON request cannot be submitted by a cross-origin HTML form.
  if (request.headers.get("content-type") !== "application/json") {
    return Response.json({ error: "Page design requires a JSON request." }, { status: 415, headers });
  }
  let doc: Awaited<ReturnType<typeof resolveDocument>>;
  try {
    doc = await resolveDocument(await request.json().catch(() => null));
  } catch (error) {
    return errorResponse(error);
  }

  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const send = (event: object) => {
        if (!open) return;
        try { controller.enqueue(encoder.encode(JSON.stringify(event) + "\n")); } catch { open = false; }
      };
      // Proxies such as Cloudflare drop a response that stays silent for about 100 seconds, and an agent
      // may think longer than that between events (a brand design reads files, then writes the page whole).
      const keepalive = setInterval(() => send({ type: "ping" }), 15_000);
      try {
        // Generation continues if the reader leaves, so the finished design is still saved.
        // Brand pages are designed by the agent from the brand directory rather than from the Markdown alone.
        const layout = await generateDocumentLayout(user.id, doc.markdown, send, doc.reuseExisting, doc.retryHint, doc.kind,
          doc.kind === "brand" ? doc.id : undefined);
        send({ type: "saved", layout });
      } catch (error) {
        send({ type: "error", status: error instanceof WorkspaceRequestError ? error.status : 500,
          ...(error instanceof DocumentLayoutValidationError && { retryHint: error.retryHint }),
          message: error instanceof WorkspaceRequestError ? error.message : "Couldn’t design this page. Try again." });
      } finally {
        clearInterval(keepalive);
        if (open) controller.close();
      }
    },
  });
  return new Response(body, { headers: { ...headers, "Content-Type": "application/x-ndjson" } });
}
