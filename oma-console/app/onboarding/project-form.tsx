/**
 * Takes what onboarding starts from: one link (a website or a GitHub repository), or, for a business without one, a few
 * words describing it. Keeps it when sending fails.
 */

"use client";

import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { useActionState, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent } from "react";

import { skipProjectSetup, submitProjectSetup, type ProjectSetupFormState } from "@/app/actions/project-setup";
import { Cushion, mascots } from "@/components/design-system";

const emptyState: ProjectSetupFormState = {};
const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i;
/** As the server decides: a link never has spaces, so text with them describes the business. */
const describes = (value: string) => /\s/.test(value.trim());
const descriptionMin = 12; // descriptionLimits.min in lib/server/project-setup.ts

/** The host the link points at, or the owner/project path for a GitHub repository. */
function domainOf(link: string) {
  const clean = link.trim().replace(hasScheme, "").replace(/^www\./i, "").replace(/\/+$/, "");
  return /^github\.com\//i.test(clean) ? clean : clean.split("/")[0];
}

export function ProjectForm({ initialLink, needsRetry }: { initialLink: string; needsRetry: boolean }) {
  const [state, action, pending] = useActionState(submitProjectSetup, emptyState);
  const [link, setLink] = useState(initialLink);
  const locked = pending || needsRetry || Boolean(state.saved);
  const value = needsRetry ? initialLink : link;
  const error = state.error ?? state.message;
  const trimmed = value.trim();
  const described = describes(value);
  const plausible = described ? [...trimmed].length >= descriptionMin : trimmed.length > 3 && trimmed.indexOf(".") > 0;
  // The arrow waits for something link-shaped or a sentence; the server still checks it properly.
  const ready = plausible || needsRetry;
  const start = useRef<HTMLButtonElement>(null);
  // The boat sails right as the link grows, then heads for the horizon once it's sent.
  const sail = Math.min(1, trimmed.length / 18);
  const boat = pending ? { x: 82, y: 62.5, scale: 0.34 } : { x: 8 + sail * 34, y: 86, scale: 1 };

  // Enter sends, as in a one-line field; Shift+Enter starts a new line in a longer description.
  function sendOnEnter(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.currentTarget.form?.requestSubmit();
  }

  // Enter and the arrow do nothing until there's a link; skipping submits the same form and always goes through.
  function holdUntilReady(event: FormEvent<HTMLFormElement>) {
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    if (!ready && (submitter === null || submitter === start.current)) event.preventDefault();
  }

  return (
    <form className="flow-start-form" action={action} aria-label="Start onboarding" aria-busy={pending} onSubmit={holdUntilReady}>
      <label htmlFor="project-link" className="sr-only">Website or GitHub link, or a few words about your business</label>
      <div className="flow-link" data-invalid={Boolean(state.error) || undefined} data-described={described || undefined}>
        {trimmed && !described && !hasScheme.test(value) && <span className="flow-link-scheme" aria-hidden="true">https://</span>}
        <textarea id="project-link" name="projectUrl" rows={1} autoComplete="off" autoCapitalize={described ? "sentences" : "none"}
          spellCheck={described} maxLength={2048} placeholder="yourbrand.com, or a few words about your business"
          autoFocus={!locked} readOnly={locked} value={value} onChange={(event) => setLink(event.target.value)} onKeyDown={sendOnEnter}
          aria-invalid={Boolean(state.error)} aria-describedby={error ? "project-link-error" : "project-link-hint"} />
        <Cushion ref={start} type="submit" size="round" tone={pending || ready ? "navy" : "idle"} disabled={pending}
          aria-disabled={!ready || undefined}
          aria-label={pending ? "Starting" : !ready ? "Start (enter a link or describe your business first)" : needsRetry || state.saved ? "Try again" : "Start"}>
          {pending ? <span className="ds-ring" aria-hidden="true" /> : <ArrowRight size={24} strokeWidth={2.6} aria-hidden="true" />}
        </Cushion>
      </div>
      <div className="flow-start-under">
        {error
          ? <p className="flow-start-error" id="project-link-error" role="alert">{error}</p>
          : <p className="flow-start-hint" id="project-link-hint" role={pending ? "status" : undefined}>
            {pending ? <><span className="ds-live" aria-hidden="true" />Casting off for <strong>{described ? "your business" : domainOf(value) || "your brand"}</strong>
              <Link href="/onboarding/progress" className="ds-quiet-link" data-tone="soft">Follow along</Link></>
              : needsRetry ? `Your ${described ? "description" : "link"} is saved. Press the arrow to send it to oma-agent again.`
              : described ? "No website yet? That’s fine. oma-agent looks for your public profiles from this."
              : "Public pages only. Nothing posts without your OK."}
          </p>}
        <span className="flow-start-key" aria-hidden="true">Press <kbd className="ds-kbd">Enter</kbd></span>
      </div>
      <button type="submit" className="ds-quiet-link flow-skip" formAction={skipProjectSetup} formNoValidate disabled={pending}>
        Skip for now, take me to the dashboard
      </button>
      <span className="flow-boat" aria-hidden="true"
        style={{ "--boat-x": `${boat.x}%`, "--boat-y": `${boat.y}%`, "--boat-scale": boat.scale } as CSSProperties}>
        <span className="flow-wake" /><span className="flow-wake" />
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className="ds-sway" src={mascots.boat.src ?? undefined} alt="" />
      </span>
    </form>
  );
}
