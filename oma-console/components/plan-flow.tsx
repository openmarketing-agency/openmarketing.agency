/**
 * Draws a campaign's plan flow: phases of short step cards on one rail, ending at the goal. When it first scrolls
 * into view a bead runs the rail once, waking each card and dropping each hand-off; then it rests, fully drawn.
 * Opening a card shows the plan text it summarises.
 */

"use client";

import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { Pause, Play, Repeat, RotateCcw, Star, UserRound, X } from "lucide-react";

import { CrewAvatar, objects, roleLabel } from "@/components/design-system";
import { glyphIcons } from "@/components/plan-flow-glyphs";
import { ToolLogo } from "@/components/tool-logo";
import { MarkdownInline } from "@/components/workspace-document";
import {
  glyphStage, layoutPlanFlow, PERSON, planFlowTimeline, WIDE_WIDTH,
  type FlowStepNode, type PlanFlow, type PlanFlowStep,
} from "@/lib/plan-flow";

/** How the campaign names an agent role used in the flow, such as "technical-auditor". */
export type PlanFlowAgent = { label: string; face: string };
/** A campaign tool by id: its name and Composio toolkit, for its logo. */
export type PlanFlowTool = { name: string; slug: string | null };

type State = "still" | "armed" | "playing" | "paused";
type Run = "waiting" | "playing" | "paused" | "done";

const calmQuery = "(prefers-reduced-motion: reduce)";
function subscribeCalm(change: () => void) {
  const query = window.matchMedia(calmQuery);
  query.addEventListener("change", change);
  return () => query.removeEventListener("change", change);
}

// Below this the wide layout would shrink past easy reading, so the cards stack in one column.
const SCALE_FLOOR = 860;

const words = (id: string) => id.replace(/[-_]+/g, " ").replace(/^\w/, (letter) => letter.toUpperCase());

function Agent({ step, agents }: { step: PlanFlowStep; agents: Record<string, PlanFlowAgent> }) {
  if (step.agent === PERSON) {
    return <span className="pf-agent" data-person=""><span className="pf-you" aria-hidden="true"><UserRound size={14} strokeWidth={2.6} /></span><b>You</b></span>;
  }
  const agent = agents[step.agent] ?? { label: roleLabel(words(step.agent)), face: step.agent };
  return <span className="pf-agent"><CrewAvatar role={agent.face} size={24} title="" /><b>{agent.label}</b></span>;
}

function Tile({ step, tools }: { step: PlanFlowStep; tools: Record<string, PlanFlowTool> }) {
  if (step.tool) {
    const tool = tools[step.tool] ?? { name: words(step.tool), slug: null };
    return (
      <span className="pf-tile" data-tool="">
        <ToolLogo row={{ id: step.tool, name: tool.name, composio: tool.slug }} letterClass="pf-letter" />
      </span>
    );
  }
  const Icon = glyphIcons[step.glyph!];
  return <span className="pf-tile" data-stage={glyphStage(step.glyph!)}><Icon size={26} strokeWidth={2.4} aria-hidden="true" /></span>;
}

function Card({ node, open, onOpen, detail, agents, tools }: {
  node: FlowStepNode; open: boolean; onOpen: () => void; detail: string;
  agents: Record<string, PlanFlowAgent>; tools: Record<string, PlanFlowTool>;
}) {
  const { step } = node;
  return (
    <button type="button" className="pf-card" data-person={step.agent === PERSON ? "" : undefined}
      aria-expanded={open} aria-controls={open ? detail : undefined} onClick={onOpen}>
      <span className="pf-top">
        <span className="pf-logo"><span className="pf-ring" aria-hidden="true" /><Tile step={step} tools={tools} /></span>
        {step.milestone ? <span className="pf-badge" data-kind="milestone"><Star size={12} strokeWidth={2.6} aria-hidden="true" />{step.milestone}</span>
          : step.repeat ? <span className="pf-badge" data-kind="repeat"><Repeat size={12} strokeWidth={2.6} aria-hidden="true" />{step.repeat}</span>
            : <span className="pf-badge" data-kind="number" aria-hidden="true">{node.index + 1}</span>}
      </span>
      <span className="pf-tt"><b>{step.title}</b><span>{step.text}</span></span>
      {step.chips?.length ? <span className="pf-chips">{step.chips.map((chip) => <span key={chip}>{chip}</span>)}</span> : null}
      <span className="pf-ft">
        <Agent step={step} agents={agents} />
        {step.milestone && step.repeat && <span className="pf-repeat">{step.repeat}</span>}
      </span>
    </button>
  );
}

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(WIDE_WIDTH);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

