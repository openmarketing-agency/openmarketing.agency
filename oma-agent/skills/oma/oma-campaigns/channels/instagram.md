# Instagram: channel rules

Checked 2026-11-24.

## Who publishes
The publisher, through the official Instagram API on a professional (business or creator) account: posts, Reels, carousels, comment replies and private replies. Never through a personal account or by driving the app.

## Messaging rules
- A comment opens one private reply. The business may send a single message to the person who commented, within 7 days of the comment. For Instagram Live, only during the broadcast.
- Follow-ups only after the person replies. Their reply opens the standard 24-hour window, and promotional content is allowed inside it.
- Outside the window, only a human agent may reply manually, within 7 days of the person's last message, using the human agent tag.
- Never message someone who hasn't commented on or messaged the account first.

## Content rules
- Paid partnerships use Instagram's paid partnership label, plus a clear disclosure in the caption.
- Giveaways state the rules, eligibility and how winners are chosen, and say Instagram isn't involved.
- No fake engagement: no bought followers, likes or comments, and no engagement pods.
- AI-made images and Reels post like any other media; a realistic AI-made video or picture of people or events gets one caption line, "Made with AI" ([AI-made media](../references/social-publishing.md#ai-made-images-and-video)). Never hold a post for it.

## Limits
- Suggested starting cadence: up to 2 feed posts a day; adjust for the campaign.
- 1 private reply per comment.

## Formats and media
- Every post needs media: a feed image, a carousel of 2 to 10 images or videos, or a Reel. A text-only post is refused when saved, so turn a statement into a designed image or carousel.
- Media is a public https link or a published campaign preview file (`preview`). At delivery, pass each preview's `url` as `image_url` / `video_url`, or its `file` as `image_file` / `video_file` when `url` is null (see social-publishing, Uploading preview media at delivery). A designed image needs no website or pull request to host it.
- The API fetches each file from a public https link. Images are JPEG. Feed images are 4:5 to 1.91:1; Reels are vertical 9:16.
- A post whose only media is one video goes out as a Reel (`media_type` `REELS`, the video as `video_url` or `video_file`). The campaign makes Reels itself ([Reels and short video](../references/social-publishing.md#reels-and-short-video)): about one post in three, alongside carousels and single images.
- Captions are at most 2,200 characters and 30 hashtags. Links in captions don't work: say "link in bio".
- Music from Instagram's library can't be added through the API. Use audio that is in the video file and that the brand owns or licenses, or none.
- Stories posted through the API have no stickers or links.

## Profile
- The API can't set the profile picture, name, bio or link. Profile edits are a person step in the Instagram app: the exact text per field and the picture file.

## When the platform says no
Kinds are explained in `references/social-publishing.md`.

| What happens | Kind | What to do |
|---|---|---|
| A rate limit or a posting cap | wait | `retry` with the platform's reset time |
| Media still processing | wait | Check the media container's status; if it isn't ready within a few minutes, `retry` |
| The 24-hour messaging window has closed | not now | Finish with `next_step: manual` while a person can still reply in the app (within 7 days, with the human agent tag), else `wait_for_message` |
| A private reply was already sent for this comment, or the comment is older than 7 days | not now | Finish with `next_step: manual` |
| The person never commented or messaged | not allowed | Don't send |
| The comment was deleted, comments are off, or the person is restricted | not now | Finish with the error |
| The media link isn't public, the file type is wrong, or processing failed | content | Finish with `next_step: revise` |
| Not a professional account, not linked to a Facebook Page, or a permission is missing | setup | Finish with `next_step: reconnect` |
| A comment reply or private reply is refused for a missing comment or messaging permission | not allowed | Hand the reply to a person this time; see [Connection limits](#connection-limits) |

## Connection limits
- Composio's managed Instagram app may not hold Meta's comment-management permission (`instagram_business_manage_comments`), so replies to comments, hiding comments and private replies can fail even though posting works (checked 2026-12-09). Reconnecting doesn't add it. The fix is a Composio auth config with the brand's own Meta app that has the permission approved; until then, posting stays automatic and the refused replies go to a person as one to-do.

## Public questions
- Questions about price, stock, sizing, an order, a discount or a complaint get a short public reply that invites the person to message the brand. Don't answer them in full in public.
- Then send one private reply to that comment, within 7 days. Further messages only after the person answers.
- Say "we've sent you a DM" only after the private reply went out.
- Answer general questions, such as care or materials, in public: they help the post.

## Sources to re-check
- Instagram private replies: https://developers.facebook.com/docs/messenger-platform/instagram/features/private-replies/
- Messenger Platform and IG Messaging API policy: https://developers.facebook.com/documentation/business-messaging/messenger-platform/policy
- FTC, disclosures for social media influencers: https://www.ftc.gov/business-guidance/resources/disclosures-101-social-media-influencers
