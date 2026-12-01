import { Suspense } from "react";
import { ConsoleShell } from "@/components/console-shell";
import { ExternalMcpManager } from "@/components/external-mcp-manager";
import { Loading } from "@/components/ui";
import { requireUser } from "@/lib/dal";

export const metadata = { title: "External MCPs" };
export const instant = false;

async function SignedInExternalMcps() {
  const user = await requireUser();
  return <ConsoleShell email={user.email}><ExternalMcpManager /></ConsoleShell>;
}

export default function ExternalMcpsPage() {
  return <Suspense fallback={<Loading label="Loading External MCPs…" />}><SignedInExternalMcps /></Suspense>;
}
