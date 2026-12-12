"use client";

/**
 * The OpenUI components a team-lead reply in the Console can carry. Names, props and their order are OpenUI's own
 * where OpenUI has the component: words and structure from its chat library, numbers and charts from its dashboard
 * library (the parts campaign Results use, in the same Harbor theme). The rest are OMA's: blocks that read the
 * workspace by ID and period, so the names, times, links and pictures they show are never written by the model, and
 * a few for media and quotes. The drawings are in `components/reply-blocks.tsx` and `components/reply-media.tsx`.
 */

import { library as dashboard } from "@openuidev/dashboard-library";
import { createLibrary, defineComponent, type ElementNode } from "@openuidev/react-lang";
import type { ComponentType, ReactNode } from "react";
import { z } from "zod/v4";

import {
  CampaignBlock, CampaignsBlock, ComingUpBlock, listIcons, NeedsYouBlock, ReplyCallout, ReplyCard, ReplyFollowUps, ReplyHeader,
  ReplyList, ReplySections, ReplySteps, ReplyTags, ReplyText, WaitingBlock, WentOutBlock,
} from "@/components/reply-blocks";
import { AssetBlock, PublicationBlock, ReplyCode, ReplyGallery, ReplyQuote, ReplyTabs, ReplyVideo } from "@/components/reply-media";
import { nextPeriods, pastPeriods } from "@/lib/reply-blocks";

const words = (max: number) => z.string().max(max);
const slug = z.string().max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

/** The props of each child of one kind that has its required words, so a part still streaming in shows nothing yet. */
function childProps<T>(value: unknown, typeName: string, required: keyof T): T[] {
  return (Array.isArray(value) ? value : []).flatMap((node) => {
    const element = node as ElementNode | null;
    const props = element?.type === "element" && element.typeName === typeName ? element.props as T : null;
    return props && typeof props[required] === "string" && props[required] ? [props] : [];
  });
}
const campaignId = slug.describe("A campaign's ID, such as \"launch-week\".");

/* Words */

const CardHeader = defineComponent({
  name: "CardHeader",
  description: "A short title, and a subtitle under it. Use one at most, at the top, and only when the reply has several parts.",
  props: z.object({ title: words(80).optional(), subtitle: words(160).optional() }),
  component: ({ props }) => <ReplyHeader title={props.title} subtitle={props.subtitle} />,
});

const TextContent = defineComponent({
  name: "TextContent",
  description: "A few plain sentences. Supports bold, italics and links. size small for a side note.",
  props: z.object({ text: words(1200), size: z.enum(["small", "default", "large", "small-heavy", "large-heavy"]).optional() }),
  component: ({ props }) => <ReplyText text={props.text} size={props.size} />,
});

const Callout = defineComponent({
  name: "Callout",
  description: "One thing to notice, with a title and a sentence: success for a win, warning for a risk, error for something broken, info for news.",
  props: z.object({ variant: z.enum(["info", "warning", "error", "success", "neutral"]), title: words(80), description: words(400) }),
  component: ({ props }) => <ReplyCallout variant={props.variant} title={props.title} description={props.description} />,
});

const iconNames = Object.keys(listIcons) as [string, ...string[]];

const ListItem = defineComponent({
  name: "ListItem",
  description: "One item of a ListBlock: a few words, an optional subtitle with a detail or one or two numbers, and an optional icon: check for done or good, x for missing or bad, alert for a risk, trending-up or trending-down for a change, or one that names its subject.",
  props: z.object({ title: words(120), subtitle: words(200).optional(), icon: z.enum(iconNames).optional() }),
  component: () => null,
});

const ListBlock = defineComponent({
  name: "ListBlock",
  description: "Items such as findings, points or options, with a dot or their icon each. variant number numbers them, only when their order matters, as in a ranking.",
  props: z.object({ items: z.array(ListItem.ref).min(1).max(8), variant: z.enum(["number"]).optional() }),
  component: ({ props }) => <ReplyList items={childProps<{ title: string; subtitle?: string; icon?: string }>(props.items, "ListItem", "title")}
    variant={props.variant} />,
});

