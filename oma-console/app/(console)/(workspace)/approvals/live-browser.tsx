/** Shows the publisher's open tab while it waits for a person, and passes the person's clicks and typing to it. */

"use client";

import { useActionState, useCallback, useEffect, useId, useState, type FormEvent, type MouseEvent } from "react";
import { updateCampaignPublicationAction } from "@/app/actions/workspace";
import type { LiveBrowserAction, LiveBrowserPicture } from "@/lib/server/agent-live-browser";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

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
    {problem && !finished && <p role="alert" className="form-error">{problem}</p>}
    {!finished && <div className="live-browser-controls">
      <form onSubmit={type}>
        <label htmlFor={textId}>Type into the page</label>
        <Input id={textId} value={text} maxLength={500} onChange={(event) => setText(event.target.value)} disabled={sending} />
        <Button type="submit" variant="outline" disabled={sending || !text}>Type</Button>
      </form>
      {(["Enter", "Tab", "Backspace"] as const).map((key) =>
        <Button key={key} type="button" variant="outline" disabled={sending} onClick={() => send({ type: "key", key })}>{key}</Button>)}
      <Button type="button" variant="outline" disabled={sending} onClick={() => send({ type: "scroll", dy: -400 })}>Scroll up</Button>
      <Button type="button" variant="outline" disabled={sending} onClick={() => send({ type: "scroll", dy: 400 })}>Scroll down</Button>
    </div>}
    <form action={action}>
      <input type="hidden" name="operation" value="person-done" />
      <input type="hidden" name="revision" value={revision} />
      <Button type="submit" disabled={pending || finished}>Done</Button>
    </form>
    {result.error && <p role="alert" className="form-error">{result.error}</p>}
    {result.message && <p role="status">{result.message}</p>}
  </section>;
}

/** Lets the publisher browse with the operator's Chrome sign-ins, so most bot checks pass without a puzzle. */
export function ChromeSignIns({ campaignId }: { campaignId: string }) {
  const path = `/api/campaigns/${campaignId}/directory-browser`;
  const [enabled, setEnabled] = useState<boolean>();
  const [problem, setProblem] = useState("");
  const [saving, setSaving] = useState(false);
  const id = useId();

  useEffect(() => {
    let current = true;
    fetch(path, { cache: "no-store" }).then((response) => response.json().then((body) => {
      if (!current) return;
      if (response.ok) setEnabled(body.realBrowser);
      else setProblem(body.error ?? "Couldn’t read the browser setting.");
    })).catch(() => current && setProblem("Couldn’t read the browser setting."));
    return () => { current = false; };
  }, [path]);

  async function change(next: boolean) {
    if (next && !window.confirm("The publisher will browse in a visible copy of your Chrome profile, with your "
      + "sign-ins and cookies, for this campaign's directory listings. Turning it off deletes the copy. Continue?")) return;
    setSaving(true);
    try {
      const response = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ realBrowser: next }) });
      const body = await response.json();
      if (response.ok) { setEnabled(body.realBrowser); setProblem(""); }
      else setProblem(body.error ?? "Couldn’t change the browser setting.");
    } catch {
      setProblem("Couldn’t change the browser setting.");
    } finally {
      setSaving(false);
    }
  }

  if (enabled === undefined && !problem) return null;
  return <p className="chrome-sign-ins">
    <input id={id} type="checkbox" checked={!!enabled} disabled={saving || enabled === undefined}
      onChange={(event) => void change(event.target.checked)} />{" "}
    <label htmlFor={id}>Use my Chrome sign-ins</label>
    <span> Most CAPTCHAs pass without a puzzle in your own browser, and &ldquo;Sign in with Google&rdquo; works.
      It applies to the next listing the publisher starts.</span>
    {problem && <span role="alert" className="form-error"> {problem}</span>}
  </p>;
}
