/**
 * The calendar: everything that goes out, on the day it goes live, as a month, a week or a list. Each publication is
 * a mark coloured by where it stands; opening one shows it beside the days the way its platform will.
 */

"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useSyncExternalStore, useTransition } from "react";
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Columns3, List, PauseCircle } from "lucide-react";

import { ChannelMark } from "@/components/channel-mark";
import { objects } from "@/components/design-system";
import { PlatformMark } from "@/components/native-preview";
import { useNow } from "@/components/use-now";
import { draftChannel } from "@/lib/draft-identity";
import { platformName } from "@/lib/publication-labels";
import type { CalendarPublication, PublicationCalendar } from "@/lib/server/agent-publications";

import { CalendarPanel, type Opened } from "./calendar-panel";
import {
  calendarChannels, calendarState, channelLabel, dayHeading, earlierCount, itemHeadline, itemKey, itemWhere, listDays, stateWords,
  type CalendarState,
} from "./calendar-items";
import { shiftMonth, shiftWeek, weekParam, type CalendarLayout } from "./calendar-range";

const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY = 86_400_000;
const subscribe = () => () => {};
const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const serverZone = () => "UTC";

type Address = { layout: CalendarLayout; month: string; week: string; campaign?: string; item?: string };

/** The calendar's address: its layout, the month or week it shows, its campaign, and the publication open beside it. */
export function calendarHref({ layout, month, week, campaign, item }: Address) {
  const params = new URLSearchParams();
  if (layout !== "month") params.set("view", layout);
  if (layout === "week") params.set("week", week);
  else params.set("month", month);
  if (campaign) params.set("campaign", campaign);
  if (item) params.set("item", item);
  return "/calendar?" + params;
}

const utc = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...options });
const sunday = (day: string) => weekParam(day, new Date(`${day}T00:00:00Z`));
/** The month a week mostly falls in, by its Wednesday. */
const weekMonth = (week: string) => new Date(Date.parse(`${week}T00:00:00Z`) + 3 * DAY).toISOString().slice(0, 7);

/** "6 – 12 Dec 2026", or "29 Nov – 5 Dec 2026" across two months. */
function weekTitle(week: string) {
  const start = new Date(`${week}T00:00:00Z`);
  const end = new Date(start.getTime() + 6 * DAY);
  const last = utc({ day: "numeric", month: "short", year: "numeric" }).format(end);
  if (start.getUTCMonth() === end.getUTCMonth()) return `${start.getUTCDate()} – ${last}`;
  return `${utc(start.getUTCFullYear() === end.getUTCFullYear() ? { day: "numeric", month: "short" }
    : { day: "numeric", month: "short", year: "numeric" }).format(start)} – ${last}`;
}

type Props = {
  layout: CalendarLayout;
  month: string;
  week: string;
  days: string[];
  campaigns: { id: string; name: string }[];
  campaign?: string;
  calendar: PublicationCalendar;
  error?: string;
  opened?: Opened;
  /** This month and week by the server's clock, for "Today" until the browser knows its own day. */
  current: { month: string; week: string };
};

