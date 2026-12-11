/**
 * Draws what a campaign does as its main loop: a few cards (icon, title, one line on what it does, who does it and
 * how often) on one rail, with what each hands to the next on the rail between them, then the goal. When it first
 * scrolls into view a bead runs the rail once, lighting each card; then it rests, fully drawn. Opening a card shows
 * the part of the plan it stands for.
 */

"use client";

import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { Pause, Play, Repeat2, RotateCcw, UserRound, X } from "lucide-react";

import { CrewAvatar, objects, roleLabel } from "@/components/design-system";
import { glyphIcons } from "@/components/plan-flow-glyphs";
import { ToolLogo } from "@/components/tool-logo";
import { MarkdownInline } from "@/components/workspace-document";
import {
  glyphStage, layoutPlanFlow, PERSON, planFlowTimeline, stepTools, WIDE_WIDTH,
  type FlowCard, type PlanFlow, type PlanFlowStep,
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
const SCALE_FLOOR = 720;

const words = (id: string) => id.replace(/[-_]+/g, " ").replace(/^\w/, (letter) => letter.toUpperCase());

function agentOf(agent: string, agents: Record<string, PlanFlowAgent>): PlanFlowAgent {
  if (agent === PERSON) return { label: "You", face: PERSON };
  return agents[agent] ?? { label: roleLabel(words(agent)), face: agent };
}

function Face({ agent, agents }: { agent: string; agents: Record<string, PlanFlowAgent> }) {
  if (agent === PERSON) {
    return <span className="pf-you" title="You"><UserRound size={14} strokeWidth={2.6} aria-hidden="true" /></span>;
  }
  const { face, label } = agentOf(agent, agents);
  return <CrewAvatar role={face} size={26} title={label} />;
}

function Tile({ step, tools }: { step: PlanFlowStep; tools: Record<string, PlanFlowTool> }) {
  const ids = stepTools(step);
  if (ids.length) {
    // One tool fills the tile; several share it, as a step going out on four networks does.
    return (
      <span className="pf-tile" data-tool="" data-count={ids.length > 1 ? ids.length : undefined}>
        {ids.map((id) => {
          const tool = tools[id] ?? { name: words(id), slug: null };
          return <ToolLogo key={id} row={{ id, name: tool.name, composio: tool.slug }} letterClass="pf-letter" />;
        })}
      </span>
    );
  }
  const Icon = glyphIcons[step.glyph!];
  return <span className="pf-tile" data-stage={glyphStage(step.glyph!)}><Icon size={26} strokeWidth={2.4} aria-hidden="true" /></span>;
}

function Card({ card, loop, open, onOpen, detail, agents, tools }: {
  card: FlowCard; loop?: string; open: boolean; onOpen: () => void; detail: string;
  agents: Record<string, PlanFlowAgent>; tools: Record<string, PlanFlowTool>;
}) {
  const { step } = card;
  const who = agentOf(step.agent, agents).label;
  return (
    <button type="button" className="pf-card" data-person={step.agent === PERSON ? "" : undefined}
      aria-expanded={open} aria-controls={open ? detail : undefined} onClick={onOpen}
      aria-label={[step.title, step.text, who, step.when].filter(Boolean).join(". ")}>
      <span className="pf-top">
        <span className="pf-logo"><span className="pf-ring" aria-hidden="true" /><Tile step={step} tools={tools} /></span>
        <span className="pf-chips">
          {step.when && <span className="pf-chip">{step.when}</span>}
          {loop && <span className="pf-chip" data-kind="loop"><Repeat2 size={13} strokeWidth={2.4} aria-hidden="true" />{loop}</span>}
        </span>
      </span>
      <b className="pf-title">{step.title}</b>
      <span className="pf-text">{step.text}</span>
      <span className="pf-ft">
        <span className="pf-agent"><Face agent={step.agent} agents={agents} /><b>{who}</b></span>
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

  // The bead and the drawn trail follow the rail; cards, hand-offs and the goal light up on CSS delays from the same timeline.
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

  const openStep = open === null ? null : layout.cards[open]?.step ?? null;
  const openTools = openStep ? stepTools(openStep).map((id) => tools[id]?.name ?? words(id)) : [];
  const quoted = (openStep?.from ?? []).filter((item) => plans[item - 1]);
  const at = (time: number, extra?: CSSProperties) => ({ "--pf-at": `${time}ms`, ...extra }) as CSSProperties;

  return (
    <section className="pf" data-state={state} data-columns={layout.columns} aria-label="What the campaign does">
      {!calm && (state !== "still" || run > 0) ? (
        <button type="button" className="pf-play" onClick={toggle}>
          {state === "playing" ? <><Pause size={14} aria-hidden="true" />Pause</>
            : state === "paused" || state === "armed" ? <><Play size={14} aria-hidden="true" />Play</>
              : <><RotateCcw size={14} aria-hidden="true" />Replay</>}
        </button>
      ) : null}
      <div className="pf-wrap" ref={ref} style={{ height: layout.height * scale }}>
        <div key={run} className="pf-host"
          style={{ width: layout.width, height: layout.height, left: Math.max(0, (width - layout.width * scale) / 2),
            transform: scale < 1 ? `scale(${scale})` : undefined,
            "--pf-len": `${layout.length}`, "--pf-dur": `${timeline.nodes[0].leave - timeline.nodes[0].arrive + 400}ms` } as CSSProperties}>
          <svg className="pf-rails" width={layout.width} height={layout.height} aria-hidden="true">
            {layout.loopPath && <path className="pf-rail" d={layout.loopPath} />}
            <path className="pf-rail" d={layout.path} />
            <path ref={trail} className="pf-trail" d={layout.path} strokeDasharray={`${layout.length} ${layout.length}`} />
          </svg>
          <span ref={bead} className="pf-bead" style={{ offsetPath: `path("${layout.path}")` }} aria-hidden="true" />
          <ol className="pf-steps">
            {layout.cards.map((card, i) => (
              <li key={i} style={at(timeline.nodes[i].arrive, { left: card.x, top: card.y, width: card.w, height: card.h })}>
                <Card card={card} loop={i === layout.cards.length - 1 ? layout.loopOnCard : undefined} open={open === i}
                  onOpen={() => setOpen(open === i ? null : i)} detail={detail} agents={agents} tools={tools} />
              </li>
            ))}
          </ol>
          {layout.pills.map((pill, i) => (
            <span key={i} className="pf-pill" data-loop={pill.loop ? "" : undefined} style={at(timeline.pills[i], { left: pill.x, top: pill.y })}>
              {pill.loop && <Repeat2 size={14} strokeWidth={2.4} aria-hidden="true" />}{pill.text}
            </span>
          ))}
          <div className="pf-goal" style={at(timeline.goal, { left: layout.goal.x, top: layout.goal.y, width: layout.goal.w, height: layout.goal.h })}>
            {/* eslint-disable-next-line @next/next/no-img-element -- a small picture from the design system */}
            <img src={objects.lighthouse.src ?? undefined} alt="" aria-hidden="true" />
            <span className="pf-goal-text"><small>Goal</small><b>{layout.goal.text}</b></span>
          </div>
        </div>
      </div>
      {openStep && (
        <div className="pf-detail" id={detail} role="region" aria-label={openStep.title}>
          <div className="pf-detail-head">
            <b>{openStep.title}</b>
            <span>{[agentOf(openStep.agent, agents).label, openTools.join(", "), openStep.when].filter(Boolean).join(" · ")}</span>
            <button type="button" className="pf-close" onClick={() => setOpen(null)} aria-label="Close"><X size={16} aria-hidden="true" /></button>
          </div>
          <p>{openStep.text}</p>
          {quoted.length > 0 && <ul>{quoted.map((item) => <li key={item}><MarkdownInline text={plans[item - 1]} /></li>)}</ul>}
        </div>
      )}
    </section>
  );
}
