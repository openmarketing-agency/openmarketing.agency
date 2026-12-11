/**
 * Serves one file of a published preview on an isolated origin. The CSP sandbox (without allow-same-origin) keeps
 * the preview's scripts away from the Console's cookies, storage and pages, whether it opens in the Console's iframe
 * or in a tab of its own. The signed token in the path authorizes it, since sandboxed requests carry no session.
 */
import { WorkspaceRequestError } from "@/lib/server/agent-workspace";
import { findPreview, loadPreviewFile, previewSandbox, readPreviewToken } from "@/lib/server/previews";

const headers = {
  "Cache-Control": "private, max-age=300",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": `sandbox ${previewSandbox}`,
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-site",
  // The sandboxed page's origin is opaque ("null"), so its fonts, which browsers always fetch with CORS, need this.
  // The signed path is the only credential, and no cookie rides on these requests, so this exposes nothing new.
  "Access-Control-Allow-Origin": "*",
};

const text = (status: number, body: string) =>
  new Response(body, { status, headers: { ...headers, "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

export async function GET(_request: Request, { params }: { params: Promise<{ token: string; path?: string[] }> }) {
  const { token, path = [] } = await params;
  const target = readPreviewToken(token);
  if (!target) return text(404, "This preview link has expired. Open the preview again from the OMA Console.");
  try {
    if (!path.length) {
      const preview = await findPreview(target.campaign, target.name);
      const entry = preview?.versions.find((item) => item.version === target.version)?.entry;
      if (!entry) return text(404, "This preview is not available.");
      return new Response(null, { status: 302, headers: { ...headers, Location: `/preview-files/${token}/${entry.split("/").map(encodeURIComponent).join("/")}` } });
    }
    const file = await loadPreviewFile(target.campaign, target.name, target.version, path.join("/"));
    if (!file) return text(404, "This preview file is not available.");
    return new Response(new Uint8Array(file.content), { headers: { ...headers, "Content-Type": file.mediaType } });
  } catch (error) {
    if (!(error instanceof WorkspaceRequestError)) throw error;
    return text(error.status === 503 ? 503 : 502, "The agent workspace is unavailable.");
  }
}
