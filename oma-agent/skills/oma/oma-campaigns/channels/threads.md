# Threads: channel rules

Checked 2026-12-04.

## Who publishes
The publisher uses the campaign's authorized official connector and the account the user connected, whatever its name. New posts and replies follow the campaign's publication mode. Threads posts from the Instagram account linked to it.

## Rules
- Disclose paid partnerships.
- No fake engagement.
- Label realistic AI-made content where Meta requires it.

## Formats and media
- Text up to 500 characters, an image, a video, or a carousel.
- Media is fetched from a public https link and must finish processing before it's published.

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
- At most 3 posts a day.

## What the review shows
Every review or approval request shows the post as it will appear on Threads: the account name and avatar, the exact caption, and every image or video in order and each post of a thread in order. Render it as a mock of the Threads post, publish it as one asset, and attach the screenshot. Name it in the draft's `preview`.

## Sources to re-check
- Threads API: https://developers.facebook.com/docs/threads