const StepsItem = defineComponent({
  name: "StepsItem",
  description: "One step: what happens, and a short detail such as who does it or when.",
  props: z.object({ title: words(80), details: words(240) }),
  component: () => null,
});

const Steps = defineComponent({
  name: "Steps",
  description: "What happens next, in order.",
  props: z.object({ items: z.array(StepsItem.ref).min(1).max(6) }),
  component: ({ props }) => <ReplySteps items={childProps<{ title: string; details: string }>(props.items, "StepsItem", "title")} />,
});

const TagBlock = defineComponent({
  name: "TagBlock",
  description: "Short labels, such as channels, communities or words to avoid.",
  props: z.object({ tags: z.array(words(40)).min(1).max(12), size: z.enum(["sm", "md", "lg"]).optional() }),
  component: ({ props }) => <ReplyTags tags={props.tags} size={props.size} />,
});

const Quote = defineComponent({
  name: "Quote",
  description: "Words someone else wrote, exactly as a tool gave them, such as a comment, a review or a reply, with who wrote them, where, and its link.",
  props: z.object({ text: words(600), author: words(80).optional(), source: words(80).optional(), url: z.string().max(500).optional() }),
  component: ({ props }) => <ReplyQuote text={props.text} author={props.author} source={props.source} url={props.url} />,
});

const CodeBlock = defineComponent({
  name: "CodeBlock",
  description: "Text the person pastes exactly, such as a redirect rule, a meta tag or a DNS record, with a Copy button. language names it, such as \"html\" or \"nginx\".",
  props: z.object({ language: words(30), codeString: words(4000) }),
  component: ({ props }) => <ReplyCode language={props.language} code={props.codeString} />,
});

/* Numbers: the dashboard parts campaign Results use, with notes for the chat, where they sit in a Chart, not a dashboard. */

/** The dashboard part with the chat's own note. The copy keeps its schema and ref, as Results' copies do. */
function noted<T extends { description: string }>(base: T, description: string): T {
  return { ...base, description };
}

const shared = dashboard.components;
type View = ComponentType<{ props: Record<string, unknown>; renderNode: (value: unknown) => ReactNode }>;

/**
 * The dashboard's own root, around one part: it adds the parts' style classes, the theme and the compare state, which
 * the parts read and which only the root provides. Its page padding is taken off in `reply-blocks.css`.
 */
const DashboardRoot = shared.Dashboard.component as View;
function InDashboard({ children }: { children: ReactNode }) {
  return <div className="rb-chart"><DashboardRoot props={{ children: [children] }} renderNode={() => children} /></div>;
}

