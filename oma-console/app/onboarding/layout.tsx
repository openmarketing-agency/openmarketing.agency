/** Keeps the brand bar in place while the three setup screens change beneath it. */

import type { ReactNode } from "react";

import { logoutAction } from "@/app/actions/auth";
import { Brand } from "@/components/brand";
import { Button } from "@/components/ui/button";
import "./flow.css";

export default function OnboardingLayout({ children }: { children: ReactNode }) {
  return (
    <div className="workspace-entry flow-entry">
      <header className="workspace-entry-bar">
        <Brand href="/dashboard" />
        <form action={logoutAction}>
          <Button type="submit" variant="ghost">Sign out</Button>
        </form>
      </header>
      {children}
    </div>
  );
}
