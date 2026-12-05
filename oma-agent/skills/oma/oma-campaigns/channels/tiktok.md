# TikTok: channel rules

Checked 2026-12-04.

## Who publishes
The publisher uses the campaign's authorized official connector and the account the user connected, whatever its name. New posts and replies follow the campaign's publication mode. Posting uses TikTok's Content Posting API; an app that TikTok hasn't audited can only post privately.

## Rules
- Turn on the branded content setting for paid or brand partnerships.
- Label AI-generated content.
- Use only audio the brand owns or licenses; the API can't add TikTok's music library.
- No fake engagement.

## Formats and media
- Every post is one vertical video or a photo post of up to 35 images; text-only posts don't exist.
- Read the creator's posting settings (privacy, comments, duets) before posting, as the API requires.
- Captions are at most 2,200 characters. Links in captions don't work.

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
- At most 2 posts a day.

## What the review shows
Every review or approval request shows the video itself (or a storyboard of its frames when it is not rendered yet), with the caption, sound and cover frame. Publish it as one asset and attach the cover frame and three key frames. Name it in the draft's `preview`.

## Sources to re-check
- TikTok Content Posting API: https://developers.tiktok.com/doc/content-posting-api-get-started
- TikTok branded content policy: https://support.tiktok.com/en/business-and-creator/creator-and-business-accounts/branded-content-on-tiktok
