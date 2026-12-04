# Social publishing

How social and community campaigns pick the account, get media, wait out platform limits and handle refusals. Each platform's specifics are in `channels/<channel>.md`; OMA checks saved drafts against `hermes_cli/oma_campaigns/schemas/platform-rules.json`.

## Which account posts

The account is decided when a post or reply is saved, never at planning time:

1. List every account connected to the campaign on that platform with the connector's read-only profile or account tool, and save them all as `account_options` (`id`, `name`, `handle`).
2. OMA uses the only connected account, whatever its name.
3. With several, OMA uses the one whose name or handle matches the brand's name or its verified profile on that platform.
4. When none or more than one matches, the reviewer chooses in **Approvals**. This applies in every mode, Yolo included.

Plans, jobs and personas name the platform ("the connected Instagram account"), not a handle from brand research. The publisher posts from the approved account and never compares it with the brand name.

## Media before words

Check the platform's rules first. Instagram, TikTok, YouTube and Pinterest need an image or video in every post; OMA refuses a save without it.

Get media in this order:

| Step | Source | Rule |
|---|---|---|
| 1 | The brand's own files: `oma/brand/images`, `logos`, `icons`; `design/assets.md` says what may be reused; earlier campaign `saves/` | Screenshots are references only, never post them |
| 2 | Edits of brand files: crops for the platform's ratio, text overlays, carousels | Built-in image tools, or Composio `canva`, `figma` or `html_to_image`, with the colours and fonts in `design/DESIGN.md` |
| 3 | Generation, when nothing fits | The built-in image and video tools first; otherwise a Composio media tool that is connected or runs on Composio's balance without an account (Instant): `openai`, `gemini`, `fal_ai`, `replicate` for images, `runway`, `heygen` for video, `elevenlabs` for voice |
| 4 | Hosting | A public https link (the brand's site or CDN, or `imagekit_io`), listed in `content.media` with `alt_text` |

- Show the real product only from brand photos. Generate scenes, backgrounds and graphics, never the product itself.
- Use only audio the brand owns or licenses. The APIs can't add a platform's music library.
- Label AI-made media where the platform requires it, and note each file's source in the task.
- Write the caption for the media and the platform: each has its own length, hashtag and link rules.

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

When a person must act, the orchestrator puts a card on the campaign board with the original message, the approved reply and the link, so they can send it from the app.

## Public questions

- Questions about price, stock, sizing or fit, orders, delivery, discounts or complaints get a short public reply that invites the person to message the brand. Don't answer them in full in public, and never ask for personal details there.
- Where the platform allows a private reply to a comment (Instagram and Facebook: one per comment, within 7 days), send it; say "we've sent you a DM" only after it went out.
- Where it doesn't (X without open DMs, TikTok, LinkedIn, YouTube), point to messages, the help page or the product page instead.
- Complaints and safety issues go to a person on the board, with a short public acknowledgement only.
- General questions, such as care or materials, are answered in public; they help the post.
- Vary the wording and reply in the person's language. Identical replies look like spam.
