/**
 * Draws a campaign's plan at a glance: one card per phase (its icon, name, timing and the faces of who works in it)
 * on one rail, ending at the goal. When it first scrolls into view a bead runs the rail once, lighting each card;
 * then it rests, fully drawn. Opening a card lists the phase's steps; the plan in full is further down the page.
 */

"use client";

import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { Pause, Play, RotateCcw, UserRound, X } from "lucide-react";

import { CrewAvatar, objects, roleLabel } from "@/components/design-system";
import { glyphIcons } from "@/components/plan-flow-glyphs";
import { ToolLogo } from "@/components/tool-logo";
import {
  glyphStage, layoutPlanFlow, OVERVIEW_WIDTH, PERSON, planFlowTimeline, planOverview,
  type FlowStepNode, type PhaseCard, type PlanFlow, type PlanFlowStep,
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
const SCALE_FLOOR = 640;
// A phase shows this many faces, then a count of the rest.
const FACES = 3;

const words = (id: string) => id.replace(/[-_]+/g, " ").replace(/^\w/, (letter) => letter.toUpperCase());

function agentOf(agent: string, agents: Record<string, PlanFlowAgent>): PlanFlowAgent {
  if (agent === PERSON) return { label: "You", face: PERSON };
  return agents[agent] ?? { label: roleLabel(words(agent)), face: agent };
}

function Face({ agent, agents }: { agent: string; agents: Record<string, PlanFlowAgent> }) {
  if (agent === PERSON) {
    return <span className="pf-you" title="You"><UserRound size={13} strokeWidth={2.6} aria-hidden="true" /></span>;
  }
  const { face, label } = agentOf(agent, agents);
  return <CrewAvatar role={face} size={24} title={label} />;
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
  return <span className="pf-tile" data-stage={glyphStage(step.glyph!)}><Icon size={22} strokeWidth={2.4} aria-hidden="true" /></span>;
}

function Card({ node, card, open, onOpen, detail, agents, tools }: {
  node: FlowStepNode; card: PhaseCard; open: boolean; onOpen: () => void; detail: string;
  agents: Record<string, PlanFlowAgent>; tools: Record<string, PlanFlowTool>;
}) {
  const { step } = node;
  const { phase } = card;
  const who = card.agents.map((agent) => agentOf(agent, agents).label);
  const more = card.agents.length - FACES;
  return (
    <button type="button" className="pf-card" data-person={card.agents.every((agent) => agent === PERSON) ? "" : undefined}
      aria-expanded={open} aria-controls={open ? detail : undefined} onClick={onOpen}
      aria-label={[phase.name, phase.when, who.join(", ")].filter(Boolean).join(", ")}>
      <span className="pf-logo"><span className="pf-ring" aria-hidden="true" /><Tile step={step} tools={tools} /></span>
      <span className="pf-text"><b className="pf-title">{phase.name}</b>{phase.when && <small className="pf-when">{phase.when}</small>}</span>
      <span className="pf-who">
        {card.agents.slice(0, more > 0 ? FACES - 1 : FACES).map((agent) => <Face key={agent} agent={agent} agents={agents} />)}
        {more > 0 && <span className="pf-more">+{more + 1}</span>}
      </span>
    </button>
  );
}

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(OVERVIEW_WIDTH);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

export function PlanFlowView({ flow, agents, tools }: {
  flow: PlanFlow;
  /** The campaign's agents by the role names the flow uses. */
  agents: Record<string, PlanFlowAgent>;
  tools: Record<string, PlanFlowTool>;
}) {
  const { ref, width } = useWidth();
  const overview = useMemo(() => planOverview(flow), [flow]);
  const layout = useMemo(() => layoutPlanFlow(overview.flow, width >= SCALE_FLOOR ? OVERVIEW_WIDTH : width, { lanes: false }), [overview, width]);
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

  // The bead and the drawn trail follow the rail; the cards and lanes light up on CSS delays from the same timeline.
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

  const openCard = open === null ? null : overview.cards[open] ?? null;
  const at = (time: number, extra?: CSSProperties) => ({ "--pf-at": `${time}ms`, ...extra }) as CSSProperties;

  return (
    <section className="pf" data-state={state} data-columns={layout.columns} aria-label="How the plan runs">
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
            <path className="pf-rail" d={layout.path} />
            <path ref={trail} className="pf-trail" d={layout.path} strokeDasharray={`${layout.length} ${layout.length}`} />
          </svg>
          <span ref={bead} className="pf-bead" style={{ offsetPath: `path("${layout.path}")` }} aria-hidden="true" />
          <ol className="pf-steps">
            {layout.nodes.map((node, i) => node.kind === "step" ? (
              <li key={i} style={at(timeline.nodes[i].arrive, { left: node.x, top: node.y, width: node.w, height: node.h })}>
                <Card node={node} card={overview.cards[i]} open={open === i} onOpen={() => setOpen(open === i ? null : i)}
                  detail={detail} agents={agents} tools={tools} />
              </li>
            ) : (
              <li key={i} className="pf-goal" style={at(timeline.nodes[i].arrive, { left: node.x, top: node.y, width: node.w, height: node.h })}>
                {/* eslint-disable-next-line @next/next/no-img-element -- a small picture from the design system */}
                <img src={objects.lighthouse.src ?? undefined} alt="" aria-hidden="true" />
                <span className="pf-goal-text"><small>Goal</small><b>{node.goal}</b></span>
              </li>
            ))}
          </ol>
        </div>
      </div>
      {openCard && (
        <div className="pf-detail" id={detail} role="region" aria-label={openCard.phase.name}>
          <div className="pf-detail-head">
            <b>{openCard.phase.name}</b>
            {openCard.phase.when && <span>{openCard.phase.when}</span>}
            <button type="button" className="pf-close" onClick={() => setOpen(null)} aria-label="Close"><X size={16} aria-hidden="true" /></button>
          </div>
          <ul className="pf-detail-steps">
            {openCard.phase.steps.map((step, index) => (
              <li key={index}><Face agent={step.agent} agents={agents} /><b>{step.title}</b><span>{agentOf(step.agent, agents).label}</span></li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
