"use client";

/** Shows readable Markdown while the workspace agent prepares a saved OpenUI layout. */

import { Renderer } from "@openuidev/react-lang";
import { BookOpen, LoaderCircle, PanelsTopLeft, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { DocumentReader } from "@/components/document-reader";
import { DocumentCoverTitle, documentLibrary } from "@/lib/document-library";
import type { DocumentRetryHint, DocumentTarget } from "@/lib/document-target";
import type { DocumentLayout, DocumentLayoutState } from "@/lib/server/document-layout";
import { parseWorkspaceDocument } from "@/lib/workspace-document";
import { Cushion } from "@/components/design-system";

type StreamEvent =
  | { type: "delta"; text: string }
  | { type: "read"; path: string }
  | { type: "retry"; message: string }
  | { type: "saved"; layout: DocumentLayout }
  | { type: "error"; message: string; status?: number; retryHint?: DocumentRetryHint };

/** A document is ready to render only after the server has validated and saved the entire program. */
async function readEvents(response: Response, onEvent: (event: StreamEvent) => void) {
  if (!response.body) throw new Error("The design response was empty. Try again.");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffered = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffered += value;
      const lines = buffered.split("\n");
      buffered = lines.pop() ?? "";
      for (const line of lines) if (line.trim()) onEvent(JSON.parse(line) as StreamEvent);
    }
    if (buffered.trim()) onEvent(JSON.parse(buffered) as StreamEvent);
  } finally {
    reader.releaseLock();
  }
}

async function checkResponse(response: Response) {
  if (response.ok) return;
  const result = await response.json().catch(() => ({}));
  throw new Error(result.error ?? "Couldn’t open the design. Try again.");
}

type DocumentProps = {
  target: DocumentTarget;
  markdown: string;
  contentHash?: string;
  name?: string;
  empty: string;
  heading?: ReactNode;
  layout?: DocumentLayout;
  generating?: boolean;
};

export function DesignedDocument(props: DocumentProps) {
  const { target, contentHash, markdown } = props;
  if (!markdown.trim()) {
    return <>{props.heading}<p className="doc-empty">{props.empty}</p></>;
  }
  // A navigation or source edit should never receive the preceding document's in-flight response.
  const key = [target.kind, target.id, target.documentId, contentHash ?? markdown].join("/");
  return <DocumentPage key={key} {...props} />;
}

type RequestMode = "reuse" | "regenerate" | "retry" | "watch";

/** Opens a saved design, or asks the agent for one, and keeps its progress; shared by documents and the campaign plan. */
export function useDocumentDesign({ target: { kind, id, documentId }, contentHash, layout: initial, generating }: Pick<DocumentProps, "target" | "contentHash" | "layout" | "generating">) {
  const [layout, setLayout] = useState(initial);
  const [request, setRequest] = useState<RequestMode | null>(
    generating ? "watch" : !initial ? "reuse" : null
  );
  const [progress, setProgress] = useState("");
  const [failure, setFailure] = useState<{ message: string; retryHint?: DocumentRetryHint }>();
  const retryHint = failure?.retryHint ?? "fresh";
  const previousTime = layout?.generatedAt;

  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    const { signal } = controller;
    const target = { kind, id, ...(documentId && { documentId }), ...(contentHash && { contentHash }) };
    let timer: ReturnType<typeof setTimeout>;
    let queueDeadline = 0;
    let retryDelay = 2000;

    function accept(saved: DocumentLayout) {
      if (signal.aborted) return;
      setLayout(saved);
      setFailure(undefined);
      setRequest(null);
    }

    function fail(cause: unknown, hint?: DocumentRetryHint) {
      if (signal.aborted) return;
      setFailure({ message: cause instanceof Error ? cause.message : "Couldn’t design this page. Try again.", retryHint: hint });
      setRequest(null);
    }

    async function watch() {
      try {
        const url = "/api/workspace/layouts?" + new URLSearchParams(target);
        const response = await fetch(url, { cache: "no-store", signal });
        await checkResponse(response);
        const state: DocumentLayoutState = await response.json();
        if (signal.aborted) return;
        if (state.generating) timer = setTimeout(watch, 3000);
        else if (state.layout && state.layout.generatedAt !== previousTime) accept(state.layout);
        else throw new Error("The other design request finished without saving a new layout.");
      } catch (cause) {
        fail(cause);
      }
    }

    async function generate() {
      let rejectedHint: DocumentRetryHint | undefined;
      try {
        const response = await fetch("/api/workspace/layouts", {
          method: "POST", cache: "no-store", signal, headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...target, reuseExisting: request === "reuse", ...(request === "retry" && { retryHint }) }),
        });
        await checkResponse(response);
        let saved: DocumentLayout | undefined;
        let busy: 409 | 429 | undefined;
        await readEvents(response, (event) => {
          if (signal.aborted) return;
          if (event.type === "saved") saved = event.layout;
          if (event.type === "error") {
            if (event.status === 409 || event.status === 429) busy = event.status;
            else {
              rejectedHint = event.retryHint;
              throw new Error(event.message);
            }
          }
          if (event.type === "retry") setProgress("The agent is correcting its draft (attempt 2 of 2)…");
          if (event.type === "read") {
            queueDeadline = 0;
            setProgress(`Reading brand files: ${event.path}…`);
          }
          if (event.type === "delta" && queueDeadline) {
            queueDeadline = 0;
            setProgress("");
          }
        });
        if (signal.aborted) return;
        if (saved) accept(saved);
        else if (busy === 409) {
          setProgress("");
          setRequest("watch");
        } else if (busy === 429) {
          // The agent can design one document at a time. Another document has no lease for this page to watch.
          if (!queueDeadline) queueDeadline = Date.now() + 90_000;
          const remaining = queueDeadline - Date.now();
          if (remaining <= 0) throw new Error("The design agent is still busy. Try again in a moment.");
          setProgress("Waiting for the design agent…");
          timer = setTimeout(generate, Math.min(remaining, retryDelay));
          retryDelay = Math.min(retryDelay * 2, 12_000);
        } else throw new Error("The connection closed before the design was saved. Try again.");
      } catch (cause) {
        fail(cause, rejectedHint);
      }
    }

    // Strict Mode replays mount effects. Schedule the start so its cleanup cancels the first request before it is sent.
    timer = setTimeout(request === "watch" ? watch : generate, 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [kind, id, documentId, contentHash, request, retryHint, previousTime]);

  function start(mode: RequestMode) {
    setProgress("");
    setRequest(mode);
  }

  const status = progress || (request === "retry" ? "Retrying visual layout…" : layout ? "Redesigning layout…" : "Preparing visual layout…");
  const renderFailed = () => setFailure({ message: "The saved design couldn’t be displayed." });
  return { layout, request, status, error: failure?.message ?? "", renderFailed, start };
}

