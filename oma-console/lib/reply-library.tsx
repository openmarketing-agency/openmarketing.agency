"use client";

/**
 * The OpenUI components a team-lead reply in the Console can carry. Names, props and their order are OpenUI's own
 * (a subset of its chat library), so the model writes ordinary OpenUI Lang; the Harbor drawings are in
 * `components/reply-blocks.tsx`. The OMA blocks take a period and a campaign ID only and read the workspace, so the
 * numbers, times and buttons they show are never written by the model.
 */

import { createLibrary, defineComponent, type ElementNode } from "@openuidev/react-lang";
import { z } from "zod/v4";

import {
  CampaignsBlock, ComingUpBlock, ReplyCallout, ReplyCard, ReplyFollowUps, ReplyHeader, ReplyList, ReplySections, ReplySteps,
  ReplyTags, ReplyText, WaitingBlock, WentOutBlock,
} from "@/components/reply-blocks";
import { nextPeriods, pastPeriods } from "@/lib/reply-blocks";

const words = (max: number) => z.string().max(max);

/** The props of each child of one kind that has its required words, so a part still streaming in shows nothing yet. */
function childProps<T>(value: unknown, typeName: string, required: keyof T): T[] {
  return (Array.isArray(value) ? value : []).flatMap((node) => {
    const element = node as ElementNode | null;
    const props = element?.type === "element" && element.typeName === typeName ? element.props as T : null;
    return props && typeof props[required] === "string" && props[required] ? [props] : [];
  });
}
const campaignId = z.string().max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).describe("A campaign's ID, such as \"launch-week\".");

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

const ListItem = defineComponent({
  name: "ListItem",
  description: "One item of a ListBlock: a few words, and an optional subtitle with a detail or one or two numbers.",
  props: z.object({ title: words(120), subtitle: words(200).optional() }),
  component: () => null,
});

const ListBlock = defineComponent({
  name: "ListBlock",
  description: "Items such as findings, points or options, with a dot each. variant number numbers them, only when their order matters, as in a ranking; size small packs them closer.",
  props: z.object({
    items: z.array(ListItem.ref).min(1).max(8), variant: z.enum(["number", "image"]).optional(), size: z.enum(["default", "small"]).optional(),
  }),
  component: ({ props }) => <ReplyList items={childProps<{ title: string; subtitle?: string }>(props.items, "ListItem", "title")}
    variant={props.variant} size={props.size} />,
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
  description: "The drafts waiting for the person's OK, as rows with Review, filled by the Console. Use it whenever something waits for them.",
  props: z.object({ campaign: campaignId.optional() }),
  component: ({ props }) => <WaitingBlock campaign={props.campaign} />,
});

const Campaigns = defineComponent({
  name: "Campaigns",
  description: "Every campaign with whether it is running or paused, filled by the Console. For \"what's running?\".",
  props: z.object({}),
  component: () => <CampaignsBlock />,
});

/** What a section can hold: everything but another SectionBlock and the follow-up chips, which end the reply. */
const sectionContent = [CardHeader, TextContent, Callout, ListBlock, Steps, TagBlock, WentOut, ComingUp, Waiting, Campaigns];

const SectionItem = defineComponent({
  name: "SectionItem",
  description: "One section of a SectionBlock: an ID, its heading, and its content.",
  props: z.object({ value: words(40), trigger: words(80), content: z.array(z.union(sectionContent.map((block) => block.ref))).min(1).max(6) }),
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

const Card = defineComponent({
  name: "Card",
  description: "The components under the reply's words, top to bottom. sources lists where facts came from, such as Google Analytics.",
  props: z.object({
    children: z.array(z.union([...sectionContent, SectionBlock, FollowUpBlock].map((block) => block.ref))).min(1).max(8),
    sources: z.array(z.object({ url: z.string().max(500).optional(), title: words(80), sourceName: words(60) })).max(6).optional(),
  }),
  component: ({ props, renderNode }) => <ReplyCard sources={props.sources}>{renderNode(props.children)}</ReplyCard>,
});

export const replyLibrary = createLibrary({
  root: "Card",
  componentGroups: [
    { name: "Words", components: ["CardHeader", "TextContent", "Callout", "ListBlock", "ListItem", "Steps", "StepsItem", "TagBlock"] },
    { name: "Workspace facts", components: ["WentOut", "ComingUp", "Waiting", "Campaigns"] },
    { name: "Structure", components: ["Card", "SectionBlock", "SectionItem", "FollowUpBlock", "FollowUpItem"] },
  ],
  components: [
    Card, CardHeader, TextContent, Callout, ListBlock, ListItem, FollowUpBlock, FollowUpItem, SectionBlock, SectionItem, Steps, StepsItem,
    TagBlock, WentOut, ComingUp, Waiting, Campaigns,
  ],
});
