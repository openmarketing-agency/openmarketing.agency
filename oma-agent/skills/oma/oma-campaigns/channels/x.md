# X: channel rules

Checked 2026-11-23.

## Who posts
- The publisher uses the official API for original posts, threads, and supported replies or messages that satisfy X's automation rules. Follow the campaign mode for OMA approval.
- Do not send automated replies or mentions to people who didn't ask to be contacted. DMs go only to people who asked, for example by replying to an offer. If an action is not permitted, skip it or hand it off only where permitted.

## Rules
- No automated follows, unfollows, likes or reposts.
- Never script the website or use unofficial clients.
- No duplicate or near-duplicate posts across accounts or repeated on a schedule.
- Disclose paid partnerships.

## Limits
- At most 5 original posts a day.
- Automated replies to people who didn't ask: 0.

## Formats and media
- Text, up to 4 images, or 1 video or GIF. A thread is several posts.
- Posts over 280 characters need X Premium on the connected account; OMA warns when a draft is longer.
- Links reduce reach: put the link in a reply to your own post.

## When the platform says no
Kinds are explained in `references/social-publishing.md`.

| What happens | Kind | What to do |
|---|---|---|
| A rate limit or a posting cap | wait | `retry` with the platform's reset time |
| Duplicate or near-duplicate post | content | Finish with `next_step: revise` |
| The author limited who can reply | not now | Finish with the error; don't retry |
| The person doesn't accept DMs | not allowed | Reply publicly instead, only if they asked |
| A post can't be edited through the API | not allowed | Correct it with a reply; delete and repost only with approval |
| Missing permission or API tier | setup | Finish with `next_step: reconnect` |

## Public questions
- Questions about price, stock, sizing, an order, a discount or a complaint get a short public reply that invites the person to message the brand. Don't answer them in full in public.
- Invite a DM only from someone who asked; X's automation rules forbid unsolicited automated replies and DMs.

## What the review shows
Every review or approval request shows the post as it will appear on X: the account name and avatar, the exact caption, and every image or video in order, each post of a thread in order, and the link card when a post has a link. Render it as a mock of the X post, publish it as one asset, and attach the screenshot. Name it in the draft's `preview`.

## Sources to re-check
- X automation rules: https://help.x.com/en/rules-and-policies/x-automation
- X platform manipulation and spam policy: https://help.x.com/en/rules-and-policies/platform-manipulation
