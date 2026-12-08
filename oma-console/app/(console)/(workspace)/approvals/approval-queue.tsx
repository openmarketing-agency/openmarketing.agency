/** Lists campaign publication previews beside a pinned review pane for the selected post. */

"use client";

import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowUpRight, ChevronLeft, ChevronRight, FileText, Mail, MessageSquare, Pencil } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { updateCampaignPublicationAction } from "@/app/actions/workspace";
import { PublicationEditor } from "@/components/publication-editor";
import { approvalPath, approvalsPath } from "@/lib/console-links";
import { platformLabels } from "@/lib/publication-labels";
import type { CampaignPublication, CampaignPublicationGroup } from "@/lib/server/agent-publications";
import { markdownText } from "@/lib/workspace-document";
import { MarkdownContent } from "@/components/workspace-document";
import { PublicationApproval } from "./publication-approval";
import { ListingQuestions } from "./listing-questions";
import { ListingPassword, ListingSignIn } from "./listing-account";
import { directoryProgress, type DirectoryOwner } from "./directory-progress";
import { LiveBrowser } from "./live-browser";
import { Cushion } from "@/components/design-system";

const statusLabels: Partial<Record<string, string>> = {
  draft: "Draft", pending_approval: "Needs approval", approved: "Approved", queued: "Queued",
  publishing: "Publishing", published: "Published", failed: "Publishing failed",
  rejected: "Rejected", superseded: "Superseded",
};
const kindLabels: Record<string, string> = { post: "Post", reply: "Reply", comment: "Comment", email: "Email",
  "directory-listing": "Directory listing", "product-launch": "Product launch" };
const isSubmission = ({ kind }: CampaignPublication) => kind === "directory-listing" || kind === "product-launch";
const numberFormat = new Intl.NumberFormat("en");

type Entry = { campaignId: string; publication: CampaignPublication };
type Filter = "pending" | "all";

const entryKey = ({ campaignId, publication }: Entry) => campaignId + "/" + publication.id;
const skipLabels = { paid: "Paid only · skipped", sign_in: "Google/GitHub sign-in only · skipped",
  broken: "Form broken · skipped", captcha: "CAPTCHA · later" } as const;
const skipNotes = {
  paid: "OMA lists only free tiers. Once every free listing is done, it asks whether to go ahead with paid ones.",
  sign_in: "OMA signs up with the listing inbox, and this directory has no email sign-up.",
  broken: "OMA tried again a day later and the directory's own form still failed.",
  captcha: "This directory needs a person for its CAPTCHA. OMA finishes every other listing first, then asks once whether you want to clear these.",
} as const;
function statusLabel(publication: CampaignPublication) {
  const { status, awaitingPublisher, scheduledHold, platformWait, alreadyListed, skipped, needsInput, needsPassword, personStep } = publication;
  if (alreadyListed) return "Already listed · skipped";
  if (skipped) return skipLabels[skipped.reason];
  if (needsPassword) return "Needs the account password";
  if (needsInput) return "Needs your input";
  if (personStep) return "Needs you in the browser";
  if (scheduledHold && platformWait) return "Waiting for a platform limit";
  const progress = listingProgress(publication);
  if (progress) return progress.label;
  if (awaitingPublisher) return "Approved · waiting for publisher";
  if (scheduledHold) return "Approved · scheduled";
  return statusLabels[status] ?? status.replaceAll("_", " ");
}

const directoryName = (platform: string) => platformLabels[platform] ?? platform.replaceAll("-", " ");
const listingProgress = (publication: CampaignPublication) => directoryProgress(publication, directoryName(publication.platform));
// Who the wait is on sets the pill's colour: the reviewer, an OMA problem, or done.
const ownerLabels: Record<DirectoryOwner, (directory: string) => string> = {
  oma: () => "OMA is on it.", "oma-problem": () => "OMA problem.", directory: (name) => `Waiting on ${name}.`,
  you: () => "Waiting on you.", done: () => "Done.",
};
const ownerPill: Partial<Record<DirectoryOwner, string>> = { you: "pending_approval", "oma-problem": "failed", done: "published" };

