import { Suspense, type ReactNode } from "react";
import { cookies } from "next/headers";

import { BrandSwitcherSlot } from "@/components/brand-switcher-slot";
import { ConsoleShell } from "@/components/console-shell";
import { Loading } from "@/components/ui";
import { chatMinimizedCookie } from "@/lib/chat-panel";
import { requireUser } from "@/lib/dal";
import { requireAgentSetup } from "@/lib/server/agent-setup";

// Signed-in navigation validates the session against the current request.
export const instant = false;

type Props = { children: ReactNode; conversation: ReactNode };

async function AuthenticatedConsole({ children, conversation }: Props) {
  const user = await requireUser();
  requireAgentSetup(user.id);
  const chatMinimized = (await cookies()).get(chatMinimizedCookie)?.value === "1";
  return (
    <ConsoleShell
      email={user.email}
      chatMinimized={chatMinimized}
      brand={<Suspense fallback={null}><BrandSwitcherSlot /></Suspense>}
      conversation={<Suspense fallback={<Loading label="Loading chat…" />}>{conversation}</Suspense>}
    >
      {children}
    </ConsoleShell>
  );
}

export default function ConsoleLayout({ children, conversation }: Props) {
  return (
    <Suspense fallback={
      <ConsoleShell conversation={<Loading label="Loading chat…" />}>
        <Loading label="Loading workspace…" />
      </ConsoleShell>
    }>
      <AuthenticatedConsole conversation={conversation}>{children}</AuthenticatedConsole>
    </Suspense>
  );
}
