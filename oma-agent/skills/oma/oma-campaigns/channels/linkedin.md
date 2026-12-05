# LinkedIn: channel rules

Checked 2026-12-04.

## Who publishes
The publisher uses the campaign's authorized official connector and the account the user connected, whatever its name. New posts and replies follow the campaign's publication mode. A company page needs an admin on the connected member; posting as a member uses the member's own permission.

## Rules
- No scraping, automated connection requests, or automated messages.
- Disclose paid partnerships.
- No engagement pods or bought reactions.

## Formats and media
- Text up to 3,000 characters, images, one video, or a PDF document shown as a carousel.
- Comments are at most 1,250 characters.
- Links work, but posts with an outside link usually reach fewer people; consider the link in the first comment.

## When the platform says no
Kinds are explained in `references/social-publishing.md`.

| What happens | Kind | What to do |
|---|---|---|
| A rate limit or a posting cap | wait | `retry` with the platform's reset time |
| No admin role on the company page, or the token expired (tokens last about 60 days) | setup | Finish with `next_step: reconnect` |
| Commenting on other people's posts isn't permitted through the API | not allowed | Hand the comment to a person |
| Direct messages aren't available through the API | not allowed | Hand the message to a person |

## Public questions
- Questions about price, stock, sizing, an order, a discount or a complaint get a short public reply that invites the person to message the brand. Don't answer them in full in public.
- A person sends the message from LinkedIn; the API can't.

## Limits
- At most 1 company post a day.
- Automated messages: 0.

## What the review shows
Every review or approval request shows the post as it will appear on LinkedIn: the account name and avatar, the exact caption, and every image or video in order, the document pages for a document post, and the link card when the post has a link. Render it as a mock of the LinkedIn post, publish it as one asset, and attach the screenshot. Name it in the draft's `preview`.

## Sources to re-check
- LinkedIn Marketing API, posts: https://learn.microsoft.com/linkedin/marketing/community-management/shares/posts-api
- LinkedIn Professional Community Policies: https://www.linkedin.com/legal/professional-community-policies
