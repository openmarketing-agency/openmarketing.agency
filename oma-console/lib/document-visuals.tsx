"use client";

/** Registers visual OpenUI primitives for source quotations, qualitative comparisons, measured values, and ordered phases. */

import { defineComponent } from "@openuidev/react-lang";
import { useId } from "react";
import { z } from "zod/v4";

import { comparableBarValues } from "./document-visual-values";

export const PullQuote = defineComponent({
  name: "PullQuote",
  description: "Display a short, verbatim source passage as a typographic specimen. Useful for brand voice, a promise, or a participant quote. Include attribution only when supplied by the source.",
  props: z.object({
    quote: z.string().min(1).describe("One verbatim excerpt from the source, with no surrounding quotation marks added."),
    attribution: z.string().optional().describe("The source speaker or work, if stated."),
  }),
  component: ({ props }) => (
    <figure className="doc-visual-quote">
      <span className="doc-visual-quote-mark" aria-hidden="true">“</span>
      <blockquote>{props.quote}</blockquote>
      {props.attribution && <figcaption>{props.attribution}</figcaption>}
    </figure>
  ),
});

const comparisonSide = z.object({ label: z.string().min(1), text: z.string().min(1) });

export const SideBySide = defineComponent({
  name: "SideBySide",
  description: "Show two directly related examples, options, or findings from the document in parallel. Both sides have equal emphasis. Use short source labels and keep the comparison concrete.",
  props: z.object({ title: z.string().min(1), left: comparisonSide, right: comparisonSide }),
  component: ({ props }) => (
    <figure className="doc-visual-pair">
      {props.title && <figcaption>{props.title}</figcaption>}
      <dl>{[props.left, props.right].map((side, index) => (
        <div key={index}><dt>{side.label}</dt><dd>{side.text}</dd></div>
      ))}</dl>
    </figure>
  ),
});

export const ComparisonBars = defineComponent({
  name: "ComparisonBars",
  description: "Compare at least two nonnegative amounts on one scale as horizontal bars. Copy each source category label or a verbatim phrase and the exact formatted value, including its units. Use comparable peers; keep totals, ranges, qualifiers, and unrelated metrics outside the chart.",
  props: z.object({
    title: z.string().min(1),
    items: z.array(z.object({
      label: z.string().min(1),
      value: z.string().min(1).describe("A source amount written with the same unit as every other row, such as '$1,500', '24 days', or '12%'. Use the original units and precision."),
    })).min(2),
  }),
  component: function ComparisonChart({ props }) {
    const caption = useId();
    const amounts = comparableBarValues(props.items.map(({ value }) => value));
    const maximum = amounts ? Math.max(...amounts) : 0;
    return (
      <figure className="doc-visual-bars" aria-labelledby={props.title ? caption : undefined}
        aria-label={props.title ? undefined : "Comparison of source values"}>
        {props.title && <figcaption id={caption}>{props.title}</figcaption>}
        <dl>{props.items.map((item, index) => (
          <div key={index}>
            <dt>{item.label}</dt>
            <dd>{amounts && <span className="doc-visual-bar-rail" aria-hidden="true">
              <i style={{ width: (maximum ? amounts[index] / maximum * 100 : 0) + "%" }} />
            </span>}<strong>{item.value}</strong></dd>
          </div>
        ))}</dl>
      </figure>
    );
  },
});

export const KeyFigures = defineComponent({
  name: "KeyFigures",
  description: "A typographic strip for independent facts or targets. Use for different measures or time windows that do not share a scale. Keep each exact value with its label and complete deadline or qualifier.",
  props: z.object({
    title: z.string().min(1),
    items: z.array(z.object({
      label: z.string().min(1),
      value: z.string().min(1).describe("The concise numeric value with its source units."),
      detail: z.string().optional().describe("The value's stated deadline, baseline, scope, or other qualifier."),
    })).min(1),
  }),
  component: ({ props }) => (
    <figure className="doc-visual-figures">
      {props.title && <figcaption>{props.title}</figcaption>}
      <dl>{props.items.map((item, index) => (
        <div key={index}>
          <dt>{item.label}</dt>
          <dd><strong>{item.value}</strong>{item.detail && <small>{item.detail}</small>}</dd>
        </div>
      ))}</dl>
    </figure>
  ),
});

export const PhaseTrack = defineComponent({
  name: "PhaseTrack",
  description: "Lay out two or more real phases, research stages, or milestones in chronological order on a connected track. Preserve each dated window and its specific action. A standalone alternative to a vertical list of cards.",
  props: z.object({
    title: z.string().min(1),
    phases: z.array(z.object({
      label: z.string().min(1),
      detail: z.string().min(1),
      when: z.string().optional().describe("The exact date, duration, or time window if present."),
    })).min(2),
  }),
  component: ({ props }) => (
    <figure className="doc-visual-track">
      {props.title && <figcaption>{props.title}</figcaption>}
      <ol>{props.phases.map((phase, index) => (
        <li key={index}>
          {phase.when && <small>{phase.when}</small>}
          <strong>{phase.label}</strong><p>{phase.detail}</p>
        </li>
      ))}</ol>
    </figure>
  ),
});
