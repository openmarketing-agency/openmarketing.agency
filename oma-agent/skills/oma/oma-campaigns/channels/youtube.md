# YouTube: channel rules

Checked 2026-11-23.

## Who publishes
The publisher uses the official YouTube API. New uploads and comment replies follow the campaign's publication mode. Authorized edits to the title, description, or thumbnail of an existing video do not need publication approval.

## Rules
- Disclose realistic content made or meaningfully changed with AI using YouTube's altered or synthetic content setting.
- Turn on the paid promotion disclosure whenever there's a sponsorship or material connection, and say so in the video.
- Each video is made for viewers. Mass-produced or repetitive videos with little variation fall foul of YouTube's spam and inauthentic content policies.
- Use only music, footage and images you have the rights to use commercially.
- Titles and thumbnails match what the video shows.
- Never present actors, AI avatars or staff as real customers.

## Limits
- At most 2 uploads a day.
- Reply to comments; don't post the same reply text on many videos.

## Formats and media
- Every upload is one video with a title of at most 100 characters and a description of at most 5,000.
- A Short is vertical and at most 3 minutes. Links in Shorts descriptions aren't clickable.
- Set "made for kids" correctly, add a custom thumbnail where the channel allows it, and mark altered or synthetic content.
- Community posts can't be made through the API; hand them to a person.

## When the platform says no
Kinds are explained in `references/social-publishing.md`.

| What happens | Kind | What to do |
|---|---|---|
| The daily API quota is used up (an upload costs a large share) | wait | `retry` after the quota resets at midnight Pacific time |
| An unverified API project uploads as private | setup | Finish with `next_step: reconnect`; never count a private video as published |
| The comment is held for review or comments are off | not now | Finish with the error |
| Upload or processing failed | content | Finish with `next_step: revise` |

## Public questions
- Questions about price, stock, sizing, an order, a discount or a complaint get a short public reply that invites the person to message the brand. Don't answer them in full in public. YouTube has no direct messages: point to the help or product page, or the brand's contact address.
- Don't paste the same reply under many videos.

## What the review shows
Every review or approval request shows the video or Short itself (or its storyboard), with the title, description, thumbnail and chapters. Publish it as one asset and attach the thumbnail. Name it in the draft's `preview`.

## Sources to re-check
- YouTube, disclosing altered or synthetic content: https://support.google.com/youtube/answer/14328491
- YouTube spam, deceptive practices and scams policies: https://support.google.com/youtube/answer/2801973
- FTC rule on fake reviews and testimonials: https://www.ftc.gov/news-events/news/press-releases/2024/08/federal-trade-commission-announces-final-rule-banning-fake-reviews-testimonials
