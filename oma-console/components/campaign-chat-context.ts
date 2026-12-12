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
  /** The panel's title, "Ask the agents" unless a page names it, such as "Edit with Responder" in the draft editor. */
  heading?: string;
  /** A line under the title, such as "Changes show up in the post". */
  subheading?: string;
  /**
   * What an empty chat says first, such as why the agent wrote the draft open beside it. With `from`, it is that
   * agent's own first message at the top of the thread, and it stays there.
   */
  intro?: { title: string; text: string; from?: { name: string; role: string } };
  /** Requests to start from, put in the box with one click. */
  suggestions?: string[];
  /** The box's hint while it is empty. */
  placeholder?: string;
  /** The chat can't take the page here, so it has no button for that. */
  fixed?: boolean;
  /**
   * The chat is the page's own conversation, as on Home: it goes on under what the page shows first, with no card or
   * title of its own, and only its suggestions and box stay at the bottom of the screen.
   */
  page?: boolean;
  /** Who answers, as the page names them, such as "Team lead"; "OMA" unless set. */
  agentName?: string;
  /** The face beside the title, by role, such as "lead", in place of the megaphone. */
  face?: string;
  /** The saved chats to pick from and "New chat" under the title, as the workspace chat beside each page has them. */
  history?: boolean;
};

export const CampaignChatContext = createContext<CampaignChat | null>(null);
