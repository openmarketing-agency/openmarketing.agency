/** Whether the user folded the console's chat panel away. A cookie, so the server renders the panel the way the user left it. */

export const chatMinimizedCookie = "oma-chat-minimized";

/** The `document.cookie` value that saves the choice for a year, or clears it. */
export function chatMinimizedCookieValue(minimized: boolean) {
  return `${chatMinimizedCookie}=${minimized ? "1" : ""}; Path=/; Max-Age=${minimized ? 31_536_000 : 0}; SameSite=Lax`;
}
