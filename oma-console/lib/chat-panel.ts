/** Whether the user folded the console's chat panel away. A cookie, so the server renders the panel the way the user left it. */

export const chatMinimizedCookie = "oma-chat-minimized";

/** The `document.cookie` value that saves the choice for a year, or clears it. */
export function chatMinimizedCookieValue(minimized: boolean) {
  return `${chatMinimizedCookie}=${minimized ? "1" : ""}; Path=/; Max-Age=${minimized ? 31_536_000 : 0}; SameSite=Lax`;
}

/** The workspace chat on its own page. */
export const chatPagePath = "/chat";
const origin = "http://console.invalid";

/**
 * Where "Expand chat" goes: the chat page, with the same chat open and the page it left to go back to. The page's
 * own `chat` stays out of that address, since the chat goes back with whichever conversation is open by then.
 */
export function chatPageHref(pathname: string, search: string, chat: string | null) {
  const back = new URLSearchParams(search);
  back.delete("chat");
  const query = new URLSearchParams({ ...(chat && { chat }), from: pathname + (back.size ? `?${back}` : "") });
  return `${chatPagePath}?${query}`;
}

/** Where the chat page goes back to: the console page it came from, or Campaigns, with the open chat beside it. */
export function chatReturnHref(from: string | null, chat: string | null) {
  const parsed = from?.startsWith("/") && !from.startsWith("//") && !from.startsWith("/\\") ? URL.parse(from, origin) : null;
  const url = parsed?.origin === origin && parsed.pathname !== chatPagePath ? parsed : new URL("/dashboard", origin);
  if (chat) url.searchParams.set("chat", chat);
  else url.searchParams.delete("chat");
  return url.pathname + url.search;
}
