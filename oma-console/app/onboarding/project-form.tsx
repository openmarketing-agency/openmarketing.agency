/**
 * Takes what onboarding starts from: one link (a website or a GitHub repository), or, for a business without one, a few
 * words describing it, plus any files about the business (a deck, a menu, a logo). Files are saved in the agent
 * workspace as soon as they're picked; they alone are enough to start. Keeps everything when sending fails.
 */

"use client";

import { ArrowRight, FileText, Paperclip, X } from "lucide-react";
import Link from "next/link";
import { useActionState, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent } from "react";

import { skipProjectSetup, submitProjectSetup, type ProjectSetupFormState } from "@/app/actions/project-setup";
import { Cushion, mascots } from "@/components/design-system";
import { fileSize, maxAttachmentBytes, uploadAttachment } from "@/lib/chat-attachments";

const emptyState: ProjectSetupFormState = {};
const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i;
/** As the server decides: a link never has spaces, so text with them describes the business. */
const describes = (value: string) => /\s/.test(value.trim());
const descriptionMin = 12; // descriptionLimits.min in lib/server/project-setup.ts
const maxFiles = 10; // maxProjectFiles in lib/server/project-setup.ts

/** A file given at onboarding, as the agent workspace saved it. */
export type OnboardingFile = { id: string; name: string; size: number; type: string };
type Upload = { key: string; name: string; size: number; status: "uploading" | "ready" | "failed"; error?: string; saved?: OnboardingFile };

/** The host the link points at, or the owner/project path for a GitHub repository. */
function domainOf(link: string) {
  const clean = link.trim().replace(hasScheme, "").replace(/^www\./i, "").replace(/\/+$/, "");
  return /^github\.com\//i.test(clean) ? clean : clean.split("/")[0];
}

