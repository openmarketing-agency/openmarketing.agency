/** Design-system guidance, per-document briefs, and a validated worked example for OpenUI document layouts. */

export type LayoutDocumentKind = "brand" | "playbook" | "research";

/** How OMA's design system expects generated pages to use the components. Applies to every document. */
export const designSystemRules = [
  "Output format: the reply is parsed as code. Return the program only, with no introduction, explanation, Markdown fence, or comment. Write one statement per line and write root first.",
  'Strings and arguments: wrap every string in straight double quotes. Inside a string, escape a double quote as \\" and write a line break as \\n. Arguments are positional. Write Card([body], "sunk"), never Card(children: [body], variant: "sunk").',
  "Design system: the page renders inside OMA's console, which already supplies the typeface, colors, spacing, borders, and surfaces. Express hierarchy only through component choice, order, and the documented variants. Never add colors outside ColorSwatches, emoji, decorative characters, ASCII rules, or Markdown headings inside text to imitate styling.",
  'Spacing: give the root Stack the "xl" gap. Use "m" for a Stack that groups components inside one band. Leave Card spacing at its default.',
  "Headings: open each major band with an InlineHeader that uses the document's own heading in sentence case, shortened to five words or fewer when needed. Never use wording from these instructions as visible text. A figure with its own title, such as KeyFigures, PhaseTrack, ComparisonBars, or SideBySide, replaces that heading. Never place two headings in a row.",
  "Balance: pair sections in a SplitRow only when both sides end at about the same height, so neither column leaves a blank area beside the other. Estimate height by counting rendered items: each swatch, table or list row, step, and short paragraph is one line. When one side would be more than about one and a half times as tall, move items from the long side to the short one, or keep both sections full width; a wider column does not fix a height gap. A ColorSwatches with more than four colors, a Table or EntityList with more than six rows, and a list with more than six items each take their own full-width band unless the other side is just as tall.",
  "EntityList is for short label and value facts, with values under about twelve words and labels of one to three words. Add its header only when the document gives column headings, and never invent one. Use a Table or TextContent for longer values. Never put an EntityList or Table in the narrow side of a wide-left or wide-right SplitRow.",
  'Semantic color comes only from TextCallout variants: "info" for context and definitions, "success" for proven results and approved choices, "warning" for risks, constraints, and assumptions, "danger" only for explicit prohibitions or blockers, and "neutral" for notes. Use at most one callout in a band.',
  'Cards: "card" is a self-contained reference panel, "sunk" is supporting evidence or an aside beside a primary item, and "clear" groups content without a border. Never put a Card inside another Card.',
  'Text: use TextContent "large" only for one opening sentence under about 30 words, "default" for body copy, and "small" for sources and footnotes. Keep each block under about 90 words. Split long source prose into several blocks, and keep source lists as Steps, EntityList, or a Markdown list. Turn a run of quoted lines into a list instead of one long sentence.',
  'Tables: use at most six columns. Every Col data array has the same length and holds one source column in row order. Use "number" for numeric columns. Where the source marks a cell as having no value, with a word such as "none" or "n/a", write "—" instead.',
  "Density: aim for four to nine root bands, at most three SplitRows, and at most one PullQuote. Every band should earn its place by showing a different part of the source.",
  'Sources: research notes often end each fact with "— https://…" citations. Drop those addresses from body text, keep each claim, and gather the distinct links once in a final "Sources" band as a TextContent "small" Markdown list of links labelled by host and path, such as [clozva.shop/about](https://clozva.shop/about). Keep any link the reader must act on, such as a booking page, beside its action.',
  "Hierarchy: every page has one opening band that a reader understands in five seconds, then reference bands, then gaps, risks, or open questions, then Sources. Within a band, the most important item comes first and supporting detail follows in smaller type, a sunk Card, or an Accordion.",
];

