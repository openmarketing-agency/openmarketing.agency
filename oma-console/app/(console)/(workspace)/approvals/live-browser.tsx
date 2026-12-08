/** Shows the publisher's open tab while it waits for a person, and passes the person's clicks and typing to it. */

"use client";

import { useActionState, useCallback, useEffect, useId, useState, type FormEvent, type MouseEvent } from "react";
import { updateCampaignPublicationAction } from "@/app/actions/workspace";
import type { LiveBrowserAction, LiveBrowserPicture } from "@/lib/server/agent-live-browser";
import { Cushion } from "@/components/design-system";

const REFRESH_MS = 1500;

export function LiveBrowser({ campaignId, publicationId, revision, reason, url }: {
  campaignId: string;
  publicationId: string;
  revision: number;
  reason: string;
  url: string;
}) {
  const path = `/api/campaigns/${campaignId}/publications/${publicationId}/browser`;
  const [picture, setPicture] = useState<LiveBrowserPicture>();
  const [problem, setProblem] = useState("");
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [result, action, pending] = useActionState(
    updateCampaignPublicationAction.bind(null, campaignId, publicationId), {},
  );
  const textId = useId();
  const finished = !!result.message;

  const show = useCallback(async (response: Response) => {
    const body = await response.json().catch(() => ({ error: "Couldn’t reach the publisher’s browser." }));
    if (!response.ok) {
      setProblem(body.error ?? "Couldn’t reach the publisher’s browser.");
      return;
    }
    setProblem("");
    setPicture(body as LiveBrowserPicture);
  }, []);

  useEffect(() => {
    if (finished) return;
    let stopped = false;
    async function refresh() {
      if (stopped || document.hidden) return;
      try {
        await show(await fetch(path, { cache: "no-store" }));
      } catch {
        setProblem("Couldn’t reach the publisher’s browser.");
      }
    }
    void refresh();
    const timer = window.setInterval(refresh, REFRESH_MS);
    return () => { stopped = true; window.clearInterval(timer); };
  }, [path, finished, show]);

  async function send(step: LiveBrowserAction) {
    setSending(true);
    try {
      await show(await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(step) }));
    } catch {
      setProblem("Couldn’t reach the publisher’s browser.");
    } finally {
      setSending(false);
    }
  }

  function click(event: MouseEvent<HTMLImageElement>) {
    if (!picture || sending) return;
    const box = event.currentTarget.getBoundingClientRect();
    void send({ type: "click", x: (event.clientX - box.left) * picture.width / box.width,
      y: (event.clientY - box.top) * picture.height / box.height });
  }

  function type(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!text) return;
    void send({ type: "text", text });
    setText("");
  }

  return <section className="live-browser" aria-label="Publisher browser">
    <p role="status"><strong>Needs you:</strong> {reason}</p>
    <p className="live-browser-hint">This is the publisher&rsquo;s tab on {url}. Click in the picture as you would on
      the page. When the check is done, press Done and the publisher carries on from there.</p>
    {/* eslint-disable-next-line @next/next/no-img-element -- a live screenshot data URL; nothing to optimise. */}
    {picture && !finished && <img src={picture.image} alt={`The publisher’s browser at ${picture.url}`}
      width={picture.width} height={picture.height} onClick={click} data-busy={sending || undefined} />}
    {!picture && !problem && !finished && <p>Loading the browser…</p>}
    {problem && !finished && <p role="alert" className="ds-problem">{problem}</p>}
    {!finished && <div className="live-browser-controls">
      <form onSubmit={type}>
        <label htmlFor={textId}>Type into the page</label>
        <input className="ds-input" id={textId} value={text} maxLength={500} onChange={(event) => setText(event.target.value)} disabled={sending} />
        <Cushion size="control" type="submit" disabled={sending || !text}>Type</Cushion>
      </form>
      {(["Enter", "Tab", "Backspace"] as const).map((key) =>
        <Cushion size="control" key={key} type="button" disabled={sending} onClick={() => send({ type: "key", key })}>{key}</Cushion>)}
      <Cushion size="control" type="button" disabled={sending} onClick={() => send({ type: "scroll", dy: -400 })}>Scroll up</Cushion>
      <Cushion size="control" type="button" disabled={sending} onClick={() => send({ type: "scroll", dy: 400 })}>Scroll down</Cushion>
    </div>}
    <form action={action}>
      <input type="hidden" name="operation" value="person-done" />
      <input type="hidden" name="revision" value={revision} />
      <Cushion tone="navy" size="control" type="submit" disabled={pending || finished}>Done</Cushion>
    </form>
    {result.error && <p role="alert" className="ds-problem">{result.error}</p>}
    {result.message && <p role="status">{result.message}</p>}
  </section>;
}
