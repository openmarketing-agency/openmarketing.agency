---
name: design-and-templates
description: >-
  The reusable on-brand template-SYSTEM skill -- build a brand kit + a small set of reusable templates so a
  non-designer can produce consistent on-brand graphics fast across formats. Use when someone wants
  templates, a brand kit, a consistent visual system, or help choosing/using a design tool (Canva/Adobe
  Express/Figma). For social, consistency + speed beat bespoke. Uses the BRAND framework. Reads
  brand-profile first. The agent designs the SYSTEM (brand-kit tokens, template set, hierarchy rules,
  workflow); a design tool or the image tools produce the actual graphics; the finished asset enters the
  OMA flow (OMA publishes -- it does NOT design or generate). Honest about the ~70-80%
  on-brand ceiling and AI copyright limits. Distinct from brand-profile (the identity source),
  thumbnail-design + pinterest-pin-design (single asset types), carousel-writer (copy vs visual frame),
  and image-prompt + the image tools (generation vs layout).
version: 1.0.0
---

# design-and-templates

The reusable on-brand **template-system** skill — a **brand kit** + a small set of reusable templates + the
rules + the workflow that let a non-designer ship consistent on-brand graphics fast. The agent **designs the
system**; a **design tool** or the **image tools** produce the graphics; the **finished asset enters the
OMA flow.**

## The POV: consistency + speed beat bespoke
For social, the win isn't one beautiful design — it's **six versions that still look like the same
campaign**, produced fast by a non-designer. The lever is a **small reusable template system anchored in a
brand kit**, which prevents both **brand drift** and generic **"template energy."** **Brand-kit-first makes
the first draft ~80% on-brand instead of ~20%.** The honest ceiling: tools get you **~70–80% on-brand** — a
**human eye finishes the hero work.** The agent designs the **system**; a design tool (Canva/Adobe Express/
Figma) or the image tools **produce** the graphics; **OMA publishes the finished asset.**

## Read these first
**OMA brand context:** Before asking for brand details, read the saved OMA records. In `terminal`, run `hermes -p default config path`; the printed file's parent directory is `<home>`. Use `read_file` on `<home>/oma/brand/config.yaml` and the knowledge base it names in `knowledge_base_file` (older records keep inline `knowledge_base`). Paths in the brand record are relative to `<home>/oma/brand/`: for visual work, also read the design system in `design_system.guidelines` (normally `design/DESIGN.md`) and `design/assets.md`; research such as `research/competitors.md` and `research/own/creatives.md` is there too. Read the `strategy` field of `<home>/oma/playbook/config.yaml` and, for campaign work, `<home>/oma/campaigns/<campaign-id>/config.yaml`. Ask only for what these records don't cover. Save lasting brand changes with `oma-brand` and strategy changes with `oma-playbook`, not in a separate context file.

In this collection, the brand profile, voice, and audience (`brand-profile`, `voice-builder`, `audience-research`) live in the brand record and its knowledge base; the visual brand kit (`design-and-templates`) starts from the design system; the social strategy, content pillars, and goals (`social-strategy`, `content-pillars`, `goals-and-kpis`) live in the playbook `strategy` and the campaign's `goals`.

**OMA publishing:** In OMA, posting, replying and messaging are automatic. You write the copy and make the media; save each finished post or reply as an OMA publication for the campaign's connected account, with its go-live time (`references/social-publishing.md` in `oma-campaigns`). OMA routes it through Approvals in the campaign's mode, and the publisher delivers it through that account and records the live URL. Wherever this skill names OMA, read OMA's publishing; wherever it says the human posts, replies, comments, sends or engages, OMA's publisher does it through the connected account. A person acts only where the platform's API can't (each `channels/<platform>.md` in `oma-campaigns` lists those) and then gets one to-do with the exact text and files. Metrics come from the campaign's analytics, never invented. Where the rest of this skill disagrees, this paragraph wins.

1. **brand-profile** — the identity source this operationalizes.
2. the **recurring content needs** — what you actually post.

