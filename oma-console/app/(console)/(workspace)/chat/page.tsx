/**
 * The workspace chat on its own page. The console shell draws the chat across the page here, with the conversation
 * from `?chat=` and a link back to `?from=`, so the page itself has nothing to add.
 */

import type { Metadata } from "next";

export const metadata: Metadata = { title: "Chat" };

export default function Page() {
  return null;
}
