# The brand's own Discord server: channel rules

Checked 2026-11-24.

## Who publishes
The publisher uses the bot the brand installed on its own server. New announcements and replies follow the campaign's publication mode. OMA never uses a personal account; self-bots and user-bots are banned.

## Rules
- The bot posts in the server's own channels. No direct messages a member didn't ask for, and no DMs unrelated to the bot's function, such as advertising.
- Don't automate messages just to keep the server looking active.
- The bot says it's a bot, answers from the docs and the brand's own knowledge, links sources, and hands off to a person when it isn't sure.
- Never ask for or accept login credentials.
- Follow the server's own rules and Discord's Community Guidelines. Members under 13 aren't allowed on Discord.

## Limits
- Announcements: at most 1 a day.
- DMs to members who didn't ask: 0.

## Formats and media
- Messages are at most 2,000 characters, with up to 10 attachments.
- Use threads for long answers and events for scheduled sessions.

## When the platform says no
Kinds are explained in `references/social-publishing.md`.

| What happens | Kind | What to do |
|---|---|---|
| Too many requests (the response says how long to wait) | wait | `retry` after that time |
| Slow mode in the channel | wait | `retry` after the slow-mode delay |
| Missing access or permission in the channel | setup | Finish with `next_step: reconnect` |
| The member doesn't accept DMs from server members | not allowed | Reply in the channel or thread instead |

## Public questions
- Answer in the channel or a thread so others can find it.
- Move to DMs only for account or order details, and only when the member agrees.

## What the review shows
Every review or approval request shows the message as it will appear in the channel, with any embed, image or button. Publish it as one asset and attach the screenshot. Name it in the draft's `preview`.

## Sources to re-check
- Discord Developer Policy: https://support-dev.discord.com/hc/en-us/articles/8563934450327
- Discord Community Guidelines: https://discord.com/guidelines
- Discord Platform Manipulation Policy: https://discord.com/safety/platform-manipulation-policy-explainer
