# Organic Social Presence: rules

## What good looks like
Each account has one clear job, such as dated facts on X, saveable carousels on Instagram, conversation on Threads and answers on Reddit. Posts are native to the platform, built on first-hand material, and go out on schedule without anyone touching them. People who comment or mention the brand get a short, useful reply within the hour.

## Rhythm
1. Orchestrator: once a week, plans the next week's posts per platform with topic, format, media owner and go-live time (`scheduled_at`).
2. Designer: makes the media and publishes it as campaign previews. Social-writer: writes each post in the platform's format and saves it as an OMA publication that names its preview media (`social-publishing.md`, Media before words).
3. Approvals applies the campaign mode. The publisher delivers each approved publication at its time through the connected account, uploads preview media at delivery and records the URL.
4. Reply desk, hourly: the social-writer reads new comments, mentions and replies on the brand's own posts and saves one short reply publication for each that deserves an answer. Where the orchestrator has a tested activity watcher for the account, new activity arrives on its "New activity" card within minutes; route each item to the social-writer then, and the hourly desk catches whatever a watcher missed.
5. Listening, twice a day: the scout shortlists fresh threads the brand can answer, with the venue's rules; the social-writer saves the answers.
6. Daily review: the orchestrator handles refusals by their kind, starts platforms connected since the last review, and checks that tomorrow's posts are saved. Weekly: compare results per platform and format.

These four jobs are the campaign's schedule. Don't add faster model checks; OMA's activity watchers already check every few minutes without a model, and the hourly reply desk stays inside platform rate limits.

## Craft
- One job per platform, and a mix of the formats that platform rewards: threads and one-chart posts on X, Reels, carousels and single images on Instagram (about one post in three a Reel), short conversational posts on Threads, plain answers on Reddit. The designer makes each Reel itself ([Reels and short video](../../references/social-publishing.md#reels-and-short-video)).
- Every post gets its own new image or video; AI-made media posts like any other ([social-publishing.md](../../references/social-publishing.md#one-asset-one-post)).
- Lead with the point in the first line. Use the brand's own facts, dates, numbers and examples, with a source for each figure.
- Adapt, don't copy: one idea can feed several platforms, but each post is written for its platform.
- Replies are short: answer in the first sentence, 2 to 4 sentences, no sign-off. Price, order and complaint questions get a short public reply that invites a private message.
- The profile kit (bio, name, link, avatar, banner) goes out before the first posts. Apply each field where the API allows; hand the rest over as one to-do that links the published `profile-kit` preview, whose `kit.json` carries every field's exact text and the picture files ([The profile kit](../../channels/README.md#the-profile-kit)).

## Definition of done
- Every planned post published at its time, with its URL recorded, or finished with its refusal kind and next step.
- Every comment and mention that deserved an answer has a reply publication within the hour.
- The weekly review names the platform and format to do more of, and the one to drop.

## Non-negotiables
- Publish only through OMA publications and the connected accounts; nothing is posted around Approvals.
- Never reply to or message people who didn't mention, comment on or message the brand where the platform forbids it (X's automation rules, Instagram's messaging window).
- Follow each venue's written rules; where a community bans brand or AI-written posts outright, take notes only.
- A platform without a connection starts when the brand connects it (`channels/<platform>.md`, Connection); it never becomes a card or a person step.
- Channel rules: `channels/x.md`, `channels/instagram.md`, `channels/threads.md`, `channels/reddit.md`.

## Measuring
- Leading: replies and comments per post, reply time, profile visits.
- Lagging: follower growth per platform, referral visits and signups from social links.
- Judge a format after ten posts and a platform after four weeks.

## Failure modes
- The same text pasted on every platform.
- Posting without replying: comments left unanswered for days.
- Faster and faster check jobs that burn runs and hit rate limits.
- Generic advice posts with no first-hand material.
