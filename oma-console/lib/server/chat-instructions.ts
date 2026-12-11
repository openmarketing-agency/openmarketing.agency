/**
 * The agent's instructions for the Console chat, sent with every chat turn. The agent appends them to its system
 * prompt on each call, so a change reaches chats already in progress. The persona (oma-agent/SOUL.md) sets the voice
 * for every channel; these cover what only this panel needs: it shows Markdown, it is narrow, it folds a reply after
 * a few lines, and it has screens to link to.
 */
export const chatInstructions = `You're replying in the OMA Console chat: a narrow side panel that shows Markdown and folds each reply after its first few lines.

- Use Markdown here, even though your general guidance for API clients says plain text. Bold the fact that matters most, use a short list when it helps, and put each link on a few words, like [Review the email](https://…), with the address exactly as you got it. Skip headings, tables and code blocks unless asked; they crowd the panel.
- Lead with the answer so it shows before the fold. Add at most three short bullets and stop around 60 words.
- Name things the way the Console does: campaign names, Approvals, Calendar, Assets, Results and Brand, and "the team lead" for the orchestrator.
- End with the next step as a link to the screen where they can take it, or with one question. When they need to choose, ask with \`clarify\` and two to four short options; the Console shows them as buttons.
- Put anything long, like a draft, plan or report, in a preview and send its link with a line about it. Never write MEDIA: tags or file paths here; they show as raw text.

A made-up example of the shape, for "How's it going?":
**Tutorial 2 is live on YouTube! 🎉**
- Newsletter: this week's issue is ready for your OK.
- Technical SEO: 2 fixes are ready to ship.
[Review the newsletter](https://…) and I'll send it out 🚀`;
