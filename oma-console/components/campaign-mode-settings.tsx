/** Lets an owner choose how much a campaign's agents publish without them, and syncs the change. */

"use client";

import { useActionState, useState } from "react";
import { saveCampaignModeAction } from "@/app/actions/workspace";
import { Cushion } from "@/components/design-system";
import type { CampaignConfiguration, CampaignMode } from "@/lib/server/agent-workspace";

const options: Record<CampaignMode, { label: string; description: string }> = {
  approve: { label: "Approve", description: "Agents draft publications and you review each one before it is queued." },
  control: { label: "Control", description: "Only publications you explicitly approve run. Scheduled work is paused." },
  yolo: { label: "Yolo", description: "Automation runs and new publication drafts are approved automatically." },
};

export function CampaignModeSettings({ campaignId, configuration, installed, running = false }: {
  campaignId: string;
  configuration: CampaignConfiguration;
  installed: boolean;
  /** A running campaign pauses briefly while a change syncs. */
  running?: boolean;
}) {
  const saved = configuration.mode ?? "approve";
  const savedReplies = configuration.replies ?? "approve";
  const savedCaptchas = configuration.captchas ?? "ask";
  const [mode, setMode] = useState(saved);
  const [replies, setReplies] = useState(savedReplies);
  const [captchas, setCaptchas] = useState(savedCaptchas);
  const [editing, setEditing] = useState(false);
  const [result, action, pending] = useActionState(saveCampaignModeAction.bind(null, campaignId), {});
  const captchasChanged = captchas !== savedCaptchas;
  const changed = mode !== saved || (mode === "approve" && replies !== savedReplies) || captchasChanged;
  const autoReplies = saved === "approve" && savedReplies === "auto";

  return (
    <section className="set-section" aria-labelledby="set-mode">
      <div className="set-head"><h2 id="set-mode" className="cmp-h2">Publishing</h2></div>
      <ul className="set-list">
        <li className="set-tool">
          <div className="set-row">
            <span className="set-text">
              <strong>{options[saved].label}</strong>
              <span>{options[saved].description}{autoReplies && " Replies go out without review."}
                {savedCaptchas === "skip" && " CAPTCHAs OMA can't clear wait until the other listings are done."}</span>
            </span>
            <Cushion type="button" tone="white" className="set-go" aria-expanded={editing} aria-controls="campaign-mode-form"
              onClick={() => { setEditing(!editing); setMode(saved); setReplies(savedReplies); setCaptchas(savedCaptchas); }}>
              {editing ? "Close" : "Change"}
            </Cushion>
          </div>
          {editing && <form action={action} className="set-form" id="campaign-mode-form">
            <input type="hidden" name="revision" value={configuration.revision} />
            <input type="hidden" name="savedCaptchas" value={savedCaptchas} />
            <fieldset className="set-modes" disabled={pending}>
              <legend className="sr-only">Mode</legend>
              {(Object.entries(options) as [CampaignMode, typeof options[CampaignMode]][]).map(([value, option]) => (
                <label key={value} className="set-mode" data-mode={value}>
                  <input type="radio" name="mode" value={value} checked={mode === value} onChange={() => setMode(value)} />
                  <span className="set-radio" aria-hidden="true" />
                  <span className="set-text">
                    <strong>{option.label}{value === saved && <span className="set-current">Current</span>}</strong>
                    <span>{option.description}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            {mode === "approve" && <label className="set-check">
              <input type="checkbox" name="replies" value="auto" checked={replies === "auto"} disabled={pending}
                onChange={(event) => setReplies(event.target.checked ? "auto" : "approve")} />
              <span className="set-text">
                <strong>Send replies without review</strong>
                <span>Replies to comments, mentions and threads go out as soon as they are written. Posts still wait for you.</span>
              </span>
            </label>}
            <label className="set-check">
              <input type="checkbox" name="captchas" value="ask" checked={captchas === "ask"} disabled={pending}
                onChange={(event) => setCaptchas(event.target.checked ? "ask" : "skip")} />
              <span className="set-text">
                <strong>Show me CAPTCHAs OMA can’t clear</strong>
                <span>When OMA can’t get past a CAPTCHA itself, its browser tab opens in Approvals. Clear it there and the launch or listing carries on. Off: those wait until every other listing is done, then OMA asks once.</span>
              </span>
            </label>
            {mode === "yolo" && changed && <p className="cmp-warning">New drafts will publish without anyone reviewing them.</p>}
            {running && changed && <p className="set-fine" role="note">Saving briefly pauses the campaign. It resumes once the agents have synced.</p>}
            <div className="set-form-actions">
              <p className="set-fine" role="status">
                {result.error ? <span className="cmp-problem" role="alert">{result.error}</span>
                  : pending ? "Saving and syncing…"
                  : changed ? (mode !== saved ? `Switch from ${options[saved].label} to ${options[mode].label}.`
                    : captchasChanged ? (captchas === "ask" ? "Show CAPTCHAs in Approvals." : "Leave CAPTCHAs for the end.")
                    : replies === "auto" ? "Send replies without review." : "Review each reply again.")
                  : result.saved ? (installed ? "Mode synced." : "Mode saved for first start.") : ""}
              </p>
              <Cushion type="submit" tone="navy" disabled={pending || (!changed && !result.error)}>
                {pending ? "Saving…" : "Save mode"}
              </Cushion>
            </div>
          </form>}
          {!editing && result.saved && !result.error && <p className="set-saved" role="status">{installed ? "Mode synced." : "Mode saved for first start."}</p>}
        </li>
      </ul>
    </section>
  );
}
