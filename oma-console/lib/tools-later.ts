/**
 * The campaigns whose user chose to continue without connecting every tool. A cookie, so opening such a campaign goes
 * straight to its page instead of the connect step; its Tools tab still shows what's missing.
 */

export const toolsLaterCookie = "oma-tools-later";
/** Enough for every campaign a workspace realistically has, while keeping the cookie small. */
const limit = 100;
const campaignIdPattern = /^[a-z0-9]+(?:[-_][a-z0-9]+|__[a-z0-9]+)*$/;

/** The campaign IDs saved in the cookie's value. Campaign IDs never contain the "." that separates them. */
export function toolsLaterCampaigns(value: string | undefined) {
  return (value ?? "").split(".").filter((id) => id.length <= 64 && campaignIdPattern.test(id));
}

/** The `document.cookie` value that remembers one more campaign for a year, keeping the most recent ones. */
export function toolsLaterCookieValue(current: string | undefined, campaignId: string) {
  const ids = [...toolsLaterCampaigns(current).filter((id) => id !== campaignId), campaignId].slice(-limit);
  return `${toolsLaterCookie}=${ids.join(".")}; Path=/; Max-Age=31536000; SameSite=Lax`;
}

/** The cookie's current value in the browser. */
export function readToolsLaterCookie(cookie: string) {
  return cookie.split("; ").find((part) => part.startsWith(`${toolsLaterCookie}=`))?.slice(toolsLaterCookie.length + 1);
}
