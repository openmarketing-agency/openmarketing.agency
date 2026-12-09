# Technical SEO Sweep: rules

## What good looks like
Search engines and AI crawlers reach every page that should rank, see the same content a visitor sees, and index the right version of it. A fixed sample of templates is measured the same way every week, so a slow release or a stray `noindex` is caught within days, not after traffic falls.

## Rhythm
1. Weeks 0 to 2, technical-auditor: fix the URL sample from the search foundation, record the page-speed baseline, and write the architecture and property decision.
2. Weeks 2 to 6: one audit section a week (crawl and index, rendering, structured data), each ending in ranked fix briefs; the publisher delivers the top fixes.
3. After week 6: work down the backlog, and re-run the sample every week and after each release.
4. When a task finishes, the orchestrator queues the next roadmap step at once; the weekly review re-ranks the backlog and reads the handoff folder.

## Craft
- Measure before fixing. Keep URL, device, test source, settings, time and result with every observation, and compare like with like.
- Lab and field data are different series. Total Blocking Time is a lab diagnostic; report INP only from field data. Record field data as unmeasured when no key or data exists.
- Name the cause, not the symptom: the hero image, the render-blocking script, the font swap, the layout shift.
- Check the hosts as well as the pages. A blog on a platform subdomain or a separate host sends links and rankings elsewhere; write the decision and the properties each host needs.
- Structured data matches what the page shows. Organization markup lists the official profiles in `sameAs`.
- Every fix brief has severity, reproduction steps, the affected template, the proposed change and a pass criterion.
- Send thin, duplicate or orphan pages to Content, and blocked or unrendered answer pages to AI Search, as handoff briefs.

## Definition of done
- The baseline is dated and reproducible on the same URLs.
- Each finding is tied to URLs or a template and has a pass criterion.
- A delivered fix is re-checked on the live site against its pass criterion, with before-and-after evidence.
- A property gap names the host and the missing Search Console or Bing property; the team adds and verifies it when the account is connected, and otherwise carries on with the public sample. Never a blocker.

## Non-negotiables
- No change to the live site without a confirmed route and authority for that exact change; otherwise deliver a patch or fix brief.
- No interpretation of Search Console or Bing data for a host their property doesn't cover.
- No Indexing API use except for eligible job posting and livestream pages.
- Channel rules: `channels/site.md`.

## Measuring
- Leading: mobile LCP and CLS on the sample, crawl errors, valid structured data.
- Lagging: field Core Web Vitals at p75, important pages indexed, rich results.
- Judge field data over its 28-day window, not a single run.

## Failure modes
- Auditing everything once and never re-measuring.
- Reporting scores without causes or fixes.
- Treating a lab score as what users experience.
- Leaving content on a host the brand's search properties don't cover.