/** A skipped duplicate listing is not a delivery failure, so it gets a neutral pill. */
const pillStatus = (publication: CampaignPublication) => {
  const { status, alreadyListed, skipped, needsInput, needsPassword, personStep } = publication;
  if (alreadyListed || skipped) return "skipped";
  if (needsInput || needsPassword || personStep) return "pending_approval";
  const owner = listingProgress(publication)?.owner;
  return (owner && ownerPill[owner]) ?? status;
};
/** Waiting on the reviewer: a draft to approve, a listing's questions to answer, or a CAPTCHA in the browser. */
const awaitsReviewer = ({ status, needsInput, needsPassword, personStep }: CampaignPublication) =>
  status === "pending_approval" || !!needsInput || !!needsPassword || !!personStep;
// Routed directories without a username and password: their routes keep no sign-in to show.
const keylessRoutes = new Set(["toolfound-mcp", "another-directory", "curlship", "nowfound", "awesome-tools", "saas-page",
  "shapeless-directory", "feedmystartup", "indielineup", "theaitoolsdir", "thedevtoolsdir", "product-hunt", "tinylaunch"]);

const accountChoiceLabels: Record<string, string> = {
  only: "Only connected account", brand: "Matches the brand", chosen: "Chosen in Approvals",
};
const nextStepLabels: Record<string, string> = {
  manual: "A person can still send this from the platform’s app.",
  wait_for_message: "It can go out after the person sends a new message.",
  revise: "The platform refused the content or media; the campaign should revise it.",
  reconnect: "The account, permission or app access needs fixing in Campaign → Tools.",
};

function describe(publication: CampaignPublication) {
  const { account, platform, kind } = publication;
  const managedCms = platform === "wordpress" || platform === "ghost";
  const accountName = publication.accountChoice === "choose" ? "Choose an account"
    : account.displayName || account.handle || (managedCms ? platformLabels[platform] : account.id);
  const platformName = platformLabels[platform] ?? platform.replaceAll("-", " ");
  return { accountName, meta: `${platformName} · ${kindLabels[kind] ?? kind}` };
}

function Avatar({ publication, size }: { publication: CampaignPublication; size: number }) {
  const { account, platform, kind } = publication;
  const Icon = platform === "email" ? Mail : kind === "reply" ? MessageSquare : FileText;
  return <span className="publication-avatar" data-platform={platform} style={{ width: size, height: size, flexBasis: size }}>
    {account.avatar
      ? <Image src={account.avatar} alt="" width={size} height={size} referrerPolicy="no-referrer" unoptimized />
      : <Icon aria-hidden="true" size={Math.round(size / 2)} />}
  </span>;
}

function ReplyTarget({ target }: { target: NonNullable<CampaignPublication["target"]> }) {
  const [open, setOpen] = useState(false);
  const long = target.text.length > 280;
  return <figure className="publication-target">
    <figcaption>
      Replying to {target.author || target.providerId}
      {target.url && <a href={target.url} target="_blank" rel="noreferrer">View original <ArrowUpRight size={13} aria-hidden="true" /></a>}
    </figcaption>
    {target.text && <blockquote data-clamped={long && !open || undefined}>{target.text}</blockquote>}
    {long && <button type="button" className="publication-more" onClick={() => setOpen(!open)}>
      {open ? "Show less" : "Show full message"}
    </button>}
  </figure>;
}