export function PlanFlowView({ flow, agents, tools, plans }: {
  flow: PlanFlow;
  /** The campaign's agents by the role names the flow uses. */
  agents: Record<string, PlanFlowAgent>;
  tools: Record<string, PlanFlowTool>;
  /** The plan's own text, which an opened card quotes by item number. */
  plans: string[];
}) {
  const { ref, width } = useWidth();
  const layout = useMemo(() => layoutPlanFlow(flow, width >= SCALE_FLOOR ? WIDE_WIDTH : width), [flow, width]);
  const timeline = useMemo(() => planFlowTimeline(layout), [layout]);
  const scale = Math.min(1, width / layout.width);
  // People who ask for less motion, and the server render, get the finished picture.
  const calm = useSyncExternalStore(subscribeCalm, () => window.matchMedia(calmQuery).matches, () => true);
  const [phase, setPhase] = useState<Run>("waiting");
  const state: State = calm || phase === "done" ? "still" : phase === "waiting" ? "armed" : phase;
  const [run, setRun] = useState(0);
  const [open, setOpen] = useState<number | null>(null);
  const bead = useRef<HTMLSpanElement>(null);
  const trail = useRef<SVGPathElement>(null);
  const motion = useRef<Animation[]>([]);
  const detail = useId();

  function play() {
    setRun((count) => count + 1);
    setPhase("playing");
  }

  // Wait, dimmed, until the flow is on screen, then run once.
  useEffect(() => {
    const element = ref.current;
    if (calm || !element) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      setRun((count) => count || 1);
      setPhase((current) => (current === "waiting" ? "playing" : current));
    }, { threshold: 0.3 });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, calm]);

  // A run starts only from `run`; a resize during it re-lays the cards but doesn't restart the bead.
  const latest = useRef({ timeline, length: layout.length });
  useEffect(() => { latest.current = { timeline, length: layout.length }; });

  // The bead and the drawn trail follow the rail; the cards, pills and lanes wake on CSS delays from the same timeline.
  useEffect(() => {
    if (!run || !bead.current || !trail.current) return;
    const { timeline: times, length } = latest.current;
    const options = { duration: times.total, fill: "none" as const };
    const animations = [
      bead.current.animate(times.bead.map(({ offset, distance }) => ({ offset, offsetDistance: `${distance}px` })), options),
      trail.current.animate(times.bead.map(({ offset, distance }) => ({ offset, strokeDashoffset: `${length - distance}` })), options),
    ];
    motion.current = animations;
    let current = true;
    animations[0].finished.then(() => { if (current) setPhase("done"); }, () => undefined);
    return () => {
      current = false;
      animations.forEach((animation) => animation.cancel());
    };
  }, [run]);

  function toggle() {
    if (state === "playing") {
      motion.current.forEach((animation) => animation.pause());
      setPhase("paused");
    } else if (state === "paused") {
      motion.current.forEach((animation) => animation.play());
      setPhase("playing");
    } else {
      play();
    }
  }

  const openNode = open === null ? null : layout.nodes[open];
  const openStep = openNode?.kind === "step" ? openNode : null;
  const at = (time: number, extra?: CSSProperties) => ({ "--pf-at": `${time}ms`, ...extra }) as CSSProperties;

  return (
    <section className="pf" data-state={state} data-columns={layout.columns} aria-label="How the plan runs">
      <div className="pf-bar">
        {flow.scope ? <p className="pf-scope">{flow.scope}</p> : <span />}
        {!calm && (state !== "still" || run > 0) ? (
          <button type="button" className="pf-play" onClick={toggle}>
            {state === "playing" ? <><Pause size={14} aria-hidden="true" />Pause</>
              : state === "paused" || state === "armed" ? <><Play size={14} aria-hidden="true" />Play</>
                : <><RotateCcw size={14} aria-hidden="true" />Replay</>}
          </button>
        ) : null}
      </div>
      <div className="pf-wrap" ref={ref} style={{ height: layout.height * scale }}>
        <div key={run} className="pf-host"
          style={{ width: layout.width, height: layout.height, left: Math.max(0, (width - layout.width * scale) / 2),
            transform: scale < 1 ? `scale(${scale})` : undefined,
            "--pf-len": `${layout.length}`, "--pf-dur": `${timeline.nodes[0].leave - timeline.nodes[0].arrive + 500}ms` } as CSSProperties}>
          <svg className="pf-rails" width={layout.width} height={layout.height} aria-hidden="true">
            <path className="pf-rail" d={layout.path} />
            <path ref={trail} className="pf-trail" d={layout.path} strokeDasharray={`${layout.length} ${layout.length}`} />
          </svg>
          <span ref={bead} className="pf-bead" style={{ offsetPath: `path("${layout.path}")` }} aria-hidden="true" />
          {layout.lanes.map((lane, i) => (
            <div key={lane.index} className="pf-lane" style={at(timeline.lanes[i], { left: lane.x, top: lane.y, width: lane.w })}>
              <b>{lane.phase.name}</b>{lane.phase.when && <span>{lane.phase.when}</span>}
            </div>
          ))}
          <ol className="pf-steps">
            {layout.nodes.map((node, i) => node.kind === "step" ? (
              <li key={i} style={at(timeline.nodes[i].arrive, { left: node.x, top: node.y, width: node.w, height: node.h })}>
                <Card node={node} open={open === i} onOpen={() => setOpen(open === i ? null : i)} detail={detail} agents={agents} tools={tools} />
              </li>
            ) : (
              <li key={i} className="pf-goal" style={at(timeline.nodes[i].arrive, { left: node.x, top: node.y, width: node.w, height: node.h })}>
                {/* eslint-disable-next-line @next/next/no-img-element -- a small picture from the design system */}
                <img src={objects.lighthouse.src ?? undefined} alt="" aria-hidden="true" />
                <span className="pf-goal-text">
                  <small>Goal</small>
                  <b>{node.goal.text}</b>
                  {node.goal.measures?.length ? <span className="pf-measures">{node.goal.measures.map((measure) => <span key={measure}>{measure}</span>)}</span> : null}
                </span>
              </li>
            ))}
          </ol>
          {layout.pills.map((pill, i) => (
            <span key={i} className="pf-pill" style={at(timeline.pills[i], { left: pill.x, top: pill.y })} aria-hidden="true">{pill.text}</span>
          ))}
        </div>
      </div>
      {openStep && (
        <div className="pf-detail" id={detail} role="region" aria-label={`Step ${openStep.index + 1}: ${openStep.step.title}`}>
          <div className="pf-detail-head">
            <span>Step {openStep.index + 1} · {flow.phases[openStep.phase].name}</span>
            <b>{openStep.step.title}</b>
            <button type="button" className="pf-close" onClick={() => setOpen(null)} aria-label="Close"><X size={16} aria-hidden="true" /></button>
          </div>
          <p>{openStep.step.text}</p>
          {openStep.step.handoff && <p className="pf-detail-handoff">Hands on: <b>{openStep.step.handoff}</b></p>}
          {(openStep.step.from ?? []).filter((item) => plans[item - 1]).length > 0 && (
            <>
              <small>From the plan</small>
              <ul>{(openStep.step.from ?? []).filter((item) => plans[item - 1]).map((item) => (
                <li key={item}><MarkdownInline text={plans[item - 1]} /></li>
              ))}</ul>
            </>
          )}
        </div>
      )}
      {flow.notes?.length ? <ul className="pf-notes">{flow.notes.map((note) => <li key={note}>{note}</li>)}</ul> : null}
    </section>
  );
}