## The framework: BRAND
(Depth: `references/the-brand-framework.md`.)
- **B — Build the brand kit:** lock the tokens (colors, fonts, logo, spacing) — the consistency anchor
  (brand-kit-first = ~80% on-brand drafts).
- **R — Reusable templates, a small set:** ~5–7 for the recurring formats only (quote card, carousel frame,
  announcement, Reel cover, Pin); **don't over-build.**
- **A — Anchor each in hierarchy + legibility:** one focal point, type scale, contrast, safe zones,
  mobile-first.
- **N — Name + systematize for speed:** a non-designer fills it in minutes (swap text/image, keep the frame);
  named/organized; Brand Kit + Magic Switch/Resize.
- **D — Deploy on-brand at scale:** brief the image tools (`image-prompt`) for generated imagery; the finished
  graphic enters the OMA flow; consistency across the grid; a human finishes the hero pieces.

## The reality (verify-quarterly)
Design fundamentals (hierarchy/contrast/legibility) are timeless; the **tools** move. **Canva (Magic
Studio)** = social-first default (Brand Kit, Magic Design, Magic Switch/Resize, Dream Lab, Bulk Create; Pro
~$15/mo; ~70% "Canva-style" ceiling + AI credit limits; raw AI generally not copyrightable; Canva Shield
indemnification Enterprise-only). **Adobe Express+Firefly** = premium, **brand-safe** licensed AI + **IP
indemnification**. **Figma** = master design systems/governance (not daily social). Combine by strength zone;
brief the image tools (`image-prompt`) or Dream Lab/Firefly for generated imagery: `references/design-tools-
2026-reality.md`. The brand-kit spec, the starter template set + specs, the hierarchy/legibility rules, the
production workflow + worked examples: `references/building-the-system.md`.

## Honest scope (never violate)
- **The agent** designs the **system** (brand-kit tokens, the template set, hierarchy rules, the workflow) —
  it specs/advises, it doesn't render.
- **A design tool** (Canva/Adobe Express/Figma) or **the image tools** produce the graphics; **the finished
  asset enters the OMA flow** (OMA **publishes** it like any media — it does **NOT** design,
  template, or generate).
- **Tools hit ~70–80% on-brand** — a **human finishes the hero work**; **raw AI generations may not be
  copyrightable** → add human edits; **never fabricate.** (Scope, distinctions + connections:
  `references/scope-and-connections.md`.)

## Distinct from its siblings (route correctly)
**design-and-templates (this)** = the reusable template **SYSTEM + brand kit** · **brand-profile** = the
identity source it operationalizes · **thumbnail-design** / **pinterest-pin-design** = single asset types
(templates **in** the system) · **carousel-writer** = the copy/narrative (this is the visual **frame**) ·
**image-prompt + the image tools** = generation (this is layout/templates) · **profile-optimization** = the
profile assets.

## Where this connects
Reads first: **brand-profile** + the **recurring content needs.** Feeds the format siblings: **thumbnail-
design**, **pinterest-pin-design**, **instagram-reels-publishing** (cover), **carousel-writer** (the frame its
copy fills), **story-writer** — each a template in the system. Briefs for imagery: **image-prompt** →
**ideogram**/**flux**/**nano-banana** (or Dream Lab/Firefly). Publishes via: the **finished
asset** → **scheduling-and-queue → OMA** (post/Pin/cover/carousel media). Design + generation stay in
the design tool / image tools; OMA only publishes.

## Definition of done
A reusable system: a brand kit (locked colors/fonts/logo/spacing) plus a small set (~5–7) of named templates
mapped to the real recurring formats, each with one focal point, a clear type scale, contrast, safe zones,
and mobile-first legibility; a non-designer production workflow (swap text/image → resize → export → into the
OMA flow) using the right tool for the team (Canva default / Adobe Express+Firefly for premium,
indemnified imagery / Figma for the master system), with generated imagery briefed to the image tools via
image-prompt; the honest ceiling stated (tools hit ~70–80% on-brand, a human finishes the hero work, raw AI
generations may not be copyrightable); the finished assets published via OMA; nothing fabricated;
correctly distinguished from brand-profile, thumbnail-design/pinterest-pin-design, carousel-writer, and
image-prompt.