/** Shows one publication in full, with the approval action kept in view while the copy scrolls. */
export function PublicationReview({ campaignId, publication, position, onMove, onBack }: Entry & {
  position?: { index: number; total: number };
  onMove?: (step: number) => void;
  onBack?: () => void;
}) {
  const router = useRouter();
  const [plain, setPlain] = useState(false);
  const [editing, setEditing] = useState(false);
  const [edited, setEdited] = useState("");
  const saved = useCallback((message: string) => {
    setEditing(false);
    setEdited(message);
    router.refresh();
  }, [router]);
  const { account, content, target, result, status, id, revision, approval } = publication;
  const editable = status === "pending_approval" && !isSubmission(publication);
  const structuredListing = isSubmission(publication) && !["toolfound-mcp", "curlship"].includes(publication.platform);
  const usesVerificationInbox = ["toolfound-mcp", "azn8", "nowfound"].includes(publication.platform);
  const { accountName, meta } = describe(publication);
  const characters = [...content.text].length;
  const progress = listingProgress(publication);
  return (
    <article className="publication-review" id={`publication-${campaignId}-${id}`} aria-labelledby={`publication-${id}-title`}>
      <header className="publication-review-heading">
        {onBack && <button type="button" className="publication-back" onClick={onBack}>
          <ArrowLeft size={15} aria-hidden="true" /> All posts
        </button>}
        <div className="publication-review-identity">
          <Avatar publication={publication} size={40} />
          <div className="publication-identity">
            <h3 id={`publication-${id}-title`}>{content.title || accountName}</h3>
            <p>{meta}{account.handle && account.handle !== accountName ? ` · ${account.handle}` : ""}</p>
          </div>
          <span className="approval-status" data-status={pillStatus(publication)}>{statusLabel(publication)}</span>
        </div>
        <div className="publication-review-actions">
          {position && onMove && position.total > 1 && <div className="publication-stepper">
            <Cushion size="xs" className="publication-step" type="button" aria-label="Previous post" disabled={position.index === 0}
              onClick={() => onMove(-1)}><ChevronLeft size={16} aria-hidden="true" /></Cushion>
            <span>{position.index + 1} of {position.total}</span>
            <Cushion size="xs" className="publication-step" type="button" aria-label="Next post" disabled={position.index === position.total - 1}
              onClick={() => onMove(1)}><ChevronRight size={16} aria-hidden="true" /></Cushion>
          </div>}
        </div>
        {status === "pending_approval" && publication.directoryTermsUrl && <p>
          Approving this submission accepts the{" "}
          <a href={publication.directoryTermsUrl} target="_blank" rel="noreferrer">directory terms</a>.
        </p>}
        {/* Approving while the copy is being reworded would approve the old words. */}
        {!editing && (status === "pending_approval" || publication.scheduledAt) && <PublicationApproval
          key={`${revision}:${publication.scheduleVersion}:${status}`} campaignId={campaignId} publication={publication} />}
      </header>

      <div className="publication-review-body" role="region" aria-label="Publication content" tabIndex={0}>
        {target && ((publication.platform === "wordpress" && publication.kind === "post") || isSubmission(publication)
          ? <figure className="publication-target"><figcaption>
            {isSubmission(publication) ? "Product website" : "Destination"}{target.author ? `: ${target.author}` : ""}
            {target.url && <a href={target.url} target="_blank" rel="noreferrer">{target.url} <ArrowUpRight size={13} aria-hidden="true" /></a>}
            {!target.url && !target.author && ": WordPress site"}
          </figcaption></figure>
          : <ReplyTarget target={target} />)}
        {isSubmission(publication) && <p>
          {usesVerificationInbox ? "Verification inbox" : publication.kind === "product-launch" ? "Maker email" : "Listing contact"} {account.id}
        </p>}
        {publication.launchUrl && <p role="status">
          {publication.launchDate ? `Launch day ${publication.launchDate}. ` : ""}
          <a href={publication.launchUrl} target="_blank" rel="noreferrer">
            View the launch <ArrowUpRight size={13} aria-hidden="true" /></a>
        </p>}
        {publication.kind === "directory-listing" && publication.platform === "curlship" &&
          <p>CurlShip builds the public listing from the approved product page.</p>}
        {publication.kind === "directory-listing" && publication.platform === "feedmystartup" &&
          <p>Recipient contact@feedmystartup.com</p>}
        {progress && !publication.alreadyListed && !publication.skipped && !publication.needsInput && !publication.needsPassword && !publication.personStep &&
          <p role="status" className="directory-progress" data-owner={progress.owner} suppressHydrationWarning>
            <strong>{ownerLabels[progress.owner](directoryName(publication.platform))}</strong> {progress.explanation}
          </p>}
        {publication.directoryIssue && <p role="status">{publication.directoryIssue}</p>}
        {publication.personStep && <LiveBrowser key={publication.personStep.askedAt} campaignId={campaignId}
          publicationId={publication.id} revision={revision} reason={publication.personStep.reason}
          url={publication.personStep.url} />}
        {publication.directoryCaptcha && !publication.personStep && ["pending_approval", "approved", "publishing"].includes(status) && <p>
          This directory shows a bot check ({publication.directoryCaptcha}). If a puzzle appears, OMA asks you to solve
          it here, in the publisher&rsquo;s browser.</p>}
        {publication.needsPassword && <ListingPassword key={revision} campaignId={campaignId} publicationId={publication.id}
          revision={revision} message={publication.needsPassword.message} directory={directoryName(publication.platform)} />}
        {isSubmission(publication) && !publication.needsPassword && !keylessRoutes.has(publication.platform)
          && <ListingSignIn key={publication.id} campaignId={campaignId} publicationId={publication.id} />}
        {publication.needsInput && <ListingQuestions key={revision} campaignId={campaignId} publicationId={publication.id}
          revision={revision} message={publication.needsInput.message} questions={publication.needsInput.questions} />}
        {publication.skipped && <p role="status">
          {publication.skipped.message}{" "}
          {skipNotes[publication.skipped.reason]}
        </p>}
        {publication.alreadyListed && <p role="status">
          {publication.alreadyListed.message}
          {publication.alreadyListed.url && <> <a href={publication.alreadyListed.url} target="_blank" rel="noreferrer">
            View the listing <ArrowUpRight size={13} aria-hidden="true" /></a></>}
        </p>}
        {publication.accountChoice && publication.accountChoice !== "choose" && <p className="publication-account-choice">
          Posting from {account.handle ? `@${account.handle.replace(/^@/, "")}` : account.displayName || account.id} ·{" "}
          {accountChoiceLabels[publication.accountChoice]}
        </p>}
        {publication.platformWait && <p role="status">
          Waiting for the platform ({publication.platformWait.waits} of 3): {publication.platformWait.reason}
        </p>}
        {publication.deliveryIssue && <p role="status">
          {publication.deliveryIssue.error}
          {publication.deliveryIssue.nextStep && ` ${nextStepLabels[publication.deliveryIssue.nextStep]}`}
        </p>}
        {editing && <section className="publication-copy-section" aria-label="Edit the copy">
          <PublicationEditor campaignId={campaignId} item={publication} update={updateCampaignPublicationAction}
            onSaved={saved} onCancel={() => setEditing(false)} />
        </section>}
        {edited && !editing && <p role="status" className="publication-edited">{edited}</p>}
        {content.text && !editing && <section className="publication-copy-section" aria-label="Post copy">
          <div className="publication-copy-toolbar">
            <span>{numberFormat.format(characters)} {characters === 1 ? "character" : "characters"}</span>
            {editable && <Cushion size="xs" type="button" className="publication-edit" onClick={() => { setEdited(""); setEditing(true); }}>
              <Pencil size={14} aria-hidden="true" />Edit</Cushion>}
            {!structuredListing && <div className="publication-view-toggle" role="group" aria-label="Copy view">
              <button type="button" aria-pressed={!plain} onClick={() => setPlain(false)}>Formatted</button>
              <button type="button" aria-pressed={plain} onClick={() => setPlain(true)}>Exact text</button>
            </div>}
          </div>
          {plain || structuredListing
            ? <pre className="publication-copy-plain">{content.text}</pre>
            : <MarkdownContent className="doc-compact publication-copy" text={content.text} plain />}
        </section>}
        {content.media.length > 0 && (
          <ul className="publication-media" aria-label="Publication media">
            {content.media.map(({ assetId, kind: mediaKind, url, alt }, index) => (
              <li key={`${index}-${assetId}`}>
                {url && mediaKind === "image" && <a href={url} target="_blank" rel="noreferrer">
                  <Image src={url} alt={alt} width={640} height={360} referrerPolicy="no-referrer" unoptimized />
                </a>}
                {url ? (mediaKind !== "image" && <a href={url} target="_blank" rel="noreferrer">
                  Open attachment {index + 1} <ArrowUpRight size={13} aria-hidden="true" />
                </a>) : <p>Attachment {index + 1} · {assetId}</p>}
                {alt && <p>{alt}</p>}
              </li>
            ))}
          </ul>
        )}
      </div>

      <footer className="publication-review-footer">
        {account.id && <span>Account ID {account.id}</span>}
        <span>Revision {revision}</span>
        {result?.url && <a href={result.url} target="_blank" rel="noreferrer">View published item <ArrowUpRight size={13} aria-hidden="true" /></a>}
        {result?.providerId && <span>Published ID {result.providerId}</span>}
        {approval?.approvedAt && (
          <span>{approval.source === "automatic" ? "Automatically approved" : `Approved by ${approval.approvedBy}`} · <time dateTime={approval.approvedAt}>
            {approval.approvedAt.slice(0, 10)}
          </time></span>
        )}
      </footer>
    </article>
  );
}