/** A short brief for each kind of saved document, appended to the shared system prompt. */
export const documentBriefs: Record<LayoutDocumentKind, string> = {
  brand: "Document type: brand guide. Writers and designers use it to apply the brand. Suggested bands, using only those the source supports: (1) the promise or tagline as a PullQuote; (2) a wide-left SplitRow with positioning prose beside a short EntityList of identity facts (name, category, market, stage); (3) audience; (4) how the brand sounds, as an EntityList of traits beside the brand's own lines, or SideBySide for do-versus-don't; (5) palette as ColorSwatches and type or motifs as text, in their own full-width band when the palette has more than four colors; (6) offers as a Table; (7) proof points as KeyFigures or a success callout, and missing proof as a warning callout; (8) Sources.",
  playbook: "Document type: campaign playbook. The team carries it out. Suggested bands, using only those the source supports: (1) the goal as a large TextContent sentence with its targets as KeyFigures; (2) the plan in order as PhaseTrack or Steps; (3) channels or audiences as Tabs or a Table with owners and cadence; (4) messages and offers; (5) approvals, dependencies, and risks as warning callouts; (6) measurement: what is tracked and where; (7) Sources.",
  research: "Document type: research. Readers make decisions from it. Suggested bands, using only those the source supports: (1) the main finding or answer as a large TextContent sentence or KeyFigures; (2) evidence beside the claim it supports in a wide-left SplitRow, with figures as KeyFigures or ComparisonBars; (3) competitors or segments as a Table; (4) implications or recommendations as a success or info callout; (5) uncertainty, conflicting figures, and open questions as warning callouts; (6) Sources.",
};

/** The Markdown the worked example was composed from. Tests validate the example program against it. */
export const exampleMarkdown = `# Northwind brand guide

> Plan less. Ship more.

## Positioning

Northwind is the planning tool for small product teams who would rather build than schedule.

## Voice

- **Direct**: "Ship the fix today." Not "We might consider addressing this."
- **Warm**: "Nice work, the release is live." Not "Task completed."

## Palette

- Harbor \`#276392\`: primary actions and links
- Sand \`#F2E8D5\`: page backgrounds

## Proof

- Teams save 4 hours a week
- 92% renew after year one

## Launch plan

1. Week 1: private beta with 20 teams
2. Week 3: public waitlist opens
3. Week 6: general availability on all plans

## Risks

Pricing has not been tested with agencies.
`;

/** A complete program in the house style. Shown for syntax and composition, never as content to copy. */
export const exampleProgram = [
  'root = Stack([promise, identity, proof, plan, risk], "column", "xl")',
  'promise = PullQuote("Plan less. Ship more.")',
  'identity = SplitRow([positioningHead, positioning, voiceHead, voice], [palette], "wide-left")',
  'positioningHead = InlineHeader("Positioning")',
  'positioning = TextContent("Northwind is the planning tool for small product teams who would rather build than schedule.", "large")',
  'voiceHead = InlineHeader("Voice")',
  'voice = EntityList([{left: "Direct", right: "\\"Ship the fix today.\\" Not \\"We might consider addressing this.\\""}, {left: "Warm", right: "\\"Nice work, the release is live.\\" Not \\"Task completed.\\""}])',
  'palette = ColorSwatches([{name: "Harbor", hex: "#276392", usage: "Primary actions and links"}, {name: "Sand", hex: "#F2E8D5", usage: "Page backgrounds"}])',
  'proof = KeyFigures("Proof", [{label: "Teams save", value: "4 hours", detail: "a week"}, {label: "Renew", value: "92%", detail: "after year one"}])',
  'plan = PhaseTrack("Launch plan", [{label: "Private beta", detail: "With 20 teams", when: "Week 1"}, {label: "Public waitlist", detail: "Waitlist opens", when: "Week 3"}, {label: "General availability", detail: "On all plans", when: "Week 6"}])',
  'risk = TextCallout("warning", "Risks", "Pricing has not been tested with agencies.")',
].join("\n");

export const documentExamples = [
  "A complete program for a short brand guide. It shows syntax and the house style only. Compose your own bands for the source in the user message and never reuse this example's wording.\n\n" + exampleProgram,
];
