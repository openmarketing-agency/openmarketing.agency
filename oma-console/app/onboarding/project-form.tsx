/** Takes the one link onboarding starts from, a website or a GitHub repository, and keeps it when sending fails. */

"use client";

import { ArrowRight, GitFork, Globe, LoaderCircle } from "lucide-react";
import { useActionState, useState } from "react";

import { skipProjectSetup, submitProjectSetup, type ProjectSetupFormState } from "@/app/actions/project-setup";

const emptyState: ProjectSetupFormState = {};

function isGitHub(value: string) {
  return /^(?:https?:\/\/)?(?:www\.)?github\.com(?:\/|$)/i.test(value.trim());
}

export function ProjectForm({ initialLink, needsRetry }: { initialLink: string; needsRetry: boolean }) {
  const [state, action, pending] = useActionState(submitProjectSetup, emptyState);
  const [link, setLink] = useState(initialLink);
  const locked = pending || needsRetry || Boolean(state.saved);
  const value = needsRetry ? initialLink : link;
  const error = state.error ?? state.message;
  const Icon = isGitHub(value) ? GitFork : Globe;

  return (
    <form className="flow-start-form flow-rise flow-rise-2" action={action} aria-label="Start onboarding" aria-busy={pending}>
      <label htmlFor="project-link" className="sr-only">Website or GitHub link</label>
      <div className="flow-link" data-invalid={Boolean(state.error) || undefined}>
        <Icon className="flow-link-icon" size={20} aria-hidden="true" key={Icon === GitFork ? "repository" : "website"} />
        <input id="project-link" name="projectUrl" inputMode="url" autoComplete="url" autoCapitalize="none"
          spellCheck={false} maxLength={2048} placeholder="yourbrand.com or github.com/owner/project" autoFocus={!locked}
          readOnly={locked} value={value} onChange={(event) => setLink(event.target.value)}
          aria-invalid={Boolean(state.error)} aria-describedby={error ? "project-link-error" : "project-link-hint"} />
        <button type="submit" className="flow-link-go" disabled={pending} aria-label={needsRetry || state.saved ? "Try again" : "Start"}>
          {pending ? <LoaderCircle className="flow-spin" size={20} aria-hidden="true" /> : <ArrowRight size={20} aria-hidden="true" />}
        </button>
      </div>
      {error
        ? <p className="flow-start-error" id="project-link-error" role="alert">{error}</p>
        : <p className="flow-start-hint" id="project-link-hint" role={pending ? "status" : undefined}>
          {pending ? "Handing your link to oma-agent…"
            : needsRetry ? "Your link is saved. Press the arrow to send it to oma-agent again."
            : "Takes about 15 minutes. Nothing is posted until you approve it."}
        </p>}
      <button type="submit" className="flow-skip" formAction={skipProjectSetup} formNoValidate disabled={pending}>
        Skip for now and go to the dashboard
      </button>
    </form>
  );
}
