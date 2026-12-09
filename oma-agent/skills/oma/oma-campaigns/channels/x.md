# X: channel rules

Checked 2026-11-23.

## Who posts
- The publisher uses the official API for original posts, threads, and supported replies or messages that satisfy X's automation rules.
- Do not send automated replies or mentions to people who didn't ask to be contacted. DMs go only to people who asked, for example by replying to an offer. If an action is not permitted, skip it or hand it off only where permitted.

## Rules
- No automated follows, unfollows, likes or reposts.
- Never script the website or use unofficial clients.
- No duplicate or near-duplicate posts across accounts or repeated on a schedule.
- Disclose paid partnerships.

## Limits
- Suggested starting cadence: up to 5 original posts a day.
- Automated replies to people who didn't ask: 0.

## Formats and media
- Text, up to 4 images, or 1 video or GIF. A thread is several posts: save it as one publication with a line containing only `---` between posts, and the publisher posts the opener and replies to each previous post in order. A link meant for the first reply goes after a `---` line too.
- Posts over 280 characters need X Premium on the connected account; OMA warns when a draft is longer.
- Links reduce reach: put the link in a reply to your own post.

## Connection
Composio has no managed sign-in for X, so the brand connects its own app once: an X developer app (a Web App, Automated App or Bot with OAuth 2.0), on an X API access level that allows the posting and reading the plan needs, added in Composio as a custom auth config ([setup](https://docs.composio.dev/toolkits/twitter)), then signed in from **Campaign → Tools**. After that, posting is as automatic as on any other connected channel.
- Until it's connected, leave X out of `integrations` (campaign creation refuses it) and say in the campaign proposal, once, that X starts when the brand adds its app in Campaign → Tools. Put the effort on connected channels meanwhile; never create a card or a person step for the connection.
- When a later review finds X connected and added to the campaign, start its plan step then.

## Profile
- Name, bio, location, website, profile picture and header are set only through X's v1.1 profile endpoints (`account/update_profile`, `account/update_profile_image`, `account/update_profile_banner`), which need OAuth 1.0a user keys. Composio's X toolkit connects with OAuth 2.0 only and has no profile action, so these calls return 403 "You are not permitted to use OAuth2 on this endpoint" and no reconnect changes that (checked 2026-12-09).
- Profile edits are therefore a person step: the exact text per field, the profile picture (400x400) and the header (1500x500).

## When the platform says no
Kinds are explained in `references/social-publishing.md`.

| What happens | Kind | What to do |
|---|---|---|
| 403 "not permitted to use OAuth2 on this endpoint" (profile edits) | not allowed | Hand it to a person ([Profile](#profile)); never ask for OAuth 1.0a |
| A rate limit or a posting cap | wait | `retry` with the platform's reset time |
| Duplicate or near-duplicate post | content | Finish with `next_step: revise` |
| The author limited who can reply | not now | Finish with the error; don't retry |
| The person doesn't accept DMs | not allowed | Reply publicly instead, only if they asked |
| A post can't be edited through the API | not allowed | Correct it with a reply; delete and repost only with approval |
| Missing permission or API tier | setup | Finish with `next_step: reconnect` |

## Public questions
- Questions about price, stock, sizing, an order, a discount or a complaint get a short public reply that invites the person to message the brand. Don't answer them in full in public.
- Invite a DM only from someone who asked; X's automation rules forbid unsolicited automated replies and DMs.

## Sources to re-check
- X automation rules: https://help.x.com/en/rules-and-policies/x-automation
- X platform manipulation and spam policy: https://help.x.com/en/rules-and-policies/platform-manipulation
