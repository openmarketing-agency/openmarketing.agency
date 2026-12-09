# AI Search and Citations: rules

## What good looks like
The same set of buyer questions is asked the same way every two weeks, and the team can say how often answers mention the brand and cite its pages, out of how many valid answers. Each gap gets one concrete fix: a clearer answer asset with first-hand evidence, a crawler or rendering fix, or an off-site source handed to the team that can earn it.

## Rhythm
1. Weeks 0 to 2: fix the question set and record the baseline, or the public eligibility and source audit when sampling is unavailable.
2. Weeks 2 to 6: one source-gap or brand-fact audit, then the first answer asset and the handoff briefs it implies.
3. Twice a month: resample the same set under the same settings.
4. When a task finishes, the orchestrator queues the next roadmap step at once; the weekly review reads the latest sample and the handoff folder.

## Craft
- Keep the question set fixed. Add a question only by replacing one, and record the change.
- Record question, engine, surface or model, locale, date, status, brand mention, cited links and the owned page cited, with the evidence.
- Verify where each cited link resolves. A ranking page or a retrieved source is not a citation.
- Keep API samples, public samples, native Search Console or Bing reports, and analytics referrals as separate series.
- Write answer assets from facts the brand actually has: product details, measurements, prices, comparisons, its own data. Put the answer in plain rendered text near the top.
- Check `OAI-SearchBot` separately from `GPTBot`, and Google's AI inclusion control where property access allows.
- Send on-page fixes for Content's pages, off-site sources and external profiles to Authority, and crawler or rendering fixes to Technical, as handoff briefs.

## Definition of done
- Every sample table states its denominator and its unmeasured results.
- An answer asset has every claim sourced and the question it targets named.
- A published asset is checked in the rendered page and submitted to Bing once; if Bing Webmaster Tools is still not connected after the 24-hour wait, the submission is recorded as skipped and the sitemap carries the URL.
- A handoff brief names the target, the evidence, the proposed change and how to verify it.

## Non-negotiables
- No invented facts, statistics, reviews or quotes in answer assets.
- No edits to pages another campaign owns; send a handoff instead.
- No hidden text or content shown only to crawlers.
- Paid sampling stays within the campaign's monthly cap.
- Channel rules: `channels/site.md`.

## Measuring
- Leading: answers mentioning the brand per valid answer, open eligibility issues, assets published.
- Lagging: answers citing an owned URL per valid answer, assistant referral sessions.
- Judge citation rates over several resamples, not one.

## Failure modes
- Changing the question set or settings between samples, so nothing compares.
- Treating an organic ranking as an AI citation.
- Writing generic "AI-friendly" copy with nothing first-hand in it.
- Sitting inside a paused campaign, so the baseline never starts.
