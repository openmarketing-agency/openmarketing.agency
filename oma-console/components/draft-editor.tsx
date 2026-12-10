/**
 * A draft's own editor: the post, comment or reply drawn the way its platform shows it, with every word clickable to
 * change in place, the checks it passes, and a chat with the agent that wrote it. Approve saves the reviewer's words
 * first when they changed any.
 */

"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useState, useTransition, type ReactNode } from "react";
import { ArrowLeft, Check, Pencil, RotateCcw, TriangleAlert } from "lucide-react";

import { updateCampaignPublicationAction } from "@/app/actions/workspace";
import { CampaignChatContext, type CampaignChat } from "@/components/campaign-chat-context";
import { NativePreview, PlatformMark, characterBudget, editsInPlace, titleBudget } from "@/components/native-preview";
import { linkPattern } from "@/components/native/parts";
import { PublicationEditor, canEditCopy } from "@/components/publication-editor";
import { approvalPath, approvalsPath, calendarItemPath, campaignPath, type EditorFrom } from "@/lib/console-links";
import { draftAboutPrefix } from "@/lib/draft-chat";
import { draftHeadline, draftShape, shapeLabel, shapeWord, type DraftShape } from "@/lib/draft-identity";
import { platformName } from "@/lib/publication-labels";
import type { CampaignPublication } from "@/lib/server/agent-publications";

const numbers = new Intl.NumberFormat("en");
const statusLabels: Partial<Record<string, string>> = {
  pending_approval: "Waiting for you", approved: "Approved", publishing: "Going out", published: "Went out", failed: "Didn’t go out",
};

/** Requests that suit what the draft is, to start the chat from. */
const suggestionsFor: Partial<Record<DraftShape, string[]>> = {
  comment: ["Make it shorter", "Make it more casual", "Leave out the link"],
  reply: ["Make it shorter", "Make it more casual", "Leave out the link"],
  message: ["Make it shorter", "Make it friendlier"],
  "review-reply": ["Make it warmer", "Make it shorter"],
  thread: ["Use fewer posts", "Make the first post punchier"],
  newsletter: ["Write a better subject line", "Make it shorter"],
  article: ["Tighten the intro", "Add a summary at the top"],
  video: ["Write a better title", "Shorten the description"],
};
const postSuggestions = ["Make it punchier", "Make it shorter", "End with a question"];

/** What clicking changes, for the hint above the draft. */
function hintFor(shape: DraftShape) {
  if (shape === "newsletter") return "Click any text in the email to change it";
  if (shape === "article") return "Click the title or the article to change it";
  if (shape === "video") return "Click the title or the description to change it";
  if (shape === "comment" || shape === "reply" || shape === "message" || shape === "review-reply") return "Click your reply to change it";
  return `Click any text in the ${shape === "thread" ? "thread" : "post"} to change it`;
}

/** The checks anyone can see from the words: the length the platform allows, and the links. */
function plainChecks(item: CampaignPublication) {
  const checks: { label: string; bad?: boolean }[] = [];
  const budget = characterBudget(item);
  if (budget) checks.push(budget.over
    ? { label: `${numbers.format(Math.max(...budget.parts) - budget.limit)} characters over the limit`, bad: true }
    : { label: `Under ${numbers.format(budget.limit)} characters` });
  const titles = titleBudget(item);
  if (titles?.over) checks.push({ label: `Title is ${titles.used - titles.limit} characters too long`, bad: true });
  if (item.platform !== "email" && item.platform !== "listmonk") {
    const links = item.content.text.match(linkPattern)?.length ?? 0;
    checks.push({ label: links === 0 ? "No links" : links === 1 ? "One link" : `${links} links` });
  }
  return checks;
}

