/** Gives the signed-in owner a fresh sandboxed link to one preview version, for the preview modal. */
import { getSessionUser } from "@/lib/dal";
import { WorkspaceRequestError } from "@/lib/server/agent-workspace";
import { findPreview, previewSandbox, previewToken, validPreviewName } from "@/lib/server/previews";

const json = (status: number, body: object) =>
  Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export async function GET(request: Request, { params }: { params: Promise<{ campaign: string; name: string }> }) {
  if (!await getSessionUser()) return json(401, { error: "Sign in to view this preview." });
  const { campaign, name } = await params;
  if (!validPreviewName(campaign) || !validPreviewName(name)) return json(404, { error: "This preview was not found." });
  try {
    const preview = await findPreview(campaign, name);
    if (!preview) return json(404, { error: "This preview was not found." });
    const wanted = Number(new URL(request.url).searchParams.get("version"));
    const shown = preview.versions.find((item) => item.version === wanted) ?? preview.versions[0];
    const entry = shown.entry.split("/").map(encodeURIComponent).join("/");
    return json(200, {
      campaign, name, title: shown.title, version: shown.version, latest: preview.versions[0].version,
      versions: preview.versions.map(({ version, createdAt }) => ({ version, createdAt })),
      src: `/preview-files/${previewToken(campaign, name, shown.version)}/${entry}`, sandbox: previewSandbox,
    });
  } catch (error) {
    if (!(error instanceof WorkspaceRequestError)) throw error;
    return json(error.status === 503 ? 503 : 502, { error: error.message });
  }
}
