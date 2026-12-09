# Example: Saltline

A made-up business, to show the play producing real work. Don't copy its details into a real campaign.

## Business
Saltline is a surf-forecast app for the US East Coast, $6 a month after a free week. Its forecaster, Dana Moreau, writes a daily swell note. Surfers ask on Reddit and X whether a swell will work at their break, and share session photos on Instagram. In this example, Instagram, Threads and Reddit are connected through Composio, and Saltline has added its own X app in Campaign → Tools. Analytics is connected.

## Why this idea
Ideas 45 (daily teaching thread), 50 (data chart posts), 79 (photo carousels), 71 (Instagram reply desk) and 99 (Reddit community answers). Saltline has first-hand forecasts every day, and its buyers already talk about swells in public.

## Campaign
```yaml
id: social
name: Social
description: Daily swell facts on X and Threads, forecast carousels on Instagram and plain answers on r/surfing, all published through the connected accounts.
orchestrator: social__orchestrator
agents: [social__orchestrator, social__scout, social__social-writer, social__designer, social__publisher]
integrations: [instagram, threads, reddit, x, google-analytics]
integration_categories: [analytics, "social media accounts"]
goals:
  - East Coast surfers follow Saltline and start the free week; track replies per post, profile visits and trials from social links, with targets after four weeks.
plans:
  - "X: one dated swell fact or chart a day at 6:30 local time, a thread on big swells. Threads: the same day's idea as a short conversational post. Instagram: three forecast carousels a week. Reddit: answers in r/surfing and regional subreddits where the rules allow brand accounts."
  - Apply the profile kit first; the publisher applies the fields the APIs allow, and the rest is one to-do with exact text and files.
  - Reply desk hourly, listening twice a day, review daily and weekly. No faster jobs.
  - Swell heights and periods name the buoy or model run they come from.
```

## Team
| Agent | Per run | Toolsets | Skills |
|---|---|---|---|
| social__orchestrator | Next week's post plan per platform, review note on replies and visits | file, web, skills, memory, session_search, kanban, integrations | social-strategy, content-pillars, content-calendar, analytics-and-reporting |
| social__scout | Up to 15 fresh swell questions with venue rules | file, web, browser, skills, memory, kanban, integrations | reddit-marketing, audience-research, social-seo |
| social__social-writer | Posts and reply publications in each platform's format | file, web, skills, memory, kanban | x-growth, thread-writer, threads-post, caption-writer, reply-and-comment-writer, humanizer |
| social__designer | Forecast carousels and charts as previews | file, web, skills, memory, kanban | carousel-writer, infographic-and-data-viz, design-and-templates |
| social__publisher | Approved publications delivered at their time, URLs recorded | file, web, skills, memory, kanban, integrations | scheduling-and-queue, platform-specs-and-validation |

## First week
- Profile kit applied on X, Instagram and Threads, with the remaining fields in one to-do.
- Seven X posts, seven Threads posts and three Instagram carousels published at their times; the carousels' images came from previews and needed no website hosting.
- Every comment and mention answered within the hour, and five Reddit answers where the venue allowed them.
