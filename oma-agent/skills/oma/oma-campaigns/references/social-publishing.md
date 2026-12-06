# Social publishing

How social and community campaigns pick the account, get media, wait out platform limits and handle refusals. Each platform's specifics are in `channels/<channel>.md`; OMA checks saved drafts against `hermes_cli/oma_campaigns/schemas/platform-rules.json`.

## Which account posts

The agent chooses the destination before saving. OMA delivers only to the account named in the publication:

1. **New post:** Use the connector's read-only account tool to identify the campaign's connected accounts on the platform, not to prove write capability. Honor any destination or restriction from the user. Otherwise use the campaign's connected account when it fits the brief and supports the intended action, even if the handle differs from brand research. Don't ask for confirmation just because of the handle or post to every account. Save a separate publication for each selected destination, with one explicit `account` per save.
2. **Reply or edit:** Use only the account associated with the original post or conversation. Never substitute another account when a named or original destination is unavailable. Keep the draft and follow the [blocked-work handoff](../channels/README.md#when-only-a-person-can-unblock-the-work) if the team can't resolve the target or access.
3. **Read back:** Record each publication ID and destination. An options list by itself does not route or duplicate a draft. If one delivery needs a retry, use its own publication ID.

Plans, jobs and personas name the platform ("the connected Instagram account") or a verified, specified target, not a handle copied from brand research. The publisher verifies write access to the exact approved account and sends only the approved revision unchanged.

## Media before words

Check the channel's rules for compatible media. Instagram, TikTok and Pinterest require media in every post; YouTube requires a video, not a still image. If only stills are available for YouTube, turn them into a simple video or hand off a storyboard and copy.

Pick the media that serves the brief and works with the tools at hand. These are options, not a required sequence:

| Option | Source | How to use it |
|---|---|---|
| Reuse | Cleared brand assets, earlier campaign files, or other licensed media | Check reuse rights. Swipe-library copies are research only; obtain a cleared original independently if you want to use it. |
| Edit | Cleared media, including product photos, screenshots, and recordings where suitable | Crop, add captions, or make a carousel using an available layout or image tool and the brand's design guidance. |
| Create | An available authorized image, video, audio, or layout tool | Make an original graphic, diagram, illustration, animation, or mockup. A simple asset that fits the post is useful even if the preferred tool is unavailable. |

- Use verified photos, screenshots, or recordings to show how the product actually looks or works. Use generated mockups for illustration, clearly distinguished from real screenshots, demos, or evidence.
- Use only audio the brand owns or licenses. The APIs can't add a platform's music library.
- Label AI-made media where the platform requires it, and note each file's source in the task.
- For delivery, use an approved public HTTPS asset link in `content.media` with `alt_text`. If you can't make or host media, adapt to a text format where the channel allows it; otherwise save the copy and a specific media handoff so the work can continue. Write the caption for the chosen format and platform.

## When the platform says no

Every refusal is one of five kinds:

| Kind | Examples | What the publisher does |
|---|---|---|
| wait | Rate limit, daily or monthly cap, media still processing, slow mode | Run `publications retry <id> <revision>` with `retry_at` from the platform's reset time and the reason. OMA holds the card and releases it then, at most 3 times. Never wait or loop inside a run. |
| not now | Closed messaging window, private reply already sent, replies limited by the author | Don't retry. Finish with `error` and `next_step: manual` when a person can still send it from the app, or `wait_for_message` when a new message from the person reopens the window |
| not allowed | Messaging someone who never contacted the brand, DMs turned off, an action the API doesn't offer | Don't send. Reply publicly where that fits, or hand the material to a person |
| content | Duplicate post, wrong media format, rejected by policy, removed by moderators | Finish with `next_step: revise` so the campaign revises it |
| setup | Missing permission, wrong account type, unaudited app, expired token | Finish with `next_step: reconnect` and name the action in Campaign → Tools |

An unclear outcome, such as a timeout, is checked on the platform before anything else. Never send twice.

When a person must act, use the [blocked-work handoff](../channels/README.md#when-only-a-person-can-unblock-the-work). For a permitted manual reply, include the original message link and the approved reply; a handoff never bypasses a pending OMA decision.

## Public questions

- Questions about price, stock, sizing or fit, orders, delivery, discounts or complaints get a short public reply that invites the person to message the brand. Don't answer them in full in public, and never ask for personal details there.
- Where the platform allows a private reply to a comment (Instagram and Facebook: one per comment, within 7 days), send it; say "we've sent you a DM" only after it went out.
- Where it doesn't (X without open DMs, TikTok, LinkedIn, YouTube), point to messages, the help page or the product page instead.
- Complaints and safety issues go to a person on the board, with a short public acknowledgement only.
- General questions, such as care or materials, are answered in public; they help the post.
- Vary the wording and reply in the person's language. Identical replies look like spam.
