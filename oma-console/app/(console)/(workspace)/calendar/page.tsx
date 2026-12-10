/**
 * Every campaign's publications by the day they go live, as a month, a week or a list. The publication the address
 * opens is read in full, so the panel beside the days can show it as its platform will.
 */

import { Suspense } from "react";

import { Loading } from "@/components/ui";
import { requireUser } from "@/lib/dal";
import { loadPublicationCalendar, readCampaignPublication, type PublicationCalendar } from "@/lib/server/agent-publications";
import { loadAgentWorkspace, WorkspaceRequestError } from "@/lib/server/agent-workspace";

import { CalendarView } from "./calendar-view";
import type { Opened } from "./calendar-panel";
import { calendarGrid, layoutParam, monthParam, openedParam, weekGrid, weekParam } from "./calendar-range";
import "@/components/workspace-document.css";
import "@/components/publication-editor.css";
import "@/components/native-preview.css";
import "../approvals/approvals.css";
import "./calendar.css";

export const metadata = { title: "Calendar" };
type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const problem = (cause: unknown) => {
  if (!(cause instanceof WorkspaceRequestError)) throw cause;
  return cause.status === 404 && cause.message === "Unknown workspace request." ? "The publication calendar needs a newer oma-agent." : cause.message;
};

async function readOpened(value: string | undefined, campaigns: { id: string; name: string }[]): Promise<Opened | undefined> {
  const opened = openedParam(value);
  if (!opened) return undefined;
  const { campaignId, publicationId } = opened;
  const key = `${campaignId}/${publicationId}`;
  try {
    const publication = await readCampaignPublication(campaignId, publicationId);
    if (!publication) return { key, error: "This publication isn’t there any more." };
    return { key, entry: { campaignId, campaignName: campaigns.find(({ id }) => id === campaignId)?.name ?? campaignId, publication } };
  } catch (cause) {
    return { key, error: problem(cause) };
  }
}

async function Calendar({ searchParams }: Props) {
  await requireUser();
  const params = await searchParams;
  const one = (name: string) => { const value = params[name]; return typeof value === "string" ? value : undefined; };
  const now = new Date();
  const layout = layoutParam(one("view"));
  const month = monthParam(one("month"), now);
  const week = weekParam(one("week"), now);
  const grid = layout === "week" ? weekGrid(week) : calendarGrid(month);
  const { records } = await loadAgentWorkspace();
  const campaigns = (records?.campaigns ?? []).map(({ id, name }) => ({ id, name }));
  const chosen = one("campaign");
  const campaign = chosen && campaigns.some(({ id }) => id === chosen) ? chosen : undefined;
  let calendar: PublicationCalendar = { publications: [], skipped: 0, truncated: false, unavailableCampaigns: [] };
  let error: string | undefined;
  const [loaded, opened] = await Promise.all([
    loadPublicationCalendar({ start: grid.start, end: grid.end, campaign }).catch((cause: unknown) => ({ error: problem(cause) })),
    readOpened(one("item"), campaigns),
  ]);
  if ("error" in loaded) error = loaded.error;
  else calendar = loaded;
  return <CalendarView layout={layout} month={month} week={week} days={grid.days} campaigns={campaigns} campaign={campaign}
    calendar={calendar} error={error} opened={opened} current={{ month: monthParam(undefined, now), week: weekParam(undefined, now) }} />;
}

export default function CalendarPage(props: Props) {
  return <Suspense fallback={<Loading label="Loading calendar…" />}><Calendar {...props} /></Suspense>;
}
