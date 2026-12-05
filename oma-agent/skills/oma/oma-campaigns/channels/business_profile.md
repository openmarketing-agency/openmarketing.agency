# Google Business Profile: channel rules

Checked 2026-11-24.

## Who publishes
The publisher uses the Business Profile API for profile posts and replies to reviews, following the campaign's publication mode. Review requests are sent by email or SMS to customers, never posted on the profile.

## Asking for reviews
- Ask every customer in a defined cohort, for example every patient seen last week. Never ask only happy customers, and never discourage negative reviews.
- No incentives of any kind for reviews: no discounts, gifts or entries.
- Neutral wording. Ask for honest feedback, and never suggest a rating or what to write.
- Staff, owners, friends and family don't review the business.

## Replying to reviews
- Reply to every review, positive or negative, within 2 business days.
- Healthcare and other regulated businesses: never confirm that the reviewer is a patient or client, and never mention treatment, appointments, insurance or any detail the reviewer didn't post. US regulators have fined dental practices for disclosing patient information in review replies. Use a general reply and invite the person to call.
- Never argue, threaten, or pressure anyone to change or remove a review.

## Limits
- 1 request per customer per visit, plus at most 1 reminder.
- Incentives offered: 0.

## Formats and media
- Updates, offers and events with at most 1,500 characters and one image.
- Keep phone numbers out of the post text; posts with contact details in the text can be rejected.

## When the platform says no
Kinds are explained in `references/social-publishing.md`.

| What happens | Kind | What to do |
|---|---|---|
| A rate limit or a posting cap | wait | `retry` with the platform's reset time |
| The post is rejected by policy | content | Finish with `next_step: revise` |
| The location isn't verified or access is missing | setup | Finish with `next_step: reconnect` |

## Public questions
- Reply to questions on reviews in general terms and invite the person to call or message the business. Never confirm personal details in public.

## What the review shows
Every review or approval request shows the post or profile change as it will appear on the listing, with its image and call-to-action button. Publish it as one asset and attach the screenshot. Name it in the draft's `preview`.

## Sources to re-check
- Google Business Profile, prohibited and restricted content in reviews: https://support.google.com/business/answer/3474122
- HHS, settlement with a dental practice over review replies: https://www.hhs.gov/about/news/2022/12/14/hhs-civil-rights-office-enters-settlement-with-dental-practice-over-disclosures-of-patients-protected-health-information.html
- FTC rule on fake reviews and testimonials: https://www.ftc.gov/news-events/news/press-releases/2024/08/federal-trade-commission-announces-final-rule-banning-fake-reviews-testimonials
