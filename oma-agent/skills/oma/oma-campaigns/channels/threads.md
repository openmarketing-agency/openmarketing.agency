# Threads: channel rules

Checked 2026-12-04.

## Who publishes
The publisher uses the campaign's authorized official connector and the account the user connected, whatever its name. Threads posts from the Instagram account linked to it.

## Rules
- Disclose paid partnerships.
- No fake engagement.
- AI-made media posts like any other; a realistic AI-made video or picture of people or events gets one caption line, "Made with AI" ([AI-made media](../references/social-publishing.md#ai-made-images-and-video)). Never hold a post for it.

## Formats and media
- Text up to 500 characters, an image, a video, or a carousel. A chain is one publication with a line containing only `---` between posts; the publisher posts the opener and replies to each previous post (`reply_to_id`), and OMA checks each post against the 500-character limit.
- Media is fetched from a public https link and must finish processing before it's published. A published campaign preview file (`preview`) works too: at delivery, pass its `url` (see social-publishing, Uploading preview media at delivery).

## Connection
Composio has no managed sign-in for Threads, so the brand connects its own app once: a Meta app with the Threads use case, added in Composio as a custom auth config ([setup](https://docs.composio.dev/toolkits/threads)), then signed in from **Campaign → Tools**. After that, posting is as automatic as on any other connected channel.
- Until it's connected, leave Threads out of `integrations` (campaign creation refuses it) and say in the campaign proposal, once, that Threads starts when the brand adds its app in Campaign → Tools. Put the effort on connected channels meanwhile; never create a card or a person step for the connection.
- When a later review finds Threads connected and added to the campaign, start its plan step then.

## When the platform says no
Kinds are explained in `references/social-publishing.md`.

| What happens | Kind | What to do |
|---|---|---|
| A rate limit or a posting cap | wait | `retry` with the platform's reset time |
| Media still processing | wait | Check the container status; if it isn't ready within a few minutes, `retry` |
| The author limited who can reply | not now | Finish with the error |
| The account or permission is missing | setup | Finish with `next_step: reconnect` |

## Public questions
- Questions about price, stock, sizing, an order, a discount or a complaint get a short public reply that invites the person to message the brand. Don't answer them in full in public.
- Threads has no messages through the API; point to the linked Instagram account or the help page.

## Limits
- Suggested starting cadence: up to 3 posts a day.

## Sources to re-check
- Threads API: https://developers.facebook.com/docs/threads
