/** Shows every campaign's saved publications on a month calendar, by when each goes (or went) live. */

import { Suspense } from "react";

import { Loading } from "@/components/ui";
import { requireUser } from "@/lib/dal";
import { loadPublicationCalendar, type PublicationCalendar } from "@/lib/server/agent-publications";
import { loadAgentWorkspace, WorkspaceRequestError } from "@/lib/server/agent-workspace";
import { readOpenStep } from "@/lib/server/first-session";

import { CalendarView } from "./calendar-view";
import { calendarGrid, monthParam } from "./calendar-range";
import "./calendar.css";

export const metadata = { title: "Calendar" };
type Props = { searchParams: Promise<{ month?: string | string[]; campaign?: string | string[] }> };

async function Calendar({ searchParams }: Props) {
  const user = await requireUser();
  const { month: monthValue, campaign: campaignValue } = await searchParams;
  const month = monthParam(typeof monthValue === "string" ? monthValue : undefined, new Date());
  const grid = calendarGrid(month);
  const { records } = await loadAgentWorkspace();
  const campaigns = (records?.campaigns ?? []).map(({ id, name }) => ({ id, name }));
  const campaign = typeof campaignValue === "string" && campaigns.some(({ id }) => id === campaignValue) ? campaignValue : undefined;
  let calendar: PublicationCalendar = { publications: [], skipped: 0, truncated: false, unavailableCampaigns: [] };
  let error: string | undefined;
  try {
    calendar = await loadPublicationCalendar({ start: grid.start, end: grid.end, campaign });
  } catch (cause) {
    if (!(cause instanceof WorkspaceRequestError)) throw cause;
    error = cause.status === 404 && cause.message === "Unknown workspace request."
      ? "The publication calendar needs a newer oma-agent." : cause.message;
  }
  // Only a month with nothing at all in it points back to the first session's open step, so only it reads that step.
  const empty = !error && !calendar.publications.length && !calendar.skipped && !calendar.unavailableCampaigns.length;
  const step = empty ? await readOpenStep(user.id) : null;
  return <CalendarView month={month} days={grid.days} campaigns={campaigns} campaign={campaign} calendar={calendar} error={error}
    step={step} />;
}

export default function CalendarPage(props: Props) {
  return <Suspense fallback={<Loading label="Loading calendar…" />}><Calendar {...props} /></Suspense>;
}