export function ApprovalQueue({ groups, selected, error, initial }: {
  groups: CampaignPublicationGroup[];
  selected: boolean;
  error?: string;
  /** The publication this page's own link names: open it, whatever its status. */
  initial?: { campaignId: string; publicationId: string };
}) {
  const shown = groups.filter(({ items, error, skipped }) => items.length > 0 || error || skipped);
  const entries: Entry[] = shown.flatMap((group) => group.items.map((publication) => ({ campaignId: group.id, publication })));
  const pending = entries.filter(({ publication }) => awaitsReviewer(publication)).length;
  const linked = initial && entries.find((entry) => entry.campaignId === initial.campaignId && entry.publication.id === initial.publicationId);
  const [filter, setFilter] = useState<Filter>(pending && (!linked || awaitsReviewer(linked.publication)) ? "pending" : "all");
  const [active, setActive] = useState<string | undefined>(linked && entryKey(linked));
  const [detail, setDetail] = useState(Boolean(linked));
  const visible = entries.filter(({ publication }) => filter === "all" || awaitsReviewer(publication));
  const current = visible.find((entry) => entryKey(entry) === active) ?? visible[0];
  const index = current ? visible.indexOf(current) : -1;
  const listPath = approvalsPath(selected ? initial?.campaignId ?? shown[0]?.id : undefined);

  // The address bar always names what is open, so it can be copied and sent to someone.
  function show(entry: Entry | undefined) {
    window.history.replaceState(null, "", entry ? approvalPath(entry.campaignId, entry.publication.id) : listPath);
  }

  function open(entry: Entry) {
    if (!awaitsReviewer(entry.publication)) setFilter("all");
    setActive(entryKey(entry));
    setDetail(true);
    show(entry);
  }

  // Links from before approvals had their own URL point at "/approvals#publication-<campaign>-<id>".
  useEffect(() => {
    const hash = decodeURIComponent(window.location.hash.slice(1));
    const entry = hash && entries.find(({ campaignId, publication }) => `publication-${campaignId}-${publication.id}` === hash);
    if (entry) window.location.replace(approvalPath(entry.campaignId, entry.publication.id));
    // Only the address the page opened with counts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="page-content approvals-page publication-queue" data-view={detail && current ? "detail" : "list"}>
      <header className="approvals-heading">
        <div><h1>Approvals</h1><p>Review the exact publication before queuing the campaign’s publisher.</p></div>
        {selected && <Cushion size="control" asChild><Link href="/approvals">All campaigns</Link></Cushion>}
      </header>
      {error && <p role="alert" className="ds-problem">{error}</p>}

      {shown.length > 0 && <>
        <div className="approval-filters" role="group" aria-label="Show publications">
          <button type="button" aria-pressed={filter === "pending"} onClick={() => setFilter("pending")}>
            Needs approval <span>{pending}</span>
          </button>
          <button type="button" aria-pressed={filter === "all"} onClick={() => setFilter("all")}>
            All <span>{entries.length}</span>
          </button>
        </div>

        <div className="approval-workspace">
          <nav className="approval-list" aria-label="Publications">
            {shown.map((group) => {
              const items = visible.filter(({ campaignId }) => campaignId === group.id);
              return <section className="approval-group" key={group.id} aria-labelledby={"approval-group-" + group.id}>
                <h2 id={"approval-group-" + group.id}>{group.name}</h2>
                {group.error && <p role="alert" className="ds-problem">{group.error}</p>}
                {group.skipped > 0 && <p role="alert" className="ds-problem">
                  {group.skipped} {group.skipped === 1 ? "publication has" : "publications have"} unreadable preview data.
                </p>}
                {items.length > 0 ? <ul>
                  {items.map((entry) => {
                    const { publication } = entry;
                    const { accountName, meta } = describe(publication);
                    const preview = publication.content.title || markdownText(publication.content.text)
                      || (publication.content.media.length ? `${publication.content.media.length} attachment${publication.content.media.length === 1 ? "" : "s"}` : "");
                    return <li key={publication.id}>
                      <button type="button" className="approval-list-item" aria-current={entry === current || undefined}
                        onClick={() => open(entry)}>
                        <Avatar publication={publication} size={32} />
                        <span className="approval-list-text">
                          <span className="approval-list-title">
                            <strong>{accountName}</strong>
                            <span className="approval-status" data-status={pillStatus(publication)}>{statusLabel(publication)}</span>
                          </span>
                          <span className="approval-list-meta">{meta}</span>
                          {preview && <span className="approval-list-preview">{preview}</span>}
                        </span>
                      </button>
                    </li>;
                  })}
                </ul> : !group.error && <p className="approval-list-empty">
                  {filter === "pending" ? "Nothing waiting for approval." : "No publications."}
                </p>}
                {group.nextCursor && <Cushion size="control" asChild><Link
                  href={`/approvals?campaign=${group.id}&before=${group.nextCursor}`}>Older publications</Link></Cushion>}
              </section>;
            })}
          </nav>

          {current
            ? <PublicationReview key={entryKey(current)} {...current}
              position={{ index, total: visible.length }}
              onMove={(step) => { const next = visible[index + step]; if (next) open(next); }}
              onBack={() => { setDetail(false); show(undefined); }} />
            : <div className="publication-review publication-review-empty">
              <h2>{filter === "pending" ? "All caught up" : "No publications"}</h2>
              <p>{filter === "pending" ? "Nothing is waiting for approval right now." : "Publications will appear here."}</p>
              {filter === "pending" && entries.length > 0 && <Cushion size="control" type="button" onClick={() => setFilter("all")}>Show all publications</Cushion>}
            </div>}
        </div>
      </>}

      {!error && !shown.length && <div className="approvals-empty">
        <h2>No publications to review</h2>
        <p>Publication drafts submitted by your campaign agents will appear here.</p>
      </div>}
    </div>
  );
}