const KpisView = shared.Kpis.component as View;
const d = {
  Kpis: { ...noted(shared.Kpis, "A row of 2 to 6 headline numbers as tiles, each with its change."),
    component: ((input) => <InDashboard><KpisView {...input} /></InDashboard>) as typeof shared.Kpis.component },
  Kpi: noted(shared.Kpi, "One headline number, only inside Kpis. value is the raw number with its format; previous is the same measure one period earlier, so the tile shows the change. hint is a short subtitle. chart is at most one Trend, Progress, Split or States. A short text value, such as a status, takes no format or previous."),
  Trend: noted(shared.Trend, "A Kpi's sparkline: 7 to 13 points, oldest first."),
  Progress: noted(shared.Progress, "A Kpi's progress toward its target."),
  Split: noted(shared.Split, "What a Kpi's total is made of: up to 3 parts, one label and one value each."),
  States: noted(shared.States, "A Kpi's status per period: one dot each, null for no data."),
  TimeSeries: noted(shared.TimeSeries, "A number over days or weeks: labels are the days, one Series per line. type \"bar\" for counts per day, \"area\" for volumes. markers flag events such as a launch."),
  Bars: noted(shared.Bars, "Numbers across items, such as visits per channel. Horizontal (the default) suits long labels."),
  Series: noted(shared.Series, "One line or set of bars: its name and one value per label, null for a gap."),
  Reference: noted(shared.Reference, "A target line on a chart, such as Reference(\"Goal\", 40)."),
  Marker: noted(shared.Marker, "An event on a TimeSeries at one of its labels, such as Marker(\"Launch\", \"Nov 12\")."),
  Donut: noted(shared.Donut, "Parts of a whole, up to 8, with the total in the middle."),
  Funnel: noted(shared.Funnel, "Steps where people drop off, such as visits, signups and paid plans, with the rate between each."),
  Leaderboard: noted(shared.Leaderboard, "A ranked list with bars, such as the top pages, posts or channels. limit keeps the top N."),
  Goal: noted(shared.Goal, "Progress toward a target; stack several in one Chart. For one headline number with a target, use a Kpi with Progress."),
  Table: noted(shared.Table, "Several numbers per item, sortable. Each Column holds one value per row."),
  Column: noted(shared.Column, "One column of a Table: its label and one value per row. kind: primary for the bold first column such as a name, number, bar for a number with a bar, delta for a change coloured by goodWhen, badge for a status, chip for a category, date as \"2026-11-08\", link for an address, progress for 0 to 100."),
  Card: shared.Card,
};
const DashboardCard = d.Card.component as View;

const Chart = defineComponent({
  name: "Chart",
  description: "One chart with its title, and a subtitle for its period or unit: TimeSeries for a number over days or weeks, Bars to compare items, Donut for parts of a whole, Funnel for steps where people drop off, Leaderboard for a top list, Goal for progress toward targets, Table for several numbers per item.",
  props: z.object({
    title: words(80),
    content: z.array(z.union([d.TimeSeries.ref, d.Bars.ref, d.Donut.ref, d.Funnel.ref, d.Leaderboard.ref, d.Goal.ref, d.Table.ref])).min(1).max(3),
    subtitle: words(120).optional(),
  }),
  component: ({ props, renderNode }) => <InDashboard>
    <DashboardCard props={{ title: props.title, subtitle: props.subtitle, content: props.content, width: "full" }} renderNode={renderNode} />
  </InDashboard>,
});

/* Media: pictures come from the workspace or from YouTube's stills, never from an address the model writes. */

const Video = defineComponent({
  name: "Video",
  description: "A video as its still with a play mark, its title and a short detail such as its views, opening it in a new tab. url is its YouTube link as a tool gave it.",
  props: z.object({ url: z.string().max(500), title: words(120), detail: words(120).optional() }),
  component: ({ props }) => <ReplyVideo url={props.url} title={props.title} detail={props.detail} />,
});

const Asset = defineComponent({
  name: "Asset",
  description: "Something the agents made, shown as itself from Assets: a picture, a video or a page, opening its preview. campaign and name as the preview's folder names them.",
  props: z.object({ campaign: campaignId, name: slug.describe("The preview's name, such as \"launch-thumbnail\".") }),
  component: ({ props }) => <AssetBlock campaign={props.campaign} name={props.name} />,
});

const Publication = defineComponent({
  name: "Publication",
  description: "One post, email or reply drawn the way it looks where it goes out, with its status, filled by the Console. While it waits for the person's OK it carries Approve, Ask for changes and Edit, so they can approve it here. For \"show me tomorrow's post\", or one draft you ask them to approve. id is the publication's ID.",
  props: z.object({ campaign: campaignId, id: z.string().max(64).regex(/^[A-Za-z0-9_-]+$/) }),
  component: ({ props }) => <PublicationBlock campaign={props.campaign} id={props.id} />,
});

const Gallery = defineComponent({
  name: "Gallery",
  description: "Two to six Videos or Assets side by side, such as a campaign's videos or the thumbnails to choose from.",
  props: z.object({ items: z.array(z.union([Video.ref, Asset.ref])).min(2).max(6) }),
  component: ({ props, renderNode }) => <ReplyGallery>{renderNode(props.items)}</ReplyGallery>,
});

