/** Account access over the harbour: one clay card with the form, and what the workspace is for beneath it. */

import { ArrowRight, Bot, ClipboardCheck, Megaphone } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { Brand } from "@/components/brand";
import { Scene } from "@/components/design-system";
import "./auth-layout.css";

const workflow = [
  { label: "Plan campaigns", detail: "Organize goals, tasks, and tools.", icon: Megaphone, tone: "peach" },
  { label: "Work with agents", detail: "Follow progress and give guidance.", icon: Bot, tone: "sky" },
  { label: "Review approvals", detail: "Check publications before they go live.", icon: ClipboardCheck, tone: "mint" },
] as const;

export function AuthLayout({ register = false, children }: { register?: boolean; children: ReactNode }) {
  return (
    <Scene scene="harbour" className="auth-scene">
      <header className="auth-bar"><Brand href="/" /></header>
      <main className="auth-main" id="main-content" tabIndex={-1}>
        <div className="auth-card ds-rise">
          <h1 id="auth-heading">{register ? "Create your account" : "Sign in"}</h1>
          <p className="auth-lead">{register ? "Set up the account for this OMA installation." : "Open your workspace to manage campaigns, tools, and approvals."}</p>
          {children}
          <p className="auth-switch">
            {register ? "Already have an account?" : "New to OMA?"}
            <Link href={register ? "/login" : "/register"}>
              {register ? "Sign in" : "Create an account"} <ArrowRight size={15} strokeWidth={2.6} aria-hidden="true" />
            </Link>
          </p>
        </div>
        <ol className="auth-workflow" aria-label="Campaign workflow">
          {workflow.map(({ label, detail, icon: Icon, tone }) => (
            <li key={label}>
              <span className="auth-workflow-icon" data-clay={tone}><Icon size={17} strokeWidth={2.4} aria-hidden="true" /></span>
              <div><strong>{label}</strong><span>{detail}</span></div>
            </li>
          ))}
        </ol>
      </main>
    </Scene>
  );
}

/** A standalone page's one message, on the same harbour as sign-in. */
export function EntryCard({ children }: { children: ReactNode }) {
  return (
    <Scene scene="harbour" className="auth-scene">
      <header className="auth-bar"><Brand href="/" /></header>
      <main className="auth-main" id="main-content" tabIndex={-1}><div className="auth-card ds-rise">{children}</div></main>
    </Scene>
  );
}
