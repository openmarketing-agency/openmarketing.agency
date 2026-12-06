# Onboarding Stages

The board owns card creation and dependencies. Workers load the stage skills named on their cards and follow the card's narrower instructions. A fixed slot uses `brief` to resolve its target; an empty slot completes without work. Workers merge only their assigned brand config keys with `merge-config`, not direct writes to the shared `config.yaml`.

## First Stage (`start`)

| Card | Waits for |
| --- | --- |
| Brand core: website, profile discovery, launches, integrations, technologies, and docs; no repository clone or code analysis | — |
| Market research | Brand core |
| Search foundation: hosts and properties, page inventory, keyword universe, search competitors, baseline, and eligibility | Brand core |
| Own posts, labels, and summary; ad libraries recorded as deferred | Brand core |
| Playbook: search program tier and draft campaigns with named roles | Brand core, market, search foundation, own posts |

## After Confirmation (`confirm`)

| Card | Waits for |
| --- | --- |
| Screenshots and visual assets | Brand core |
| Design system | Visual assets, own posts |
| Playbook refresh | Playbook, design system |
| Agents and plan per draft campaign: configs, personas, goals, plans, and declared schedules | Playbook refresh |

There are five campaign slots by default, or up to seven for a comprehensive search program. `confirm` registers a script-only job that checks every ten minutes. Once the campaign cards finish, it promotes the enriched drafts and installs new campaigns **paused**. It removes itself after a provisioning attempt; it does not start campaign work or turn declared role schedules into active work.

## Competitors (`competitors`, on request)

| Card | Waits for |
| --- | --- |
| Discovery and scoring (up to 30 candidates); up to five direct competitors at full depth | Brand core |
| Profile and teardown for each occupied slot | Discovery |
| Posts, labels, and summary for each occupied slot; ads recorded as deferred | That slot's profile |
| Landscape and validation (`--full 5 --light 0`) | Every profile and posts card, own posts |

## Ads (`ads`, on request)

| Card | Waits for |
| --- | --- |
| Own ads and labels, replacing deferred records | Own posts |
| Ads and labels for each profiled competitor, when competitor research is on the board | That competitor's posts, landscape |
| Updated landscape with ad evidence, when competitor research is on the board | Every ads card |
