# Pinterest: channel rules

Checked 2026-12-04.

## Who publishes
The publisher uses the campaign's authorized official connector and the account the user connected, whatever its name. New posts and replies follow the campaign's publication mode. Every pin goes on one of the account's boards.

## Rules
- Pins link to a page with the same product or idea the image shows.
- Disclose paid partnerships with Pinterest's paid partnership tool.
- No misleading links or repeated identical pins.

## Formats and media
- Every pin needs an image or a video, a board and a destination link. Vertical 2:3 images work best.
- Titles are at most 100 characters and descriptions at most 500.

## When the platform says no
Kinds are explained in `references/social-publishing.md`.

| What happens | Kind | What to do |
|---|---|---|
| A rate limit or a posting cap | wait | `retry` with the platform's reset time |
| The destination link is flagged as spam or broken | content | Finish with `next_step: revise` |
| The board doesn't exist or access is missing | setup | Finish with `next_step: reconnect` |

## Public questions
- Pinterest has no comment replies or messages through the API; answer questions on the destination page.

## Limits
- At most 5 pins a day.

## What the review shows
Every review or approval request shows the post as it will appear on Pinterest: the account name and avatar, the exact caption, and every image or video in order, the pin title and destination link. Render it as a mock of the Pinterest post, publish it as one asset, and attach the screenshot. Name it in the draft's `preview`.

## Sources to re-check
- Pinterest API, pins: https://developers.pinterest.com/docs/api/v5/pins-create
- Pinterest community guidelines: https://policy.pinterest.com/en/community-guidelines
