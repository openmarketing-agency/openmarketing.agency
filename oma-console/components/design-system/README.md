# Design system

The console's design system, drawn on the "OMA Design System · Harbor" design canvas: Bricolage Grotesque
headings over Figtree, pastel surfaces, and a few mascots that move. Screens are built from it in layers.

| Layer | Where | Holds |
| --- | --- | --- |
| Tokens | `tokens.css` | Fonts, the ink and colours, shadows, easing. Nothing else defines a colour. |
| Primitives | `primitives.css`, `motion.css`, `scene.css` | `ds-*` classes: cushion, well, card, pill, glass, tick, chip, band, sheen, beads, avatar, word, kbd, ring, live dot, quiet link, step pills, scenes, motion. `data-tint` picks a colour for any of them. |
| Surfaces | `surfaces.css` | `ds-*` classes the console's own pages are laid out with: page, panel, tabs, fields, dialog, notes such as the tip, the done line and the next step, and the "Technical details" fold (`ds-tech`) that keeps raw messages out of plain text. |
| Components | `*.tsx`, exported from `index.ts` | React parts with behaviour or variants: `Cushion`, `Scene`, `StepPills`, `CrewAvatar`, `CrewStack`, `HarborWord`, `ChannelChip`. |
| Art | `art.ts` → `public/design-system/` | Every picture by name, with the canvas blob it's exported from. |
| Screens | next to their route, such as `app/onboarding/link.css`, `progress/research.css`, `plan/plan.css` | Layout only, prefixed by screen (`flow-*` for onboarding). |

`design-system.css` loads all of it once, from `app/globals.css`.

## Rules

- A screen composes primitives and adds layout. If it needs a new colour, shadow or surface, add it here first.
- Use `Cushion` for buttons and for links that look like buttons (`asChild`), not raw gradients.
- Ask `art.ts` for pictures by name. Never hard-code a picture's path in a screen.
- Every loop in `motion.css` stops under `prefers-reduced-motion`; a screen's own animations must too.

## Art

The pictures live in the canvas's asset store, which can't be read from here, so each entry in `art.ts` names its
canvas blob. To bring one in, export that blob (the canvas's "Download" gives a zip with an `assets/` folder named by
blob id), convert it to WebP at the entry's `file` under `public/`, and pass `true` as the entry's third argument.
Until then screens draw a stand-in: scenes use the gradients in `scene.css`, objects fall back to an icon.

Not exported yet: the plan scene (`scenes.plan`), so the plan screen's hero shows its gradient stand-in.
