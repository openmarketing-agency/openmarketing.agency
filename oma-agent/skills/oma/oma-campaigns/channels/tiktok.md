# TikTok: channel rules

Checked 2026-12-04.

## Who publishes
The publisher uses the campaign's authorized official connector and the account the user connected, whatever its name. Posting uses TikTok's Content Posting API; an app that TikTok hasn't audited can only post privately.

## Rules
- Turn on the branded content setting for paid or brand partnerships.
- AI-made media posts like any other; set `is_aigc` on realistic AI-made video or images ([AI-made media](../references/social-publishing.md#ai-made-images-and-video)). Never hold a post for it.
- Use only audio the brand owns or licenses; the API can't add TikTok's music library.
- No fake engagement.

## Formats and media
- Every post is one vertical video or a photo post of up to 35 images; text-only posts don't exist.
- Read the creator's posting settings (privacy, comments, duets) before posting, as the API requires.
- Captions are at most 2,200 characters. Links in captions don't work.
- TikTok pulls media only from a domain or URL prefix verified in the connected app, so use a link the brand hosts there; preview files and other hosts are refused.

## Connection
Composio has no managed sign-in for TikTok, so the brand connects its own app once: a TikTok developer app with Content Posting API access, approved by TikTok for direct posting, with the brand's media domain verified, added in Composio as a custom auth config ([setup](https://docs.composio.dev/toolkits/tiktok)), then signed in from **Campaign → Tools**. After that, posting is as automatic as on any other connected channel.
- Until it's connected, leave TikTok out of `integrations` (campaign creation refuses it) and say in the campaign proposal, once, that TikTok starts when the brand adds its app in Campaign → Tools. Put the effort on connected channels meanwhile; never create a card or a person step for the connection.
- When a later review finds TikTok connected and added to the campaign, start its plan step then.

## When the platform says no
Kinds are explained in `references/social-publishing.md`.

| What happens | Kind | What to do |
|---|---|---|
| A rate limit or a posting cap | wait | `retry` with the platform's reset time |
| The app isn't audited, so the post would be private | setup | Finish with `next_step: reconnect`; never count a private post as published |
| The daily posting cap for the creator is reached | wait | `retry` the next day |
| Video processing failed or the format is wrong | content | Finish with `next_step: revise` |
| Comment replies and messages aren't available through the API | not allowed | Hand them to a person |

## Public questions
- Questions about price, stock, sizing, an order, a discount or a complaint get a short public reply that invites the person to message the brand. Don't answer them in full in public.
- Comment replies are made by a person in the app.

## Limits
- Suggested starting cadence: up to 2 posts a day.

## Sources to re-check
- TikTok Content Posting API: https://developers.tiktok.com/doc/content-posting-api-get-started
- TikTok branded content policy: https://support.tiktok.com/en/business-and-creator/creator-and-business-accounts/branded-content-on-tiktok
