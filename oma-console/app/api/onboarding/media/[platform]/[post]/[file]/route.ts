/** Serves the images of the brand's own collected posts to the signed-in console owner. */

import { getSessionUser } from "@/lib/dal";
import { WorkspaceRequestError } from "@/lib/server/agent-workspace";
import { readOnboardingPostMedia } from "@/lib/server/onboarding-progress";

const headers = {
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "sandbox; default-src 'none'",
};

export async function GET(_request: Request, { params }: { params: Promise<{ platform: string; post: string; file: string }> }) {
  if (!await getSessionUser()) return new Response(null, { status: 401, headers: { ...headers, "Cache-Control": "private, no-store" } });
  const { platform, post, file } = await params;
  if (!/^[a-z]{1,20}$/.test(platform) || !/^[A-Za-z0-9_-]{1,64}$/.test(post) || !/^media-\d{1,2}\.(?:jpe?g|png|webp)$/.test(file)) {
    return new Response(null, { status: 404, headers: { ...headers, "Cache-Control": "private, no-store" } });
  }
  try {
    const image = await readOnboardingPostMedia(platform, post, file);
    return new Response(new Uint8Array(Buffer.from(image.content, "base64")), {
      // Collected posts don't change within a run; the browser may keep them while the page polls.
      headers: { ...headers, "Content-Type": image.mediaType, "Cache-Control": "private, max-age=3600" },
    });
  } catch (error) {
    if (!(error instanceof WorkspaceRequestError)) throw error;
    const status = error.status === 404 ? 404 : error.status === 503 ? 503 : 502;
    return new Response(null, { status, headers: { ...headers, "Cache-Control": "private, no-store" } });
  }
}
