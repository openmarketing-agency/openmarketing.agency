---
name: nano-banana
description: >-
  Use to write great prompts for Nano Banana (Google's Gemini image model: Nano Banana Pro = Gemini 3
  Pro Image) to generate or edit images for social media — the image-prompt-craft mini-skill. Run when
  the user wants a nano-banana / Gemini image prompt, an AI image for a post (quote graphic, carousel
  slide, thumbnail, infographic, product shot, ad creative), or conversational image editing. Reads
  brand-profile for brand colours/style. Strengths: best-in-class legible in-image text (route
  typography/layout-led design to ideogram), multi-image consistency, conversational editing, and
  Google's photoreal lane (Imagen deprecated); surreal art stays Midjourney's. Teaches prompt anatomy,
  the text-first approach, reference-image consistency, and per-platform aspect ratios. Honest: SynthID
  watermark + AI disclosure; never real identifiable people or copyrighted characters/logos; verify
  spelling/data. The API/connection and OMA upload flow live in tools/integrations/nano-banana.md.
metadata:
  version: 1.0.0
license: MIT
---

# Nano Banana (image prompt craft)

Write prompts that get studio-quality images out of **Nano Banana** — Google's Gemini image model
(**Nano Banana Pro = Gemini 3 Pro Image**; the Flash variant is faster/cheaper). This is the
**prompt-craft** layer of a three-layer setup:

- **Connection/API** (model IDs, auth, the *generate → upload to the campaign's media → attach* flow) →
  `tools/integrations/nano-banana.md`.
- **Prompt craft** (this skill) → how to ask for the right image well.
- **In-skill application** → e.g. `carousel-writer`'s image-prompt-pack.

> Fast-moving area — re-verify model names/capabilities quarterly.

## Reach for Nano Banana when… (match the job)

Its real strengths: **legible in-image text** (best in class), **multi-image/character consistency**,
**conversational editing**, and **Search-grounded infographics**. Reach **elsewhere** for
**typography/layout-led design** (→ `ideogram`) or **surreal/fine-art** aesthetics (Midjourney).
(**Imagen**, the former photoreal sibling, is **deprecated** — Gemini API shutdown Aug 17, 2026 — so
Google-side photoreal work now lands here.) Don't default it to every job. (Details:
`references/when-and-how-to-prompt.md`.)

## Step 0 — Read the brand + the job
**OMA brand context:** Before asking for brand details, read the saved OMA records. In `terminal`, run `hermes -p default config path`; the printed file's parent directory is `<home>`. Use `read_file` on `<home>/oma/brand/config.yaml` and the knowledge base it names in `knowledge_base_file` (older records keep inline `knowledge_base`). Paths in the brand record are relative to `<home>/oma/brand/`: for visual work, also read the design system in `design_system.guidelines` (normally `design/DESIGN.md`) and `design/assets.md`; research such as `research/competitors.md` and `research/own/creatives.md` is there too. Read the `strategy` field of `<home>/oma/playbook/config.yaml` and, for campaign work, `<home>/oma/campaigns/<campaign-id>/config.yaml`. Ask only for what these records don't cover. Save lasting brand changes with `oma-brand` and strategy changes with `oma-playbook`, not in a separate context file.

In this collection, the brand profile, voice, and audience (`brand-profile`, `voice-builder`, `audience-research`) live in the brand record and its knowledge base; the visual brand kit (`design-and-templates`) starts from the design system; the social strategy, content pillars, and goals (`social-strategy`, `content-pillars`, `goals-and-kpis`) live in the playbook `strategy` and the campaign's `goals`.

**OMA publishing:** In OMA, posting, replying and messaging are automatic. You write the copy and make the media; save each finished post or reply as an OMA publication for the campaign's connected account, with its go-live time (`references/social-publishing.md` in `oma-campaigns`). OMA routes it through Approvals in the campaign's mode, and the publisher delivers it through that account and records the live URL. Wherever this skill names OMA, read OMA's publishing; wherever it says the human posts, replies, comments, sends or engages, OMA's publisher does it through the connected account. A person acts only where the platform's API can't (each `channels/<platform>.md` in `oma-campaigns` lists those) and then gets one to-do with the exact text and files. Metrics come from the campaign's analytics, never invented. Where the rest of this skill disagrees, this paragraph wins.


