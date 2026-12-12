"use client";

/**
 * The OpenUI blocks a team-lead message can carry. A message names campaigns and drafts only by their IDs
 * (`ConnectAccounts("launch-week")`); the blocks draw everything else from the workspace through `ChatBlockContext`.
 * So the model chooses which block to show and never writes a block's words, numbers or buttons, and the same block
 * reads the same on Home and in the chat.
 */

import { createLibrary, defineComponent } from "@openuidev/react-lang";
import { z } from "zod/v4";

import {
  CampaignsWaiting, ConnectAccounts, DraftPreview, GroundRules, PlaceMap, SettingChoice, SetupProgress, Tip,
} from "@/components/chat-blocks";

const campaignId = z.string().max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).describe("A campaign's ID, such as \"launch-week\".");
const publicationId = z.string().regex(/^[a-f0-9]{32}$/).describe("A draft's 32-character ID.");

const SetupProgressBlock = defineComponent({
  name: "SetupProgress",
  description: "Each campaign of the plan as it is set up: ready, being briefed, or next in line. Use while setup runs.",
  props: z.object({}),
  component: () => <SetupProgress />,
});

const ConnectAccountsBlock = defineComponent({
  name: "ConnectAccounts",
  description: "One campaign's accounts, each connected or with Connect, then Start once it can run.",
  props: z.object({ campaign: campaignId }),
  component: ({ props }) => <ConnectAccounts campaignId={props.campaign} />,
});

const CampaignsWaitingBlock = defineComponent({
  name: "CampaignsWaiting",
  description: "Campaigns that can wait, each with what it still needs and a way to do it.",
  props: z.object({ campaigns: z.array(campaignId).min(1).max(12) }),
  component: ({ props }) => <CampaignsWaiting campaignIds={props.campaigns} />,
});

const SettingChoiceBlock = defineComponent({
  name: "SettingChoice",
  description: "One ground rule inside GroundRules: what needs the person's OK, the monthly AI budget, or where to reach them.",
  props: z.object({ setting: z.enum(["approvals", "budget", "reach"]) }),
  component: ({ props }) => <SettingChoice setting={props.setting} />,
});

const GroundRulesBlock = defineComponent({
  name: "GroundRules",
  description: "The ground rules as one form with Save: SettingChoice blocks, each setting once.",
  props: z.object({ settings: z.array(SettingChoiceBlock.ref).min(1).max(3) }),
  component: ({ props, renderNode }) => <GroundRules>{renderNode(props.settings)}</GroundRules>,
});

const DraftPreviewBlock = defineComponent({
  name: "DraftPreview",
  description: "A draft shown the way it will look, with Approve, Ask for changes and Edit; once approved or sent on its own, when it goes or went out.",
  props: z.object({ campaign: campaignId, publication: publicationId }),
  component: ({ props }) => <DraftPreview campaignId={props.campaign} publicationId={props.publication} />,
});

const TipBlock = defineComponent({
  name: "Tip",
  description: "A tip that shows once per person, beside what it explains. approving: how Approve, Ask for changes and Edit work.",
  props: z.object({ tip: z.enum(["approving"]) }),
  component: ({ props }) => <Tip tip={props.tip} />,
});

const PlaceMapBlock = defineComponent({
  name: "PlaceMap",
  description: "Places in OMA as tiles to open: approvals, calendar, assets, brand, results.",
  props: z.object({ places: z.array(z.enum(["approvals", "calendar", "assets", "brand", "results"])).min(1).max(4) }),
  component: ({ props }) => <PlaceMap places={props.places} />,
});

const messageBlocks = [
  SetupProgressBlock, ConnectAccountsBlock, CampaignsWaitingBlock, GroundRulesBlock, DraftPreviewBlock, TipBlock, PlaceMapBlock,
];

const BlocksBlock = defineComponent({
  name: "Blocks",
  description: "The blocks under a message's words, top to bottom.",
  props: z.object({ blocks: z.array(z.union(messageBlocks.map((block) => block.ref))).min(1).max(4) }),
  component: ({ props, renderNode }) => <div className="cb-stack">{renderNode(props.blocks)}</div>,
});

export const chatLibrary = createLibrary({
  root: "Blocks",
  componentGroups: [
    { name: "Setup", components: ["SetupProgress", "ConnectAccounts", "CampaignsWaiting", "GroundRules", "SettingChoice"] },
    { name: "Drafts", components: ["DraftPreview", "Tip"] },
    { name: "Places", components: ["PlaceMap", "Blocks"] },
  ],
  components: [...messageBlocks, SettingChoiceBlock, BlocksBlock],
});
