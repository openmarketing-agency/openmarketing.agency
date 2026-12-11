# Social publishing

How social and community campaigns pick the account, set when each publication goes live, get media, wait out platform limits and handle refusals. Each platform's specifics are in `channels/<channel>.md`; OMA checks saved drafts against `hermes_cli/oma_campaigns/schemas/platform-rules.json`.

## Which account posts

The agent chooses the destination before saving. OMA delivers only to the account named in the publication:

1. **New post:** Use the connector's read-only account tool to identify the campaign's connected accounts on the platform, not to prove write capability. Honor any destination or restriction from the user. Otherwise use the campaign's connected account when it fits the brief and supports the intended action, even if the handle differs from brand research. Don't ask for confirmation just because of the handle or post to every account. Save a separate publication for each selected destination, with one explicit `account` per save.
2. **Reply or edit:** Use only the account associated with the original post or conversation. Never substitute another account when a named or original destination is unavailable. Keep the draft and follow the [blocked-work handoff](../channels/README.md#when-only-a-person-can-unblock-the-work) if the team can't resolve the target or access.
3. **Read back:** Record each publication ID and destination. An options list by itself does not route or duplicate a draft. If one delivery needs a retry, use its own publication ID.

Plans, jobs and personas name the platform ("the connected Instagram account") or a verified, specified target, not a handle copied from brand research. The publisher verifies write access to the exact approved account and sends only the approved revision unchanged.

## When it goes live

Every `publications save` needs `scheduled_at`, including unrouted drafts and updates with `--id`/`--revision`. It is the exact go-live time as an ISO-8601 timestamp with an explicit offset, for example `2035-01-01T09:30:00+05:45`. OMA refuses a save without it, or with a time more than 15 minutes in the past.

- **Orchestrator:** State the exact go-live time on every task that produces a publication. Take it from the plan, or choose a good time for the platform and audience in the brand's time zone. Before you choose, read the times already taken with `hermes --run-module hermes_cli.oma_campaigns.publications calendar [--days N]` (default 14, at most 62) and space out posts on the same account. For a reply or anything urgent, say to post as soon as approved.
- **Writer:** Save the time on the task. If the task has none, choose one the same way and note it on the task. For a reply or anything urgent, use the current time.
- **Update:** Keep the `scheduled_at` that `publications show <id>` returns unless the task moves it. A reviewer may have changed it in the Console Calendar.

OMA holds delivery until that time and shows it on the Console Calendar. A publication approved after its time goes out once it is approved.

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
- Label AI-made media only as [AI-made images and video](#ai-made-images-and-video) says, and note each file's source in the task.
- Never use the same image or video in two posts: see [One asset, one post](#one-asset-one-post).
- For delivery, give each item in `content.media` its `alt_text` and either a public HTTPS `url` or, on Instagram, Facebook, Threads and Pinterest, a published campaign preview file: `"preview": {"name": "<preview>", "version": <n>, "file": "<path in the preview>"}`. Publish made or edited media as a preview first (`hermes --run-module hermes_cli.oma_workspace.previews publish ...`); reviewers see it in Approvals; nothing is public before approval, and after approval the file stays at a public link. No website, pull request or person is needed to host it. Write the caption for the chosen format and platform.
- TikTok fetches media only from the domain verified in its app, so it takes a link the brand already hosts there. Never ask a person to host a file.

### Uploading preview media at delivery

After claiming, the publisher runs `hermes --run-module hermes_cli.oma_campaigns.media upload <id> <revision>`. It works only once the publication is approved. It prints `media`: one entry per preview item, with its `asset_id`, `kind` and `url`. Pass `url` where the tool takes a link (Instagram `image_url` / `video_url`, Facebook's photo or video `url`, Threads `image_url` / `video_url`, Pinterest's image source).

- When the Console has a public HTTPS address and public files are set up, OMA copies the approved file into the Console's public files and `url` is its permanent `https://<console>/static/...` link. Running the command again returns the same link.
- Otherwise OMA uploads the file through the workspace's Composio connection. The entry then also has a `file` reference (`{name, mimetype, s3key}`), and its `url` is a signed link valid for about an hour, or null. Pass `url` when it isn't null. Otherwise pass `file` unchanged where the tool takes a file (Instagram `image_file` / `video_file`, Facebook `photo` / `video`); on Threads or Pinterest, run the command again. Run it again for a retry too; never reuse an expired link.

If the command fails because Composio isn't connected, finish with `error` and `next_step: revise` so the campaign gives the media a public https `url`.

### Reels and short video

Instagram, Facebook, TikTok, YouTube Shorts and Threads reward short vertical video, so a social plan mixes it in: on Instagram, about one post in three is a Reel alongside carousels and single images. A campaign never runs on one format just because stills are easier to make. The designer (or whichever role makes the media) makes the Reel itself; no person films, edits or assembles it.

1. **Script it:** a hook in the first second, 3 to 6 beats of on-screen text that carry the point without sound, and the caption. 7 to 30 seconds.
2. **Make the shots:** for kinetic type, product UI, data and logo moves, render the Reel as a motion film with the `cinetic` skill (its vertical format, 1080 × 1920), which reads far better than stills in a slideshow. For footage, use the connected video tool when there is one (Higgsfield, HeyGen, Runway, Luma and the like through `COMPOSIO_SEARCH_TOOLS`: text to video, or animating a designed still), or verified product recordings. Design the cover frame with `thumbnail-design`.
3. **Assemble the MP4** with `ffmpeg` in `terminal` (a `cinetic` render already is one; check it against these specs): 1080 × 1920 (9:16), H.264 video with `yuv420p`, 30 fps, `+faststart`, AAC audio the brand owns or licenses or no audio track at all, on-screen text burned in, and a short motion (a slow zoom or pan, or a cut per beat) so stills don't sit frozen. Keep the file under 10 MB, about 30 seconds at 2.5 Mbit/s, so it fits a campaign preview. Check it with `ffprobe` before publishing.
4. **Publish it** as a campaign preview with a cover frame (`cover.jpg`) beside it, and save the post with one `video` media item pointing at the MP4. On Instagram the publisher posts a single video as a Reel (`media_type` `REELS`), passing the preview's `url` as `video_url` or its `file` as `video_file`.

The same rules as for stills apply: [AI-made media](#ai-made-images-and-video) posts like any other, and [each video goes out once](#one-asset-one-post).

### AI-made images and video

Images, carousels, Reels and clips made with an image or video tool are ordinary campaign media: make them, save the post and let Approvals and the publisher send it like any other. Being AI-made is never a reason to hold, skip or block a post, to raise a Blocked card, or to ask a person to label, check or upload it.

Disclose in the same post, where the platform asks for it:

- **An API setting exists:** set it when the media is realistic AI-made footage or imagery. TikTok: `is_aigc`. YouTube: `status.containsSyntheticMedia`.
- **No API setting** (Instagram, Facebook, Threads, X, Pinterest, LinkedIn): a realistic AI-made video, or a realistic picture of people, places or events, gets one plain caption line such as "Made with AI." The platforms' own labels apply automatically from the file's metadata; there is nothing for a person to switch on.
- **Nothing to disclose:** designed graphics, stat cards, charts, illustrations, text on a background and carousels built from them, and edits that don't change what a real photo shows.

Never present AI-made people as real customers, staff or results, and never pass a generated mockup off as a real screenshot or demo.

### One asset, one post

Each image or video goes out in one post only. Make or pick new media for every post, including the same idea adapted for another platform; a carousel's slides belong to that carousel. OMA refuses to save a publication whose media file (the same bytes, or the same public link) is already in another publication of the campaign that is drafted, waiting, approved or published, unless that one is the very same post (same words and media) saved for another account. Media from a failed or deleted publication is free again. Brand logos and the profile kit's avatar and banner aren't post media and stay reusable.

## What a reply answers

A reply's `target` says what it answers, so the reviewer sees the reply where it will sit and the publisher makes the right call:

| `target.type` | The reply | Also give |
|---|---|---|
| `post` | Comments on a post, video or story. On X, Threads and Bluesky every reply answers a post. | The post's `title` and `community` (such as r/selfhosted) where it has them |
| `comment` | Answers one comment under a post | `parent`: the post the comment is under, with its `id`, `url`, `title` and author |
| `message` | Answers a message in a Discord, Slack or Telegram channel, or a WhatsApp chat | `community`: the channel, such as #ai-tools |
| `review` | Answers a review of the business | The review's words in `text` |

Copy `id`, `url`, the author (`author_name`, `author_handle`), the words (`text`) and `posted_at` from what you read. Add `stats` (`score` for votes, points, likes or reactions, plus `comments`, `shares`, `views`) only as the platform showed them. When `type` is left out, OMA reads it from the platform's ID or link (a Reddit `t1_` ID or comment link, a YouTube `lc=` link, a Facebook `comment_id`, an Instagram `/c/` link, a LinkedIn comment URN); if it can't tell, the reply shows under a post.

Give every draft a `rationale`: one or two plain sentences on why it says what it says, such as "Priya asked what other IT teams allow, so this answers with our reason first." List in `checks` up to six short phrases that are true of this draft, such as "Says we make it" or "No link". The reviewer sees both beside the draft. OMA drops `checks` when the reviewer changes the words.

## Threads and first replies

A thread on X or Threads, or a post whose link belongs in the first reply, is one publication: put a line containing only `---` between the posts. OMA checks each post against the platform's limit. The publisher posts the first part, then each next part as a reply to the previous one, from the same account, and records the first post's URL. If a later part fails, it records what went out and retries only the rest; it never reposts a part that is live.

## When the platform says no

Every refusal is one of five kinds:

| Kind | Examples | What the publisher does |
|---|---|---|
| wait | Rate limit, daily or monthly cap, media still processing, slow mode | Run `publications retry <id> <revision>` with `retry_at` from the platform's reset time and the reason. OMA holds the card and releases it then, at most 3 times. Never wait or loop inside a run. |
| not now | Closed messaging window, private reply already sent, replies limited by the author | Don't retry. Finish with `error` and `next_step: manual` when a person can still send it from the app, or `wait_for_message` when a new message from the person reopens the window |
| not allowed | Messaging someone who never contacted the brand, DMs turned off, an action the API doesn't offer, a scope or auth method the connector's sign-in can't grant (X profile edits need OAuth 1.0a; Reddit's need `modconfig`) | Don't send. Reply publicly where that fits, or hand the material to a person |
| content | Duplicate post, wrong media format, rejected by policy, removed by moderators | Finish with `next_step: revise` so the campaign revises it |
| setup | Missing permission, wrong account type, unaudited app, expired token | Finish with `next_step: reconnect` and name the action in Campaign → Tools, only when signing in again there can fix it ([reconnects](../channels/README.md#ask-only-for-a-reconnect-the-console-can-do)) |

An unclear outcome, such as a timeout, is checked on the platform before anything else. Never send twice.

When a person must act, use the [blocked-work handoff](../channels/README.md#when-only-a-person-can-unblock-the-work). For a permitted manual reply, include the original message link and the approved reply; a handoff never bypasses a pending OMA decision.

## Public questions

- Questions about price, stock, sizing or fit, orders, delivery, discounts or complaints get a short public reply that invites the person to message the brand. Don't answer them in full in public, and never ask for personal details there.
- Where the platform allows a private reply to a comment (Instagram and Facebook: one per comment, within 7 days), send it; say "we've sent you a DM" only after it went out.
- Where it doesn't (X without open DMs, TikTok, LinkedIn, YouTube), point to messages, the help page or the product page instead.
- Complaints and safety issues go to a person on the board, with a short public acknowledgement only.
- General questions, such as care or materials, are answered in public; they help the post.
- Vary the wording and reply in the person's language. Identical replies look like spam.
