/**
 * How a campaign's Overview holds its chat: as "Ask the agents" beside what needs the reviewer, with the crew's faces,
 * a way to take the page, and a draft to talk about ("Ask for changes").
 */

"use client";

import { createContext } from "react";

export type ChatAbout = {
  /** What the chip names, such as "Reply in r/selfhosted". */
  label: string;
  /** Sent ahead of the person's words, so the agents know exactly what they mean. */
  prefix: string;
  /** Changes each time it's asked for, so asking again about the same draft brings the chip back. */
  key: number;
};

export type CampaignChat = {
  /** The campaign's agents by role label, the lead first. */
  crew: string[];
  /** The chat takes the page. */
  expanded: boolean;
  toggleExpanded: () => void;
  about?: ChatAbout;
};

export const CampaignChatContext = createContext<CampaignChat | null>(null);
