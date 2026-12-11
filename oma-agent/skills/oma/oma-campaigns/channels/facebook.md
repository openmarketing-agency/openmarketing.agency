# Facebook Page: channel rules

Checked 2026-12-04.

## Who publishes
The publisher uses the campaign's authorized official connector and the account the user connected, whatever its name. Posts go to a Facebook Page; personal profiles and Groups can't be posted to through the API.

## Rules
- Disclose paid partnerships with Meta's branded content tool.
- Giveaways state the rules and say Facebook isn't involved.
- No fake engagement and no tagging people who aren't in the post.
- AI-made media posts like any other; a realistic AI-made video or picture of people or events gets one caption line, "Made with AI" ([AI-made media](../references/social-publishing.md#ai-made-images-and-video)). Never hold a post for it.

## Formats and media
- Text, a link, photos, a video or a Reel. Media is optional, but posts with an image or video reach more people.
- Media is a public https link or a published campaign preview file (`preview`). At delivery, pass the preview's `url`, or its `file` as `photo` / `video` when `url` is null (see social-publishing, Uploading preview media at delivery).

## When the platform says no
Kinds are explained in `references/social-publishing.md`.

| What happens | Kind | What to do |
|---|---|---|
| A rate limit or a posting cap | wait | `retry` with the platform's reset time |
| The 24-hour Messenger window has closed | not now | Finish with `next_step: manual` or `wait_for_message`; only limited message tags apply outside it, never promotion |
| A private reply was already sent for this comment, or the comment is older than 7 days | not now | Finish with `next_step: manual` |
| The Page role was removed or the token expired | setup | Finish with `next_step: reconnect` |
| The post is rejected by policy | content | Finish with `next_step: revise` |

## Public questions
- Questions about price, stock, sizing, an order, a discount or a complaint get a short public reply that invites the person to message the brand. Don't answer them in full in public.
- Then send one private reply to that comment, within 7 days. Further messages only after the person answers.

## Limits
- Suggested starting cadence: up to 2 Page posts a day.
- 1 private reply per comment.

## Sources to re-check
- Meta Pages API: https://developers.facebook.com/docs/pages-api
- Messenger Platform policy: https://developers.facebook.com/documentation/business-messaging/messenger-platform/policy
- Meta branded content policies: https://www.facebook.com/business/help/221149188908254