/* Workspace facts: the Console fills these from the workspace. */

const WentOut = defineComponent({
  name: "WentOut",
  description: "What went out in a period, as rows the Console fills from the workspace: each post, email or reply, its campaign, its time and its live link. For \"what went out yesterday?\". campaign narrows it to one campaign.",
  props: z.object({ period: z.enum(pastPeriods), campaign: campaignId.optional() }),
  component: ({ props }) => <WentOutBlock period={props.period} campaign={props.campaign} />,
});

const ComingUp = defineComponent({
  name: "ComingUp",
  description: "What is approved and goes out in a period, as rows the Console fills: each item, its campaign and its time. For \"what's going out tomorrow?\".",
  props: z.object({ period: z.enum(nextPeriods), campaign: campaignId.optional() }),
  component: ({ props }) => <ComingUpBlock period={props.period} campaign={props.campaign} />,
});

const Waiting = defineComponent({
  name: "Waiting",
  description: "The drafts waiting for the person's OK, as rows filled by the Console. Review opens a draft in the chat, with Approve and Ask for changes. Use it whenever drafts wait for them.",
  props: z.object({ campaign: campaignId.optional() }),
  component: ({ props }) => <WaitingBlock campaign={props.campaign} />,
});

const NeedsYou = defineComponent({
  name: "NeedsYou",
  description: "The tasks an agent stopped on that wait for the person: a question, a review or a step only they can take, filled by the Console. Answer opens a stopped task in the chat, with the answers its agent offered. Use it whenever such a task waits for them.",
  props: z.object({ campaign: campaignId.optional() }),
  component: ({ props }) => <NeedsYouBlock campaign={props.campaign} />,
});

const Campaign = defineComponent({
  name: "Campaign",
  description: "One campaign at a glance, filled by the Console: running or paused, how much went out in the last 7 days, what goes out next, and what waits for the person.",
  props: z.object({ campaign: campaignId }),
  component: ({ props }) => <CampaignBlock campaign={props.campaign} />,
});

const Campaigns = defineComponent({
  name: "Campaigns",
  description: "Every campaign with whether it is running or paused, filled by the Console. For \"what's running?\".",
  props: z.object({}),
  component: () => <CampaignsBlock />,
});

/* Structure */

/** What a section or a tab can hold: everything but sections, tabs and the follow-up chips, which end the reply. */
const partContent = [
  CardHeader, TextContent, Callout, ListBlock, Steps, TagBlock, Quote, CodeBlock, d.Kpis, Chart, Video, Gallery, Asset, Publication,
  WentOut, ComingUp, Waiting, NeedsYou, Campaign, Campaigns,
];

const SectionItem = defineComponent({
  name: "SectionItem",
  description: "One section of a SectionBlock: an ID, its heading, and its content.",
  props: z.object({ value: words(40), trigger: words(80), content: z.array(z.union(partContent.map((block) => block.ref))).min(1).max(6) }),
  component: () => null,
});

const SectionBlock = defineComponent({
  name: "SectionBlock",
  description: "Parts of a longer answer under their own headings. isFoldable true (the default) folds all but the first.",
  props: z.object({ sections: z.array(SectionItem.ref).min(2).max(5), isFoldable: z.boolean().optional() }),
  component: ({ props, renderNode }) => <ReplySections foldable={props.isFoldable}
    sections={childProps<{ trigger: string; content: unknown }>(props.sections, "SectionItem", "trigger").map((section) => ({
      trigger: section.trigger, content: renderNode(section.content),
    }))} />,
});

const TabItem = defineComponent({
  name: "TabItem",
  description: "One tab of Tabs: an ID, its label, and its content.",
  props: z.object({ value: words(40), trigger: words(40), content: z.array(z.union(partContent.map((block) => block.ref))).min(1).max(4) }),
  component: () => null,
});

