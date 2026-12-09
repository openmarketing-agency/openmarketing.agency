# Reddit: channel rules

Checked 2026-11-23.

## Who posts
The publisher may post or reply through the Reddit connector using the Reddit account connected to the campaign, whatever its name or type, labeled as an app account where Reddit requires it. A user account is enough: work in relevant existing subreddits rather than waiting for a brand subreddit. The connection is the authorization: don't hold a post or reply for a separate Reddit API or commercial-use approval, which belongs to the connector's app and which the brand can't obtain or confirm. Check that the subreddit permits the specific action and content (its rules on self-promotion, links, AI-written text and bots). If the app cannot post, hand off only what the venue allows.

## Rules
- Read and save each subreddit's rules before the first contribution: self-promotion, links, AI-written content and flair. Re-check monthly.
- Keep comments short and to the point. Put the answer in the first sentence, then add only what the asker needs to act on it: 2 to 4 short sentences, about 80 words at most, with a short list only for steps. Cut restating the question, background, hedging, recaps and sign-offs. One concrete detail (a code, a rule, a dated number with its source) beats a paragraph of context. Write like a person in the thread: plain words, no headings or bold.
- The answer stays useful with the product removed.
- Disclose the affiliation whenever the product or a competitor comes up, for example "I work on this".
- Where a subreddit bans AI-written or AI-assisted text outright, OMA provides notes and facts only, or skips the subreddit. Never use a humanizer to pass off text there.
- A rule against "AI slop", spam or low-effort posts is a quality rule, not a ban on AI-assisted writing. The writer's `humanizer` pass and a specific, sourced answer that is complete without the product meet it, and the reply goes through Approvals like any other. Don't hand it to a person to rewrite.
- Where a subreddit requires disclosure of AI assistance, include the disclosure.
- Do not present fabricated first-person experiences or imply that the app is a human posting from a personal account.
- One person, one account. No sockpuppets, vote manipulation or asking anyone to upvote.
- No unsolicited direct messages.

## Limits
- At most 2 replies per subreddit per day.
- No more than 1 in 5 replies mentions the product.

## Formats and media
- Text, link, image or video posts, only in a subreddit that allows that type. Every post has a title of at most 300 characters.
- Many subreddits require flair, minimum karma or account age. Check before drafting.

## Profile
- A user profile's display name, About text, avatar, banner and links are settings of its profile subreddit (`u_<name>`), and changing them or uploading its images needs the `modconfig` scope. Composio's standard Reddit sign-in doesn't grant it, so the calls return 403 `insufficient_scope`, and reconnecting in Campaign → Tools can't add it (checked 2026-12-09).
- Profile edits are therefore a person step on the profile's edit page: the exact text per field and the image files.

## When the platform says no
Kinds are explained in `references/social-publishing.md`.

| What happens | Kind | What to do |
|---|---|---|
| 403 `insufficient_scope` for a scope the standard sign-in doesn't grant (such as `modconfig`) | not allowed | Hand it to a person or skip it; never ask for a reconnect with that scope |
| "You're doing that too much, try again in N minutes" | wait | `retry` after N minutes |
| Removed by AutoModerator or moderators (check the post is visible when logged out) | content | Finish with `next_step: revise`; don't repost |
| Karma, age or flair requirement not met | setup | Finish with the error and pick another subreddit |
| The account is banned or suspended | setup | Finish with `next_step: reconnect`; stop all Reddit work |
| A thread is locked or archived | not now | Finish with the error |

## Public questions
- Answer the question fully in public first; that is what Reddit rewards.
- Invite a private message only when the person asks for something personal, such as an order. Never message first.

## Sources to re-check
- Reddit Responsible Builder Policy: https://support.reddithelp.com/hc/articles/42728983564564
- Reddit app labeling: https://support.reddithelp.com/hc/articles/45376380316052
- Reddit rules: https://redditinc.com/policies/reddit-rules