export function ProjectForm({ initialLink, initialFiles = [], needsRetry }: {
  initialLink: string; initialFiles?: OnboardingFile[]; needsRetry: boolean;
}) {
  const [state, action, pending] = useActionState(submitProjectSetup, emptyState);
  const [link, setLink] = useState(initialLink);
  const [uploads, setUploads] = useState<Upload[]>(() => initialFiles.map((saved) => ({
    key: saved.id, name: saved.name, size: saved.size, status: "ready", saved })));
  const fileInput = useRef<HTMLInputElement>(null);
  const locked = pending || needsRetry || Boolean(state.saved);
  const value = needsRetry ? initialLink : link;
  const error = state.error ?? state.message;
  const trimmed = value.trim();
  const described = describes(value);
  const files = uploads.flatMap(({ status, saved }) => status === "ready" && saved ? [saved] : []);
  const uploading = uploads.some(({ status }) => status === "uploading");
  const plausible = !trimmed ? files.length > 0
    : described ? [...trimmed].length >= descriptionMin : trimmed.length > 3 && trimmed.indexOf(".") > 0;
  // The arrow waits for something link-shaped, a sentence or a file; the server still checks it properly.
  const ready = (plausible && !uploading) || needsRetry;
  const start = useRef<HTMLButtonElement>(null);
  // The boat sails right as the link grows, then heads for the horizon once it's sent.
  const sail = Math.min(1, (trimmed.length + files.length * 6) / 18);
  const boat = pending ? { x: 82, y: 62.5, scale: 0.34 } : { x: 8 + sail * 34, y: 86, scale: 1 };
  const business = described || (!trimmed && files.length > 0);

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

  function attach(list: FileList | File[]) {
    if (locked) return;
    for (const file of [...list].slice(0, Math.max(0, maxFiles - uploads.length))) {
      const key = crypto.randomUUID();
      const tooBig = file.size > maxAttachmentBytes;
      setUploads((current) => [...current, { key, name: file.name, size: file.size, status: tooBig ? "failed" : "uploading",
        error: tooBig ? `Larger than ${fileSize(maxAttachmentBytes)}` : undefined }]);
      if (tooBig) continue;
      uploadAttachment(file, "/api/onboarding/files").then(
        (saved) => setUploads((current) => current.map((item) => item.key !== key ? item : saved.id
          ? { ...item, status: "ready", saved: { id: saved.id, name: saved.name, size: saved.size, type: saved.type } }
          : { ...item, status: "failed", error: "Update oma-agent to attach files" })),
        (failure: unknown) => setUploads((current) => current.map((item) => item.key === key
          ? { ...item, status: "failed", error: failure instanceof Error ? failure.message : "Couldn’t attach this file." } : item)),
      );
    }
  }

  return (
    <form className="flow-start-form" action={action} aria-label="Start onboarding" aria-busy={pending} onSubmit={holdUntilReady}
      onDragOver={(event) => { if (!locked && event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
      onDrop={(event) => {
        if (locked || !event.dataTransfer.files.length) return;
        event.preventDefault();
        attach(event.dataTransfer.files);
      }}>
      <label htmlFor="project-link" className="sr-only">Website or GitHub link, or a few words about your business</label>
      <input type="hidden" name="files" value={JSON.stringify(files)} />
      <input ref={fileInput} type="file" multiple hidden tabIndex={-1} onChange={(event) => {
        if (event.target.files) attach(event.target.files);
        event.target.value = "";
      }} />
      <div className="flow-link" data-invalid={Boolean(state.error) || undefined} data-described={described || undefined}>
        {trimmed && !described && !hasScheme.test(value) && <span className="flow-link-scheme" aria-hidden="true">https://</span>}
        <textarea id="project-link" name="projectUrl" rows={1} autoComplete="off" autoCapitalize={described ? "sentences" : "none"}
          spellCheck={described} maxLength={2048} placeholder="yourbrand.com, or a few words about your business"
          autoFocus={!locked} readOnly={locked} value={value} onChange={(event) => setLink(event.target.value)} onKeyDown={sendOnEnter}
          onPaste={(event) => {
            if (!event.clipboardData.files.length) return;
            event.preventDefault();
            attach(event.clipboardData.files);
          }}
          aria-invalid={Boolean(state.error)} aria-describedby={error ? "project-link-error" : "project-link-hint"} />
        <button type="button" className="flow-attach" aria-label="Attach files about your business" title="Attach files"
          disabled={locked || uploads.length >= maxFiles} onClick={() => fileInput.current?.click()}>
          <Paperclip size={20} strokeWidth={2.2} aria-hidden="true" />
        </button>
        <Cushion ref={start} type="submit" size="round" tone={pending || ready ? "navy" : "idle"} disabled={pending}
          aria-disabled={!ready || undefined}
          aria-label={pending ? "Starting" : uploading ? "Start (wait for your files to attach)"
            : !ready ? "Start (enter a link, describe your business or attach files first)" : needsRetry || state.saved ? "Try again" : "Start"}>
          {pending ? <span className="ds-ring" aria-hidden="true" /> : <ArrowRight size={24} strokeWidth={2.6} aria-hidden="true" />}
        </Cushion>
      </div>
      {uploads.length > 0 && <ul className="flow-files" aria-label="Attached files">
        {uploads.map(({ key, name, size, status, error: problem }) => <li key={key} data-status={status}>
          <FileText size={14} aria-hidden="true" />
          <span>{name}</span>
          <em role={status === "failed" ? "alert" : undefined}>{status === "uploading" ? "Attaching…" : status === "failed" ? problem : fileSize(size)}</em>
          {!locked && <button type="button" aria-label={`Remove ${name}`}
            onClick={() => setUploads((current) => current.filter((item) => item.key !== key))}><X size={13} aria-hidden="true" /></button>}
        </li>)}
      </ul>}
      <div className="flow-start-under">
        {error
          ? <p className="flow-start-error" id="project-link-error" role="alert">{error}</p>
          : <p className="flow-start-hint" id="project-link-hint" role={pending ? "status" : undefined}>
            {pending ? <><span className="ds-live" aria-hidden="true" />Casting off for <strong>{business ? "your business" : domainOf(value) || "your brand"}</strong>
              <Link href="/onboarding/progress" className="ds-quiet-link" data-tone="soft">Follow along</Link></>
              : needsRetry ? "Your details are saved. Press the arrow to send them to oma-agent again."
              : !trimmed && files.length ? "oma-agent reads your files and looks for your public pages from them."
              : described ? "No website yet? That’s fine. oma-agent looks for your public profiles from this."
              : "Public pages only. Nothing posts without your OK. Attach a deck or menu too, if you have one."}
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
