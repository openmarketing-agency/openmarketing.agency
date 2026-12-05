# Newsletter: rules

## What good looks like
Every issue goes out on time, looks like the brand, and gives subscribers one thing worth clicking. Issues are built on templates a person has approved, so they stay consistent from week to week.

## Team
The roster is the minimum. Add any other role the campaign needs, such as a researcher who gathers news and sources for each issue, a curator, or an editor, following the play schema: each role has a clear per-run handover, and only the publisher writes to the newsletter platform.

## Templates first
By default, templates come before the first issue. Skip this only when the campaign's brief or plans say so, for example "use the existing template".

1. The designer makes the templates, publishes each one as a preview (`hermes --run-module hermes_cli.oma_workspace.previews publish <campaign> <name> <folder>`), and asks for approval on the task (`kanban_block` kind `needs_input`) with the preview link.
2. The orchestrator makes each issue's writing task a child of the template task, so writing starts once a template is approved.
3. The publisher adds a template to the platform only after that version is approved, and records its ID.
4. When the step is skipped, the orchestrator records which existing template to use, and the publisher checks it exists before the first send.

## Templates
- Use the saved brand design: `palette`, `fonts` and `logos` in the brand's `config.yaml`, and the design system it names. If they're missing, ask rather than invent them.
- Keep them email-safe and readable on mobile and without images.
- Include the platform's content and unsubscribe tags, and the footer that `channels/email.md` requires.

## Rhythm
1. Orchestrator: plan the next issue from what shipped, was published or was learned, and queue the tasks.
2. Writer: the issue within two days, on an approved template, then Humanizer, then save it for the campaign's publication workflow.
3. Publisher: build it, send a test, and schedule or send the approved revision.
4. Weekly review: clicks, replies, unsubscribes and list growth per issue.

## Craft
- One main idea and one primary call to action per issue.
- A subject line that says what is inside, with preview text that adds to it.
- Link the source of every claim. Use tracked short links to the brand's own pages when the campaign has `oma-shlink`.

## Definition of done
- A template is done when it uses the brand design, works on desktop and mobile, has the required footer and unsubscribe link, and the user approved that version.
- An issue is done when it uses an approved template, every fact has a source, Humanizer has been applied, a test send was checked, and the send is scheduled or sent with its ID recorded.

## Non-negotiables
- No issue is sent before a template is approved, unless the brief says to skip the template step.
- Send only to people who opted in, and never to anyone who unsubscribed.
- No invented statistics, quotes, testimonials or brand values.
- Channel rules: `channels/newsletter.md` and `channels/email.md`.

## Measuring
- Leading: issues sent against plan, click rate and replies per issue, unsubscribe and complaint rate.
- Lagging: list growth and conversions from newsletter clicks.
- Open rates are inflated by mail privacy features; judge issues by clicks and replies.

## Failure modes
- Writing the first issue before a template is approved, then rebuilding it.
- Redesigning templates without being asked.
- Sending for the cadence when there is nothing worth saying.
