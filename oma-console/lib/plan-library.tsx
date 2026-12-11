"use client";

/**
 * The OpenUI components a campaign's full plan is laid out with. A layout names goals and plan items only by their
 * number (`PlanPhase("Baseline", "Weeks 0–2", [1, 2, 3])`); the components show the plan's own words, agents and
 * timings from `PlanContent`. So the model arranges the plan and never copies, rewords or invents its text, and its
 * program stays a few short lines.
 */

import { createLibrary, defineComponent } from "@openuidev/react-lang";
import { createContext, useContext } from "react";
import { z } from "zod/v4";

import { objects } from "@/components/design-system/art";
import { CrewAvatar } from "@/components/design-system";
import { MarkdownInline } from "@/components/workspace-document";

import { stepParts, type PlanStep } from "./campaign-plan";

/** The plan a layout's numbers point into: goal 1 is `goals[0]`, plan item 1 is `items[0]`. */
export type PlanContentValue = { goals: string[]; items: PlanStep[] };
export const PlanContent = createContext<PlanContentValue>({ goals: [], items: [] });

const itemNumbers = z.array(z.number().int().min(1).max(32)).min(1);

/** Compares a model's heading with the plan's own words, so the page doesn't say the same thing twice. */
const same = (a = "", b = "") => a.replace(/[–—]/g, "-").trim().toLowerCase() === b.replace(/[–—]/g, "-").trim().toLowerCase();

function Item({ step, number, phase }: { step: PlanStep; number: number; phase: { name: string; when: string } }) {
  const [lead, ...more] = stepParts(step.body);
  // The phase already says when, and a one-step phase may already carry the step's name.
  const times = step.times.filter((time) => !same(time, phase.when));
  const title = step.title && !same(step.title, phase.name) ? step.title : undefined;
  return (
    <li className="pp-step">
      <span className="pp-dot" aria-hidden="true" />
      <div className="pp-step-body">
        {(title || times.length > 0 || !step.title) && <div className="pp-step-head">
          {(title || !step.title) && <h4>{title ? <MarkdownInline text={title} /> : `Step ${number}`}</h4>}
          {times.map((time) => <span key={time} className="pp-when">{time}</span>)}
        </div>}
        {lead && <p>{lead.label && <b>{lead.label}: </b>}<MarkdownInline text={lead.text} /></p>}
        {more.length > 0 && (
          <dl className="pp-parts">
            {more.map((part, index) => (
              <div key={index} data-label={part.label?.toLowerCase()}>
                <dt>{part.label ?? "Also"}</dt><dd><MarkdownInline text={part.text} /></dd>
              </div>
            ))}
          </dl>
        )}
        {step.who.length > 0 && (
          <div className="pp-who">
            {step.who.map(({ id, label, face }) => <span key={id}><CrewAvatar role={face} size={22} title={label} />{label}</span>)}
          </div>
        )}
      </div>
    </li>
  );
}

const PlanGoals = defineComponent({
  name: "PlanGoals",
  description: "The campaign's goals, shown in the plan's own words. List every goal number once, usually as the first section.",
  props: z.object({
    heading: z.string().min(1).max(48).describe("A short heading, such as \"What it's for\"."),
    goals: itemNumbers.describe("Goal numbers, such as [1] or [1, 2]."),
  }),
  component: ({ props }) => <Goals heading={props.heading} numbers={props.goals} />,
});

function Goals({ heading, numbers }: { heading: string; numbers: number[] }) {
  const { goals } = useContext(PlanContent);
  const shown = numbers.flatMap((number) => goals[number - 1] ?? []);
  return (
    <section className="pp-goals">
      {/* eslint-disable-next-line @next/next/no-img-element -- a small picture from the design system */}
      <img src={objects.lighthouse.src ?? undefined} alt="" aria-hidden="true" />
      <div>
        <h3>{heading}</h3>
        {shown.length === 1 ? <p><MarkdownInline text={shown[0]} /></p>
          : <ul>{shown.map((goal, index) => <li key={index}><MarkdownInline text={goal} /></li>)}</ul>}
      </div>
    </section>
  );
}