export function DraftEditor({ campaign, item, from, author, chat }: {
  campaign: { id: string; name: string };
  item: CampaignPublication;
  /** Where the back button returns to. */
  from: EditorFrom | "overview";
  /** The agent that wrote the draft, by name and role. */
  author: { name: string; role: string };
  /** The draft's own chat thread with the campaign's agents. */
  chat: ReactNode;
}) {
  const router = useRouter();
  const [text, setText] = useState(item.content.text);
  const [title, setTitle] = useState(item.content.title ?? "");
  const [account, setAccount] = useState("");
  const [busy, start] = useTransition();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  // Approved here: the draft waits on nobody now, whatever the page still holds.
  const [done, setDone] = useState(false);
  // A listing or launch is changed field by field, in its own form.
  const [fields, setFields] = useState(false);
  // A new revision comes from the reviewer's own save or from the agents; the words on the page become it.
  const [seen, setSeen] = useState(item.revision);
  const [saving, setSaving] = useState(false);
  if (seen !== item.revision) {
    setSeen(item.revision);
    setText(item.content.text);
    setTitle(item.content.title ?? "");
    setFields(false);
    if (!saving) setNotice(`${author.name} wrote a new version.`);
    setSaving(false);
  }
  const accountId = useId();
  const shape = draftShape(item);
  const pending = item.status === "pending_approval" && !done;
  const editable = canEditCopy(item) && !done;
  const inPlace = editsInPlace(item);
  const dirty = text !== item.content.text || title !== (item.content.title ?? "");
  const shown = useMemo(() => ({ ...item, content: { ...item.content, text, ...(title || item.content.title ? { title } : {}) } }), [item, text, title]);
  const budget = characterBudget(shown);
  const titles = titleBudget(shown);
  const choosing = pending && item.accountChoice === "choose";
  // Once the draft is approved, Approvals opens on what waits next rather than on this draft.
  const back = from === "approvals" ? { href: done ? approvalsPath() : approvalPath(campaign.id, item.id), label: "Approvals" }
    : from === "calendar" ? { href: calendarItemPath(campaign.id, item.id), label: "Calendar" }
    : { href: campaignPath(campaign.id), label: "Overview" };

  // Leaving with changed words asks first, as any editor does.
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function run(operation: "approve" | "edit" | "edit-approve") {
    const form = new FormData();
    const sent: Record<string, string> = { operation, revision: String(item.revision), schedule_version: String(item.scheduleVersion), status: item.status,
      ...(operation !== "approve" && { text, ...(title || item.content.title ? { title } : {}) }), ...(choosing && account && { account_id: account }) };
    for (const [key, value] of Object.entries(sent)) form.set(key, value);
    setError("");
    setNotice("");
    if (operation !== "approve") setSaving(true);
    start(async () => {
      const outcome = await updateCampaignPublicationAction(campaign.id, item.id, {}, form)
        .catch(() => ({ error: "Couldn’t reach OMA. Try again.", message: undefined }));
      if (outcome.error) {
        setSaving(false);
        return setError(outcome.error);
      }
      if (operation === "edit") setNotice("Saved. Approve it when it reads right.");
      else {
        setDone(true);
        setNotice("Approved. The publisher takes it from here.");
      }
      router.refresh();
    });
  }

  // The chat names the draft only while it waits for approval: after that there is nothing left to change.
  const panel = useMemo<CampaignChat>(() => {
    const agent = author.role === "lead" ? "the team lead" : author.name;
    const why = item.rationale ? { title: `Why ${author.name} wrote it`, text: item.rationale, from: { name: author.name, role: author.role } } : undefined;
    return pending ? {
      crew: [author.role], expanded: false, toggleExpanded: () => undefined, fixed: true,
      heading: `Edit with ${agent}`, subheading: `Changes show up in the ${shapeWord(item)}`,
      about: { key: item.revision, label: draftHeadline(item), prefix: draftAboutPrefix(item) },
      intro: why ?? { title: `Ask ${agent} for changes`, text: "Say what should change. The new version shows up here and in Approvals." },
      suggestions: suggestionsFor[shape] ?? postSuggestions, placeholder: `Tell ${agent} what to change`,
    } : {
      crew: [author.role], expanded: false, toggleExpanded: () => undefined, fixed: true, heading: `Ask ${agent}`,
      intro: why ?? { title: `Ask ${agent}`, text: `Ask how the ${shapeWord(item)} did, or for the next one.` },
      placeholder: `Ask ${agent} about this ${shapeWord(item)}`,
    };
  }, [author.name, author.role, item, pending, shape]);

  const checks = plainChecks(shown);
  return (
    <div className="de">
      <nav className="de-crumbs" aria-label="Breadcrumb">
        <Link href="/dashboard">Campaigns</Link><span aria-hidden="true">/</span>
        <Link href={campaignPath(campaign.id)}>{campaign.name}</Link><span aria-hidden="true">/</span><span aria-current="page">Edit draft</span>
      </nav>
      <header className="de-head">
        <Link className="cb wh sm q-cush" href={back.href}><ArrowLeft size={15} strokeWidth={2.4} aria-hidden="true" />{back.label}</Link>
        <span className="de-logo"><PlatformMark platform={item.platform} size={26} /></span>
        <div className="de-title">
          <h1>{draftHeadline(item)} <span className="de-pill" data-status={item.status}>{statusLabels[item.status] ?? item.status}</span></h1>
          <p>{platformName(item.platform)} · {shapeLabel(item).toLowerCase()} · by {author.name}</p>
        </div>
        {pending && !fields && <div className="de-acts">
          {dirty && <button type="button" className="qb" disabled={busy}
            onClick={() => { setText(item.content.text); setTitle(item.content.title ?? ""); }}>
            <RotateCcw size={14} aria-hidden="true" />Undo changes</button>}
          {dirty && <button type="button" className="cb wh q-cush" disabled={busy || !text.trim()} onClick={() => run("edit")}>Save</button>}
          <button type="button" className="cb pri q-cush" disabled={busy || !text.trim() || (choosing && !account)}
            onClick={() => run(dirty ? "edit-approve" : "approve")}>
            <Check size={16} strokeWidth={2.8} aria-hidden="true" />{busy ? (dirty ? "Saving…" : "Approving…") : dirty ? "Save and approve" : "Approve"}</button>
        </div>}
      </header>
      <div className="de-main">
        {choosing && !fields && <p className="de-account">
          <label htmlFor={accountId}>Post from</label>
          <select className="ds-input" id={accountId} value={account} required disabled={busy} onChange={(event) => setAccount(event.target.value)}>
            <option value="" disabled>Choose a connected account</option>
            {item.accountOptions.map((option) => <option key={option.id} value={option.id}>
              {[option.displayName, option.handle && `@${option.handle.replace(/^@/, "")}`].filter(Boolean).join(" · ") || option.id}
            </option>)}
          </select>
        </p>}
        {error && <p className="ds-problem" role="alert">{error}</p>}
        {notice && <p className="flash" role="status"><Check size={18} strokeWidth={2.6} aria-hidden="true" />{notice}
          {done && <Link href={back.href}>Back to {back.label}</Link>}</p>}

        {editable && inPlace && <p className="de-hint"><Pencil size={13} strokeWidth={2.4} aria-hidden="true" />{hintFor(shape)}</p>}
        {editable && !inPlace && !fields && <button type="button" className="de-hint" disabled={busy} onClick={() => { setNotice(""); setFields(true); }}>
          <Pencil size={13} strokeWidth={2.4} aria-hidden="true" />Change the {shape === "launch" ? "launch" : "listing"}’s fields</button>}
        <div className="de-stage" data-shape={shape}>
          {fields
            ? <PublicationEditor key={item.revision} campaignId={campaign.id} item={item} update={updateCampaignPublicationAction}
              onSaved={(message) => { setSaving(true); setFields(false); setNotice(message); router.refresh(); }} onCancel={() => setFields(false)} />
            : <NativePreview item={shown} full edit={editable && inPlace ? { setText, setTitle } : undefined} />}
        </div>
        <div className="de-checks" aria-label="Checks">
          {budget && <span className="de-count" data-over={budget.over || undefined}>
            {shapeWord(item)[0].toUpperCase() + shapeWord(item).slice(1)} {numbers.format(budget.used)} / {numbers.format(budget.limit)}</span>}
          {titles && <span className="de-count" data-over={titles.over || undefined}>Title {titles.used} / {titles.limit}</span>}
          {checks.map(({ label, bad }) => <span className="nck" data-bad={bad || undefined} key={label}>
            {bad ? <TriangleAlert size={13} strokeWidth={2.6} aria-hidden="true" /> : <Check size={13} strokeWidth={3} aria-hidden="true" />}{label}</span>)}
          {!dirty && item.checks.map((check) => <span className="nck" key={check}><Check size={13} strokeWidth={3} aria-hidden="true" />{check}</span>)}
        </div>
      </div>
      <aside className="de-chat" aria-label={`Edit with ${author.name}`}>
        <CampaignChatContext.Provider value={panel}>{chat}</CampaignChatContext.Provider>
      </aside>
    </div>
  );
}
