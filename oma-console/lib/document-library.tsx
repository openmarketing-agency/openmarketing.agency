"use client";

/** Defines the read-only OpenUI components available to the document design model and renderer. */

import { createLibrary, defineComponent } from "@openuidev/react-lang";
import { CardHeader, InlineHeader } from "@openuidev/react-ui";
import { openuiLibrary } from "@openuidev/react-ui/genui-lib";
import { createContext, useContext } from "react";
import { z } from "zod/v4";

import { ComparisonBars, KeyFigures, PhaseTrack, PullQuote, SideBySide } from "./document-visuals";

/** Keeps a model-chosen color to a literal six-digit hex value before it reaches a style attribute. */
export function swatch(hex: string) {
  const value = hex.trim();
  return /^#[0-9a-f]{6}$/i.test(value) ? value : undefined;
}

export const DocumentCoverTitle = createContext<string | undefined>(undefined);

function DocumentHeader({ title, subtitle, inline }: { title?: string; subtitle?: string; inline?: boolean }) {
  const cover = useContext(DocumentCoverTitle);
  // A saved design may be reused under a different record name. Compare against the cover actually on screen.
  const repeated = cover && title?.trim().toLowerCase() === cover.trim().toLowerCase();
  if (inline) return <InlineHeader heading={repeated ? "" : title ?? ""} description={subtitle} />;
  if (repeated) return subtitle ? <CardHeader title={subtitle} /> : null;
  return <CardHeader title={title} subtitle={subtitle} />;
}

const displayComponents: typeof openuiLibrary.components = {
  ...openuiLibrary.components,
  CardHeader: defineComponent({
    ...openuiLibrary.components.CardHeader,
    component: ({ props }) => <DocumentHeader title={props.title} subtitle={props.subtitle} />,
  }),
  InlineHeader: defineComponent({
    ...openuiLibrary.components.InlineHeader,
    description: "An unboxed section heading with an optional one-line source detail. A figure with its own title needs no additional heading.",
    component: ({ props }) => <DocumentHeader inline title={props.heading} subtitle={props.description} />,
  }),
};

const ColorSwatches = defineComponent({
  name: "ColorSwatches",
  description: "Brand colors as swatches. Use only six-digit hex codes written in the document.",
  props: z.object({
    colors: z.array(z.object({
      name: z.string(), hex: z.string().describe("A six-digit hex code from the document, such as #1A2B3C."),
      usage: z.string().optional().describe("Where the color is used, from the document."),
    })),
  }),
  component: ({ props }) => <ul className="openui-doc-swatches">
    {props.colors.map((color, index) => {
      const hex = swatch(color.hex);
      return <li key={index}>
        <span style={hex ? { background: hex } : undefined} aria-hidden="true" />
        <strong>{color.name}</strong>
        <code>{hex?.toUpperCase() ?? color.hex}</code>
        {color.usage && <small>{color.usage}</small>}
      </li>;
    })}
  </ul>,
});

/** Read-only upstream components supported in saved document programs. */
export const documentComponents = [
  "Stack", "Card", "CardHeader", "InlineHeader", "TextContent", "MarkDownRenderer", "TextCallout", "Callout", "Separator",
  "Tabs", "TabItem", "Accordion", "AccordionItem", "Steps", "StepsItem", "Table", "Col", "TagBlock", "Tag", "Icon",
  "EntityList", "ListBlock", "ListItem", "SnippetCardBlock", "SnippetCardItem", "OverviewCardBlock", "OverviewCardItem",
  "ContextCardBlock", "ContextCardItem", "CompositeCardBlock", "CompositeCardItem", "Text", "BoldText", "IconText",
  "MetricIndicatorInline",
] as const;

const contentComponents = [
  ...documentComponents.map((name) => displayComponents[name]),
  PullQuote, SideBySide, ColorSwatches, ComparisonBars, KeyFigures, PhaseTrack,
];
const columnContent = z.array(z.union(contentComponents.map((component) => component.ref))).min(1);
const SplitRow = defineComponent({
  name: "SplitRow",
  description: "Place two related groups of components on the same row. Use equal for peers, wide-left for a main finding with supporting evidence, or wide-right when the second group needs more space. Each group reads from top to bottom; the left group reads first on narrow screens. Put full-width sections directly in the parent Stack.",
  props: z.object({
    left: columnContent,
    right: columnContent,
    widths: z.enum(["equal", "wide-left", "wide-right"]).optional(),
  }),
  component: ({ props, renderNode }) => (
    <div className="doc-split-row" data-widths={props.widths ?? "equal"}>
      <div className="doc-split-grid">
        <div className="doc-split-column">{renderNode(props.left)}</div>
        <div className="doc-split-column">{renderNode(props.right)}</div>
      </div>
    </div>
  ),
});

const groups = [
  { name: "Layout", components: ["Stack", "SplitRow", "Card", "CardHeader", "InlineHeader", "Separator", "Tabs", "TabItem", "Accordion", "AccordionItem"] },
  { name: "Text", components: ["TextContent", "MarkDownRenderer", "TextCallout", "Callout", "TagBlock", "Tag", "Icon"] },
  { name: "Document visuals", components: ["PullQuote", "SideBySide", "ColorSwatches", "ComparisonBars", "KeyFigures", "PhaseTrack"] },
  { name: "Structured content", components: ["Steps", "StepsItem", "Table", "Col", "EntityList", "ListBlock", "ListItem"] },
  { name: "Card grids", components: [
    "SnippetCardBlock", "SnippetCardItem", "OverviewCardBlock", "OverviewCardItem", "ContextCardBlock", "ContextCardItem",
    "CompositeCardBlock", "CompositeCardItem", "Text", "BoldText", "IconText", "MetricIndicatorInline",
  ] },
];

export const documentLibrary = createLibrary({
  root: "Stack",
  componentGroups: groups,
  components: [...contentComponents, SplitRow],
});
