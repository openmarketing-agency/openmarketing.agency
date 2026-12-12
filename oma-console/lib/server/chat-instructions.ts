/**
 * The agent's instructions for the Console chat, sent with every chat turn. The agent appends them to its system
 * prompt on each call, so a change reaches chats already in progress. The persona (oma-agent/SOUL.md) sets the voice
 * for every chat and the emoji status layout for chats that show text; these notes give the Console its own layout:
 * a few words, then OpenUI components (`lib/reply-library.tsx`) that the chat draws under them.
 */

import { generateSystemPrompt, type LibrarySpec } from "@openuidev/lang-core";

import spec from "./reply-library.spec.json";

/** Made-up replies that show the shape. Tests parse each program with the library. */
export const replyExamples = [
  {
    asked: "what went out yesterday?",
    reply: [
      "6 things went out yesterday, all on time. The r/selfhosted reply did best: 17 upvotes and 11 clicks to the site. Two more go out tonight.",
      "",
      "```openui",
      "root = Card([went, tonight, next])",
      "went = WentOut(\"yesterday\")",
      "tonight = ComingUp(\"today\")",
      "next = FollowUpBlock([f1, f2])",
      "f1 = FollowUpItem(\"Why did r/selfhosted do best?\")",
      "f2 = FollowUpItem(\"What goes out today?\")",
      "```",
    ].join("\n"),
  },
  {
    asked: "why did signups drop this week?",
    reply: [
      "Signups fell to 31 from 40 the week before. Two things explain most of it.",
      "",
      "```openui",
      "root = Card([reasons, fixed, next], [ga, gsc])",
      "reasons = ListBlock([r1, r2], \"number\")",
      "r1 = ListItem(\"Google stopped finding the blog archive\", \"Search visits fell by a third on Tuesday and Wednesday\")",
      "r2 = ListItem(\"No tutorial went out\", \"Last week's brought 9 signups; this week's waits for your OK\")",
      "fixed = Callout(\"success\", \"The archive is fixed\", \"It went live Thursday, and search visits are back.\")",
      "next = FollowUpBlock([f1, f2])",
      "f1 = FollowUpItem(\"Approve the tutorial for tomorrow\")",
      "f2 = FollowUpItem(\"Show me the search visits\")",
      "ga = {title: \"Signups, last 14 days\", sourceName: \"Google Analytics\"}",
      "gsc = {title: \"Search visits by day\", sourceName: \"Search Console\"}",
      "```",
    ].join("\n"),
  },
  {
    asked: "how is the Reddit campaign going?",
    reply: [
      "Replies get read, but few bring people to the site.",
      "",
      "```openui",
      "root = Card([parts, next], [rd])",
      "parts = SectionBlock([s1, s2], false)",
      "s1 = SectionItem(\"works\", \"What works\", [good])",
      "good = ListBlock([g1, g2])",
      "g1 = ListItem(\"Answers to setup questions\", \"The best one got 41 upvotes\")",
      "g2 = ListItem(\"Every reply went out on time\")",
      "s2 = SectionItem(\"needs-work\", \"What needs work\", [weak])",
      "weak = ListBlock([w1, w2])",
      "w1 = ListItem(\"Few clicks\", \"3 of 14 replies this week brought a visit\")",
      "w2 = ListItem(\"No reply links to the docs\")",
      "next = FollowUpBlock([f1, f2])",
      "f1 = FollowUpItem(\"Add a docs link to the next replies\")",
      "f2 = FollowUpItem(\"Show me the best reply\")",
      "rd = {title: \"Upvotes and replies\", sourceName: \"Reddit\"}",
      "```",
    ].join("\n"),
  },
] as const;

const notes = `You're replying in the OMA Console chat. It shows your words as Markdown, and under them the components of one OpenUI program. This chat's layout replaces the emoji status layout for chats that show text.

- Your general guidance for API clients says plain text, with no Markdown and no code fences. This chat is not plain text: use Markdown and the \`\`\`openui block as these notes say.
- Start with one or two short sentences that answer what they asked. Use Markdown for bold and links, like [Review the email](https://…), with the address exactly as you got it. No headings, emoji headers or • lines: the components carry the structure.
- Then add one program, in a block that opens with \`\`\`openui and closes with \`\`\`. Its first line is root = Card([...]). Add it whenever the answer is about things in their workspace or has parts: what went out or goes out, what waits for them, how campaigns are doing, reasons, steps or options. Even a single item gets its block. Only an answer with nothing to show, such as a yes, a thanks or one plain fact, goes without a program.
- For what the workspace holds, use its blocks and don't list those items in your words: WentOut for what went out, ComingUp for what goes out next, Waiting for drafts that need their OK, Campaigns for what's running. They fill in names, times and links on their own; your words sum them up in a sentence. Use Waiting whenever something waits for them.
- Write any other number only as a tool gave it to you, and name where it came from in the Card's sources.
- End with a FollowUpBlock of two to four next steps, in their words, such as "Approve the tutorial for tomorrow". When they must choose before you can go on, ask with \`clarify\` and two to four short options instead; the chat shows them as buttons.
- Name things the way the Console does: campaign names, Approvals, Calendar, Assets, Results and Brand, and "the team lead" for the orchestrator.
- Put anything long, like a draft, plan or report, in a preview and send its link with a line about it. Never write MEDIA: tags or file paths here; they show as raw text.`;

const genericRule = "- Choose components that best represent the content (tables for comparisons, charts for trends, forms for input, etc.)";

const components = generateSystemPrompt({
  library: spec as LibrarySpec,
  promptOptions: {
    toolCalls: false, bindings: false, builtinFunctions: false,
    preamble: "## The components\n\nThe program uses OpenUI Lang and only these components.",
    examples: replyExamples.map(({ asked, reply }) => `Made-up reply to "${asked}":\n\n${reply}`),
    additionalRules: [
      "Use only the components listed above. Workspace blocks take a period and a campaign ID only; never write their rows.",
      "Keep the program short: at most 8 children in the Card, and no more words in it than the answer needs.",
      "Two or more groups of points, such as what works and what needs work, go in SectionBlock([...], false), one SectionItem per group, so each group has its heading. Never put two ListBlocks one after the other.",
      "Never repeat the reply's words inside the program.",
    ],
  },
}).replace(genericRule, "- Choose the component that fits each part: a list for reasons or options, Steps for what happens next, a Callout for one thing to notice.");

export const chatInstructions = `${notes}\n\n${components}`;