Load the brand profile (colours, visual style, do/don't). Identify the **job** (quote graphic /
carousel / thumbnail / infographic / product shot / background / ad / edit) and the **platform
aspect ratio**.

## Step 1 — Write the prompt (natural language, not keyword spam)

Describe, don't pad. Include **subject · composition/camera · action/context · lighting/atmosphere ·
style/medium · constraints + exact text**. Drop "4k, masterpiece, trending on artstation" tokens —
modern Gemini models reason over natural language. Bake in the **brand** palette/style. Set the
**aspect ratio**. Iterate cheap at 1K, finalize at 2K/4K. See `references/when-and-how-to-prompt.md`.

## Step 2 — Use the superpowers deliberately

- **Text:** put the **exact words in quotes** + font + placement; settle the **copy first** (the
  text-first approach), keep it short, and **verify the spelling** in the output.
- **Consistency:** use **reference images** and a **locked style description**; generate a set **one at
  a time** ("everything the same except X"); hold the aspect ratio; review for drift.
- **Editing:** natural-language changes to a hero image for locale/seasonal/A-B variants.

See `references/text-and-consistency.md`.

## Step 3 — Pick the recipe

Adapt a pattern for the job (quote graphic, carousel set, thumbnail, infographic, product/lifestyle,
background, ad), with the right aspect ratio and brand grounding. See `references/social-recipes.md`.

## Step 4 — Verify, disclose, ship

- **Verify** rendered text and any infographic **data** before publishing (the model can misspell /
  misplace facts).
- **Disclose** AI generation per platform/region (Meta "Made with AI", EU AI Act); every image carries
  a **SynthID** watermark (+ C2PA) — don't strip it or pass the image off as a non-AI photo.
- **Ship:** generate per the integration guide → **upload bytes to the campaign's media → attach to the
  post** via `scheduling-and-queue`. OMA's publisher doesn't make images; the designer does.

## Quality bar — self-check

- Did I **match the tool to the job** (and say when to use another model)?
- Is the prompt **natural-language and specific** (subject/composition/lighting/style/text), **brand-
  grounded**, with the **right aspect ratio**?
- For text: **exact words in quotes** + font + placement, **copy-first**, **spelling verified**?
- For sets: **references + locked style**, one-at-a-time, reviewed for drift?
- Did I handle **SynthID + disclosure**, **verify text/data**, and **refuse real people / IP**?
- Did I point to **`tools/integrations/nano-banana.md`** for the API + OMA flow (no claim that
  OMA generates images)?

## Edge cases & pushback

- **Photoreal headshot / surreal art** → suggest the better-fit model; don't force Nano Banana.
- **"logo, 4k, masterpiece, trending…"** → rewrite into a specific scene description; drop token spam.
- **Real person / copyrighted character / brand style** → refuse; offer an original alternative.
- **"Post it as a normal photo"** → SynthID + disclosure; don't disguise AI imagery.
- **Long paragraph of in-image text** → expect errors; shorten + verify (or finish in a design tool).
- **"Generate it in OMA"** → OMA doesn't generate; this skill prompts the model, then the
  image is uploaded to Media and attached.

## Related

- `tools/integrations/nano-banana.md` — API/model IDs, auth, pricing, the upload-to-OMA flow.
- `carousel-writer` (image-prompt-pack), `reels-script` — consuming skills; `ideogram` — typography sibling.
- `brand-profile` — the visual brand; `caption-writer`/`hook-writer` — the in-image copy.
- `scheduling-and-queue` — attach the image to a post and publish.

## References

- `references/when-and-how-to-prompt.md` — when to reach for it vs other models, and the prompt anatomy.
- `references/text-and-consistency.md` — the two superpowers: legible in-image text and multi-image consistency/editing.
- `references/social-recipes.md` — adaptable prompt patterns per social job + aspect ratios.
- `references/examples.md` — weak→strong prompts, a consistent carousel, an edit, and honest scope.
