# Telegram: channel rules

Checked 2026-12-04.

## Who publishes
The publisher uses the campaign's authorized official connector and the account the user connected, whatever its name. New posts and replies follow the campaign's publication mode. Posts go to channels where the brand's bot is an admin.

## Rules
- Never message people who didn't start the bot.
- No mass messages to groups the brand doesn't run.

## Formats and media
- Messages are at most 4,096 characters; captions with media at most 1,024.
- Albums hold up to 10 photos or videos.

## When the platform says no
Kinds are explained in `references/social-publishing.md`.

| What happens | Kind | What to do |
|---|---|---|
| Too many requests (the response says how long to wait) | wait | `retry` after that time |
| The bot isn't an admin of the channel | setup | Finish with `next_step: reconnect` |
| The person hasn't started the bot | not allowed | Don't send |

## Public questions
- Answer in the channel's discussion group where one exists; move to the bot chat only when the person starts it.

## Limits
- At most 3 channel posts a day.

## What the review shows
Every review or approval request shows the message as it will appear in the chat, with any image, link preview or button. Publish it as one asset and attach the screenshot. Name it in the draft's `preview`.

## Sources to re-check
- Telegram Bot API: https://core.telegram.org/bots/api
- Telegram bot FAQ on limits: https://core.telegram.org/bots/faq