export function CalendarView({ layout, month, week, days, campaigns, campaign, calendar, error, opened, current }: Props) {
  const router = useRouter();
  const zone = useSyncExternalStore(subscribe, browserZone, serverZone);
  const now = useNow();
  const [channel, setChannel] = useState("all");
  const [, startNavigation] = useTransition();
  // The open publication follows the address, but opens and closes at once while the page reads it.
  const [shown, setShown] = useState(opened?.key);
  const [seen, setSeen] = useState(opened?.key);
  if (seen !== opened?.key) {
    setSeen(opened?.key);
    setShown(opened?.key);
  }

  const formats = useMemo(() => ({
    day: new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }),
    time: new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
  }), [zone]);
  const dayOf = (at: string) => formats.day.format(new Date(at));
  const timeOf = (item: CalendarPublication) => item.at ? formats.time.format(new Date(item.at)) : "";
  const today = now === null ? null : formats.day.format(new Date(now));

  const here: Address = { layout, month, week, campaign, item: shown };
  const go = (changes: Partial<Address>) => calendarHref({ ...here, ...changes });
  const channels = useMemo(() => calendarChannels(calendar.publications), [calendar.publications]);
  const picked = channels.some(([id]) => id === channel) ? channel : "all";
  const visible = calendar.publications.filter((item) => picked === "all" || draftChannel(item) === picked)
    .sort((a, b) => Date.parse(a.at ?? "") - Date.parse(b.at ?? ""));
  const byDay = new Map<string, CalendarPublication[]>();
  for (const item of visible) if (item.at) byDay.set(dayOf(item.at), [...(byDay.get(dayOf(item.at)) ?? []), item]);
  const unscheduled = visible.filter((item) => !item.at);
  const panel = Boolean(shown);

  function open(item: CalendarPublication) {
    const key = itemKey(item);
    setShown(key);
    startNavigation(() => router.replace(go({ item: key }), { scroll: false }));
  }
  function close() {
    setShown(undefined);
    startNavigation(() => router.replace(go({ item: undefined }), { scroll: false }));
  }

  const monthName = utc({ month: "long" }).format(new Date(`${month}-01T00:00:00Z`));
  const title = layout === "week" ? weekTitle(week) : utc({ month: "long", year: "numeric" }).format(new Date(`${month}-01T00:00:00Z`));
  const step = (by: number) => layout === "week" ? go({ week: shiftWeek(week, by), item: undefined }) : go({ month: shiftMonth(month, by), item: undefined });
  const todayLink = layout === "week" ? go({ week: today ? sunday(today) : current.week, item: undefined })
    : go({ month: today?.slice(0, 7) ?? current.month, item: undefined });
  const shownMonth = layout === "week" ? weekMonth(week) : month;
  const views: [CalendarLayout, string, typeof CalendarDays, string][] = [
    ["month", "Month", CalendarDays, go({ layout: "month", month: shownMonth })],
    ["week", "Week", Columns3, go({ layout: "week", week: layout === "week" ? week : sunday(today?.startsWith(month) ? today : `${month}-01`) })],
    ["list", "List", List, go({ layout: "list", month: shownMonth })],
  ];
  const mark = { selected: shown, timeOf, onOpen: open };

  return <div className="page-content cal">
    <header className="cal-h">
      {/* A decorative object from public/; next/image would add nothing here. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="ds-bob" src={objects.spyglass.src ?? undefined} alt="" aria-hidden="true" />
      <div>
        <h1>Calendar</h1>
        <p>Everything that goes out, on the day it goes live. Times in {zone}.</p>
      </div>
      <nav className="cal-nav" aria-label="Dates">
        <Link className="cal-ib q-cush" href={step(-1)} aria-label={layout === "week" ? "Previous week" : "Previous month"}>
          <ChevronLeft size={18} strokeWidth={2.6} aria-hidden="true" /></Link>
        <strong>{title}</strong>
        <Link className="cal-ib q-cush" href={step(1)} aria-label={layout === "week" ? "Next week" : "Next month"}>
          <ChevronRight size={18} strokeWidth={2.6} aria-hidden="true" /></Link>
        <Link className="cb wh q-cush" href={todayLink}>Today</Link>
        <span className="cal-seg" role="group" aria-label="Layout">
          {views.map(([id, label, Icon, href]) => <Link key={id} href={href} aria-current={layout === id ? "page" : undefined}>
            <Icon size={16} strokeWidth={2.4} aria-hidden="true" />{label}</Link>)}
        </span>
      </nav>
    </header>

    <div className="cal-f">
      {campaigns.length > 1 && <span className="ap-sel">
        <label htmlFor="cal-campaign" className="sr-only">Campaign</label>
        <select id="cal-campaign" value={campaign ?? "all"}
          onChange={(event) => router.push(go({ campaign: event.target.value === "all" ? undefined : event.target.value, item: undefined }))}>
          <option value="all">All campaigns</option>
          {campaigns.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select>
        <ChevronDown size={16} strokeWidth={2.4} aria-hidden="true" />
      </span>}
      {channels.length > 1 && <span className="ap-chs" role="group" aria-label="Channel">
        <button type="button" className={"ap-ch" + (picked === "all" ? " on" : "")} aria-pressed={picked === "all"}
          onClick={() => setChannel("all")}>All</button>
        {channels.map(([id, { platform }]) => <button key={id} type="button" className={"ap-ch" + (picked === id ? " on" : "")}
          aria-pressed={picked === id} onClick={() => setChannel(id)}><ChannelMark channel={id} platform={platform} size={16} />{channelLabel(id)}</button>)}
      </span>}
      <span className="cal-lgd">
        {(["scheduled", "waiting", "hold", "posted"] as const).map((state) => <span key={state}><i data-state={state} />{stateWords[state].long}</span>)}
      </span>
    </div>

    {error && <p role="alert" className="ds-problem">{error}</p>}
    {calendar.truncated && <p className="cal-note">Only the first 500 publications are shown. Choose one campaign to see the rest.</p>}
    {calendar.unavailableCampaigns.length > 0 && <p className="cal-note">Couldn’t read publications for {calendar.unavailableCampaigns.join(", ")}.</p>}

    <div className="cal-g" data-panel={panel || undefined}>
      <div className="cal-main">
        {layout === "month" && <MonthGrid days={days} month={month} today={today} byDay={byDay} panel={panel} title={title}
          more={(day) => go({ layout: "week", week: sunday(day) })} {...mark} />}
        {layout === "week" && <WeekColumns days={days} today={today} byDay={byDay} {...mark} />}
        {layout === "list" && <ListDays {...listDays(visible, dayOf, month, today)} monthName={monthName} today={today}
          unscheduled={unscheduled} {...mark} />}
        {layout !== "list" && unscheduled.length > 0 && <section className="cal-ls" aria-labelledby="cal-unscheduled">
          <h3 className="cal-ls-h" id="cal-unscheduled"><span>No release time yet</span><em>{unscheduled.length}</em></h3>
          <p className="cal-note">These go out as soon as they’re approved, unless they get a time.</p>
          <div className="cal-ls-g">{unscheduled.map((item) => <Row key={itemKey(item)} item={item} {...mark} />)}</div>
        </section>}
      </div>
      {shown && <CalendarPanel key={shown} item={calendar.publications.find((item) => itemKey(item) === shown)}
        opened={opened?.key === shown ? opened : undefined} zone={zone} onClose={close} />}
    </div>
  </div>;
}

type Mark = { selected?: string; timeOf: (item: CalendarPublication) => string; onOpen: (item: CalendarPublication) => void };

function label(item: CalendarPublication, time: string, state: CalendarState) {
  return [time, item.platform ? platformName(item.platform) : "", itemHeadline(item), stateWords[state].long].filter(Boolean).join(" · ");
}

/** One publication in a month's day: its logo, and its time and words while there is room. */
function Chip({ item, selected, timeOf, onOpen }: Mark & { item: CalendarPublication }) {
  const state = calendarState(item);
  const time = timeOf(item);
  return <button type="button" className="cal-ch" data-state={state} aria-pressed={selected === itemKey(item)}
    title={label(item, time, state)} aria-label={label(item, time, state)} onClick={() => onOpen(item)}>
    <PlatformMark platform={item.platform} size={14} />
    {state === "hold" && <PauseCircle size={13} strokeWidth={2.6} aria-hidden="true" />}
    <b>{time}</b><span>{itemHeadline(item)}</span>
  </button>;
}

function MonthGrid({ days, month, today, byDay, panel, title, more, ...mark }: Mark & {
  days: string[]; month: string; today: string | null; byDay: Map<string, CalendarPublication[]>; panel: boolean; title: string;
  more: (day: string) => string;
}) {
  // A trailing week of only the next month's days says nothing about this one.
  const weeks = Array.from({ length: days.length / 7 }, (_, index) => days.slice(index * 7, index * 7 + 7))
    .filter((week, index) => index === 0 || week.some((day) => day.startsWith(month)));
  const room = panel ? 6 : 3;
  return <div className="cal-mo" role="grid" aria-label={title}>
    <div className="cal-mo-h" role="row">{weekdays.map((day) => <span key={day} role="columnheader">{day}</span>)}</div>
    {weeks.map((week) => <div key={week[0]} className="cal-mo-w" role="row">
      {week.map((day) => {
        const items = byDay.get(day) ?? [];
        const fits = items.length > room ? items.slice(0, room - 1) : items;
        return <div key={day} role="gridcell" className="cal-dc" data-out={!day.startsWith(month) || undefined} data-today={day === today || undefined}>
          <span className="cal-dn">{Number(day.slice(8))}</span>
          {fits.length > 0 && <div className="cal-chs">{fits.map((item) => <Chip key={itemKey(item)} item={item} {...mark} />)}</div>}
          {items.length > fits.length && <Link className="cal-more" href={more(day)}>+{items.length - fits.length} more</Link>}
        </div>;
      })}
    </div>)}
  </div>;
}

function WeekColumns({ days, today, byDay, ...mark }: Mark & { days: string[]; today: string | null; byDay: Map<string, CalendarPublication[]> }) {
  return <div className="cal-wk">
    {days.map((day, index) => <section key={day} className="cal-wd" data-today={day === today || undefined} aria-label={dayHeading(day, today)}>
      <div className="cal-wd-h"><span>{weekdays[index]}</span><strong>{Number(day.slice(8))}</strong></div>
      {(byDay.get(day) ?? []).map((item) => {
        const state = calendarState(item);
        const time = mark.timeOf(item);
        return <button key={itemKey(item)} type="button" className="cal-wc" data-state={state} aria-pressed={mark.selected === itemKey(item)}
          aria-label={label(item, time, state)} onClick={() => mark.onOpen(item)}>
          <span className="cal-wc-r"><PlatformMark platform={item.platform} size={15} />
            {state === "hold" && <PauseCircle size={13} strokeWidth={2.6} aria-hidden="true" />}{time}</span>
          <span className="cal-wc-t">{itemHeadline(item)}</span>
        </button>;
      })}
    </section>)}
  </div>;
}

/** One publication on the list: its time, logo, words, where it goes, and where it stands. */
function Row({ item, selected, timeOf, onOpen }: Mark & { item: CalendarPublication }) {
  const state = calendarState(item);
  return <button type="button" className="cal-lr" data-state={state} aria-pressed={selected === itemKey(item)} onClick={() => onOpen(item)}>
    <span className="cal-lt">{timeOf(item) || "—"}</span>
    <span className="cal-ll"><PlatformMark platform={item.platform} size={17} /></span>
    <span className="cal-lx"><strong>{itemHeadline(item)}</strong><span>{item.campaignName} · {itemWhere(item, item.account === item.campaignName ? "" : item.account)}</span></span>
    <span className="cal-lp" data-state={state}>{state === "hold" && <PauseCircle size={13} strokeWidth={2.6} aria-hidden="true" />}
      <span>{stateWords[state].short}</span></span>
  </button>;
}

function ListDays({ earlier, days, unscheduled, monthName, today, ...mark }: Mark & ReturnType<typeof listDays> & {
  unscheduled: CalendarPublication[]; monthName: string; today: string | null;
}) {
  if (!earlier.length && !days.length && !unscheduled.length) return <div className="cal-ls"><p className="cal-empty">Nothing goes out in {monthName}.</p></div>;
  return <div className="cal-ls">
    {earlier.length > 0 && <details className="cal-ls-past">
      <summary><ChevronDown size={15} strokeWidth={2.6} aria-hidden="true" /><span>Earlier in {monthName}</span><em>{earlierCount(earlier)}</em></summary>
      <div className="cal-ls-g">{earlier.map((item) => <Row key={itemKey(item)} item={item} {...mark} />)}</div>
    </details>}
    {days.map(({ day, items }) => <section key={day} aria-label={dayHeading(day, today)}>
      <h3 className="cal-ls-h" data-today={day === today || undefined}><span>{dayHeading(day, today)}</span>
        <em>{items.length} {items.length === 1 ? "item" : "items"}</em></h3>
      <div className="cal-ls-g">{items.map((item) => <Row key={itemKey(item)} item={item} {...mark} />)}</div>
    </section>)}
    {unscheduled.length > 0 && <section aria-labelledby="cal-unscheduled">
      <h3 className="cal-ls-h" id="cal-unscheduled"><span>No release time yet</span><em>{unscheduled.length}</em></h3>
      <p className="cal-note">These go out as soon as they’re approved, unless they get a time.</p>
      <div className="cal-ls-g">{unscheduled.map((item) => <Row key={itemKey(item)} item={item} {...mark} />)}</div>
    </section>}
  </div>;
}
