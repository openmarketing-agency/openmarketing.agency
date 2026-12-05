/** Recognises Console links to a preview, so the preview modal can open them in place. */

export type PreviewTarget = { campaign: string; name: string; version?: number };

const previewRoute = /^\/previews\/([a-z0-9]+(?:-[a-z0-9]+)*)\/([a-z0-9]+(?:-[a-z0-9]+)*)\/?$/;

/** The preview a link points to, when it is one in this Console. */
export function previewTarget(href: string, base: string): PreviewTarget | undefined {
  let url: URL;
  try { url = new URL(href, base); } catch { return; }
  if (url.origin !== new URL(base).origin) return;
  const match = previewRoute.exec(url.pathname);
  if (!match) return;
  const version = Number(url.searchParams.get("version"));
  return { campaign: match[1], name: match[2], ...(Number.isInteger(version) && version > 0 ? { version } : {}) };
}

/** The sandbox shared by the file responses and the Console's iframe: scripts yes, the Console's origin no. */
export const previewSandbox = "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads";