function OpenUIPage({ source, onFailure }: { source: string; onFailure: () => void }) {
  return <div className="openui-document">
    <Renderer response={source} library={documentLibrary} isStreaming={false} publishObservability={false}
      onError={(errors) => { if (errors.some(({ severity }) => severity !== "warning")) onFailure(); }} />
  </div>;
}

function MarkdownPage({ markdown, name }: Pick<DocumentProps, "markdown" | "name">) {
  const document = useMemo(() => parseWorkspaceDocument(markdown), [markdown]);
  return <DocumentReader document={document} name={name} />;
}

/** Keeps the same reader mounted from the first paint through generation errors and retries. */
export function DocumentDesignFallback({ markdown, name, error, retry, pending }: Pick<DocumentProps, "markdown" | "name"> & {
  error: string; retry: () => void; pending: boolean;
}) {
  return <>
    {error && !pending && <div className="document-design-error">
      <div role="alert">
        <strong>Showing the saved document</strong>
        <p>{error}</p>
      </div>
      <Cushion size="xs" type="button" onClick={retry}>
        <RefreshCw size={14} aria-hidden="true" />Retry design
      </Cushion>
    </div>}
    <MarkdownPage markdown={markdown} name={name} />
  </>;
}

function DocumentPage(props: DocumentProps) {
  const { heading, markdown, name } = props;
  const research = props.target.kind === "research";
  const [reading, setReading] = useState(false);
  const { layout, request, status, error, renderFailed, start } = useDocumentDesign(props);
  const showDesign = layout && !reading && !error;
  const allowResearchView = research && layout && !error;

  return (
    <div className="designed-document" data-kind={props.target.kind}>
      {(heading || request || allowResearchView || showDesign) && <div className="designed-document-bar">
        {heading}
        {allowResearchView && <div className="designed-document-toggle" role="group" aria-label="Document view">
          <button type="button" aria-pressed={!reading} onClick={() => setReading(false)}>
            <PanelsTopLeft size={15} aria-hidden="true" />Visual
          </button>
          <button type="button" aria-pressed={reading} onClick={() => setReading(true)}>
            <BookOpen size={15} aria-hidden="true" />Reader
          </button>
        </div>}
        {(request || (layout && layout !== props.layout && !error)) && <span className={request ? "designed-document-progress" : "sr-only"} role="status">
          {request ? <><LoaderCircle size={15} aria-hidden="true" />{status}</> : "Visual layout ready."}
        </span>}
        {showDesign && <Cushion size="xs" type="button" className="document-redesign"
          disabled={!!request} onClick={() => start("regenerate")}>
          <RefreshCw size={14} aria-hidden="true" />Redesign
        </Cushion>}
      </div>}
      {showDesign
        ? <DocumentCoverTitle value={name}>
          <OpenUIPage source={layout.source} onFailure={renderFailed} />
        </DocumentCoverTitle>
        : <DocumentDesignFallback markdown={markdown} name={name} error={error} pending={!!request}
          retry={() => start("retry")} />}
      {research && layout && !error && <DocumentGenerationDetails layout={layout} />}
    </div>
  );
}

/** Shows the saved prompts and OpenUI source behind a designed page, as the analytics dashboard does. */
function DocumentGenerationDetails({ layout }: { layout: DocumentLayout }) {
  return (
    <details className="document-generation">
      <summary>Generation details</summary>
      <div className="document-generation-body">
        <p>The default agent saved this layout on <time dateTime={new Date(layout.generatedAt).toISOString()}>{new Date(layout.generatedAt).toISOString().slice(0, 10)}</time>.</p>
        {layout.generation ? <>
          <GenerationText label="System prompt" text={layout.generation.systemPrompt} />
          <GenerationText label="User message" text={layout.generation.userMessage}>The user message is unavailable for this oma-agent version.</GenerationText>
        </> : <p>Prompts were unavailable when this page was designed. Redesign to capture them.</p>}
        <GenerationText label="Agent-generated OpenUI source" text={layout.source} />
      </div>
    </details>
  );
}

function GenerationText({ label, text, children }: { label: string; text?: string; children?: string }) {
  return (
    <details>
      <summary>{label}</summary>
      {text ? <pre tabIndex={0} role="region" aria-label={label}><code>{text}</code></pre> : <p>{children}</p>}
    </details>
  );
}