const PlanPhase = defineComponent({
  name: "PlanPhase",
  description: "One phase of the work: the plan items done in it, in order, each shown with its title, agents, timing, output and fallback.",
  props: z.object({
    name: z.string().min(1).max(32).describe("The phase in one to three words, such as \"Baseline\"."),
    when: z.string().max(32).describe("When it happens, from the plan items, such as \"Weeks 0–2\"; \"\" if they don't say."),
    steps: itemNumbers.describe("Plan item numbers in the order the work happens, such as [1, 2, 3]."),
  }),
  component: ({ props }) => <Phase name={props.name} when={props.when} numbers={props.steps} />,
});

function Phase({ name, when, numbers }: { name: string; when: string; numbers: number[] }) {
  const { items } = useContext(PlanContent);
  return (
    <section className="pp-phase">
      <div className="pp-phase-head"><h3>{name}</h3>{when && <span className="pp-when">{when}</span>}</div>
      <ol className="pp-steps">
        {numbers.flatMap((number) => items[number - 1] ? [<Item key={number} step={items[number - 1]} number={number} phase={{ name, when }} />] : [])}
      </ol>
    </section>
  );
}

const tones = ["info", "warning", "success", "neutral"] as const;

const PlanNotes = defineComponent({
  name: "PlanNotes",
  description: "Plan items that are not work done in a phase: scope and limits, rules, measures and KPIs, hand-offs to other teams. Use info for scope and measures, warning for limits and rules, success for targets, neutral otherwise.",
  props: z.object({
    heading: z.string().min(1).max(48).describe("A short heading, such as \"Scope and limits\" or \"How it's measured\"."),
    items: itemNumbers.describe("Plan item numbers, such as [11]."),
    tone: z.enum(tones).optional(),
  }),
  component: ({ props }) => <Notes heading={props.heading} numbers={props.items} tone={props.tone ?? "neutral"} />,
});

function Notes({ heading, numbers, tone }: { heading: string; numbers: number[]; tone: string }) {
  const { items } = useContext(PlanContent);
  return (
    <section className="pp-notes" data-tone={tone}>
      <h3>{heading}</h3>
      <ul>
        {numbers.flatMap((number) => {
          const step = items[number - 1];
          if (!step) return [];
          const titled = step.title && !(numbers.length === 1 && same(step.title, heading));
          return [<li key={number}>{titled && <b><MarkdownInline text={step.title!} />: </b>}<MarkdownInline text={step.body} /></li>];
        })}
      </ul>
    </section>
  );
}

const sections = [PlanGoals, PlanPhase, PlanNotes];

const PlanRow = defineComponent({
  name: "PlanRow",
  description: "Two sections side by side, for a pair that belongs together, such as the weekly checks beside how they're measured. Only for short sections; long phases stay full width.",
  props: z.object({
    left: z.array(z.union(sections.map((section) => section.ref))).min(1),
    right: z.array(z.union(sections.map((section) => section.ref))).min(1),
  }),
  component: ({ props, renderNode }) => (
    <div className="pp-row">
      <div>{renderNode(props.left)}</div>
      <div>{renderNode(props.right)}</div>
    </div>
  ),
});

const PlanPage = defineComponent({
  name: "PlanPage",
  description: "The whole plan, its sections top to bottom.",
  props: z.object({
    sections: z.array(z.union([...sections, PlanRow].map((section) => section.ref))).min(1),
  }),
  component: ({ props, renderNode }) => <div className="pp-page">{renderNode(props.sections)}</div>,
});

export const planLibrary = createLibrary({
  root: "PlanPage",
  componentGroups: [{ name: "Plan", components: ["PlanPage", "PlanGoals", "PlanPhase", "PlanNotes", "PlanRow"] }],
  components: [PlanGoals, PlanPhase, PlanNotes, PlanRow, PlanPage],
});