const Tabs = defineComponent({
  name: "Tabs",
  description: "Two to four alternatives the person compares one at a time, such as one draft per channel or three subject lines.",
  props: z.object({ items: z.array(TabItem.ref).min(2).max(4) }),
  component: ({ props, renderNode }) => <ReplyTabs
    tabs={childProps<{ trigger: string; content: unknown }>(props.items, "TabItem", "trigger").map((tab) => ({
      trigger: tab.trigger, content: renderNode(tab.content),
    }))} />,
});

const FollowUpItem = defineComponent({
  name: "FollowUpItem",
  description: "A next message the person may want to send, in their own words, such as \"Pause X this week\".",
  props: z.object({ text: words(60) }),
  component: () => null,
});

const FollowUpBlock = defineComponent({
  name: "FollowUpBlock",
  description: "Two to four next steps as chips at the end of the reply. A click sends the chip's text as the person's next message.",
  props: z.object({ items: z.array(FollowUpItem.ref).min(1).max(4) }),
  component: ({ props }) => <ReplyFollowUps items={childProps<{ text: string }>(props.items, "FollowUpItem", "text").map(({ text }) => text)} />,
});

const Card = defineComponent({
  name: "Card",
  description: "The components under the reply's words, top to bottom. sources lists where facts came from, such as Google "
    + "Analytics. A source's url is a web address, or for a fact from the workspace the Console page that shows it: /brand "
    + "(brand profile and research), /brand/playbook (playbook and strategy), /brand/assets, /campaigns/<campaign id>, "
    + "/calendar, /approvals or /tasks.",
  props: z.object({
    children: z.array(z.union([...partContent, SectionBlock, Tabs, FollowUpBlock].map((block) => block.ref))).min(1).max(8),
    sources: z.array(z.object({ url: z.string().max(500).optional(), title: words(80), sourceName: words(60) })).max(6).optional(),
  }),
  component: ({ props, renderNode }) => {
    // A part the program couldn't build, such as a name with a hyphen in it ("at-risk" reads as a sum), comes through
    // as a bare value: leave it out, and the card too when that was all it had.
    const parts = (props.children as unknown[]).filter((child) => typeof child === "object" && child !== null);
    return parts.length || props.sources?.length ? <ReplyCard sources={props.sources}>{renderNode(parts)}</ReplyCard> : null;
  },
});

export const replyLibrary = createLibrary({
  root: "Card",
  componentGroups: [
    { name: "Words", components: ["CardHeader", "TextContent", "Callout", "ListBlock", "ListItem", "Steps", "StepsItem", "TagBlock", "Quote", "CodeBlock"] },
    { name: "Numbers", components: ["Kpis", "Kpi", "Trend", "Progress", "Split", "States", "Chart", "TimeSeries", "Bars", "Series", "Reference", "Marker", "Donut", "Funnel", "Leaderboard", "Goal", "Table", "Column"] },
    { name: "Media", components: ["Video", "Gallery", "Asset", "Publication"] },
    { name: "Workspace facts", components: ["WentOut", "ComingUp", "Waiting", "NeedsYou", "Campaign", "Campaigns"] },
    { name: "Structure", components: ["Card", "SectionBlock", "SectionItem", "Tabs", "TabItem", "FollowUpBlock", "FollowUpItem"] },
  ],
  components: [
    Card, CardHeader, TextContent, Callout, ListBlock, ListItem, Steps, StepsItem, TagBlock, Quote, CodeBlock,
    d.Kpis, d.Kpi, d.Trend, d.Progress, d.Split, d.States, Chart, d.TimeSeries, d.Bars, d.Series, d.Reference, d.Marker, d.Donut,
    d.Funnel, d.Leaderboard, d.Goal, d.Table, d.Column,
    Video, Gallery, Asset, Publication,
    WentOut, ComingUp, Waiting, NeedsYou, Campaign, Campaigns,
    SectionBlock, SectionItem, Tabs, TabItem, FollowUpBlock, FollowUpItem,
  ],
});
