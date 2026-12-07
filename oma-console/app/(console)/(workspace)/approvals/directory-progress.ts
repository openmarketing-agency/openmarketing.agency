/** Says, for one directory listing or product launch on its way out, who the wait is on: OMA, the site, or the reviewer. */

import type { CampaignPublication } from "@/lib/server/agent-publications";

export type DirectoryOwner = "oma" | "oma-problem" | "directory" | "you" | "done";
export type DirectoryProgress = { owner: DirectoryOwner; label: string; explanation: string };

// Failed checks in a row before Approvals calls it a problem rather than a passing hiccup.
const PROBLEM_AFTER = 3;
const time = new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit" });
const day = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

function when(iso: string | undefined, now: number) {
  if (!iso) return "";
  const at = new Date(iso);
  return Math.abs(at.getTime() - now) < 20 * 60 * 60 * 1000 ? time.format(at) : day.format(at);
}

const sentence = (...parts: string[]) => parts.filter(Boolean).join(" ");
const launchDay = new Intl.DateTimeFormat("en", { month: "long", day: "numeric", timeZone: "UTC" });

/** A product launch: booked on its board, then live on its launch day. */
function launchProgress(publication: CampaignPublication, board: string, now: number): DirectoryProgress | null {
  const { directoryState: state, directoryNextCheckAt, launchDate } = publication;
  const next = directoryNextCheckAt ? `OMA checks again at ${when(directoryNextCheckAt, now)}.` : "";
  const day = launchDate ? launchDay.format(new Date(`${launchDate}T00:00:00Z`)) : "";
  switch (state) {
    case "live":
      return { owner: "done", label: "Live", explanation: `The product is live on ${board}.` };
    case "queued":
      return { owner: "directory", label: day ? `Launches ${day}` : `Booked on ${board}`, explanation: sentence(
        day ? `${board} launches it on ${day}.` : `${board} has the launch and sets its day.`,
        "OMA follows it and sends you the launch page when it is live.", next) };
    case "prepared":
      return { owner: "oma", label: "OMA is about to launch", explanation: sentence(
        `Approved. OMA books the free launch on ${board} on its next check.`, next) };
    case "submitting":
      return { owner: "oma", label: "OMA is launching", explanation: `OMA is booking the free launch on ${board} now.` };
    default:
      return null;
  }
}

export function directoryProgress(publication: CampaignPublication, directory: string, now = Date.now()): DirectoryProgress | null {
  const { directoryState: state, directoryDetail: detail, directorySentAt, directoryNextCheckAt, platform } = publication;
  if (!["directory-listing", "product-launch"].includes(publication.kind) || !state) return null;
  const sent = when(directorySentAt, now);
  const next = directoryNextCheckAt ? `OMA checks again at ${when(directoryNextCheckAt, now)}.` : "";
  const failures = Number(/^check-failed-(\d+)$/.exec(detail ?? "")?.[1] ?? 0);
  if (state === "live") return { owner: "done", label: "Live", explanation: publication.kind === "product-launch"
    ? `The product is live on ${directory}.` : `${directory} published the listing.` };
  if (state === "blocked" || state === "failed") {
    return { owner: "you", label: "Needs you", explanation: "OMA stopped here. The reason and what to do are below." };
  }
  if (failures >= PROBLEM_AFTER) {
    return { owner: "oma-problem", label: "OMA can’t check this", explanation: sentence(
      `OMA’s check with ${directory} has failed ${failures} times in a row.`,
      "This is a problem on OMA’s side or the directory’s site, not with your listing.", "OMA keeps retrying.", next) };
  }
  if (failures > 0) {
    return { owner: "oma", label: "OMA is retrying", explanation: sentence(
      `OMA’s last check with ${directory} failed, which happens now and then.`, next) };
  }
  if (publication.kind === "product-launch") {
    const launch = launchProgress(publication, directory, now);
    if (launch) return launch;
  }
  switch (state) {
    case "prepared":
      return { owner: "oma", label: "OMA is about to submit", explanation: sentence(
        `Approved. OMA sends it to ${directory} on its next check.`, next) };
    case "submitting":
    case "publishing-listing":
      return { owner: "oma", label: "OMA is submitting", explanation: `OMA is sending the listing to ${directory} now.` };
    case "ready-to-publish":
      return { owner: "oma", label: "OMA is publishing", explanation: `${directory} verified the email. OMA publishes the listing next.` };
    case "awaiting-verification":
      return platform === "nowfound"
        ? { owner: "directory", label: "Waiting for NowFound’s email", explanation: sentence(
          `OMA sent the listing${sent && ` at ${sent}`} and opens NowFound’s confirmation email when it arrives.`, next) }
        : { owner: "directory", label: `Waiting for ${directory}’s email`, explanation: sentence(
          `OMA sent the listing${sent && ` at ${sent}`} and confirms it from the inbox when ${directory}’s email arrives.`, next) };
    case "verifying":
      return { owner: "directory", label: `Waiting on ${directory}`, explanation: sentence(
        `${directory} is checking the verification or badge.`, next) };
    case "queued":
      return { owner: "directory", label: `In ${directory}’s review`, explanation: sentence(
        `OMA submitted it${sent && ` at ${sent}`}.`,
        platform === "feedmystartup" ? "FeedMyStartup’s editors review it before it goes live."
          : `${directory} reviews listings before they go live.`, next) };
    case "unknown":
      return detail === "awaiting-directory-badge-check"
        ? { owner: "directory", label: `Waiting on ${directory}’s badge check`, explanation: sentence(
          `OMA sent the form${sent && ` at ${sent}`}.`,
          `${directory} publishes a free listing once its own crawler finds the badge on your site, which can take up to 21 days.`,
          next) }
        : { owner: "directory", label: `Sent · waiting on ${directory}`, explanation: sentence(
          `OMA sent it${sent && ` at ${sent}`} and is waiting for ${directory} to show the listing.`, next) };
    default:
      return null;
  }
}
