"use client";

import { useEffect, useState } from "react";
import type { AgentActivityUpdate, ChatToolCall } from "@/lib/agent-activity";
import type { ChatTranscript } from "@/lib/agent-chat";

type Snapshot = ChatTranscript & { handle: string | null; delegations: { id: string; status: string; task_count: number }[] };

export function useChatSessionActivity(thread: string | undefined, campaign: string | undefined, ready: boolean) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    if (!thread || !ready) return;
    const query = new URLSearchParams({ thread, ...(campaign ? { campaign } : {}) });
    let disposed = false;
    let controller: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      if (disposed || document.hidden || controller) return;
      clearTimeout(timer);
      controller = new AbortController();
      let delay = 4000;
      try {
        const result = await fetch("/api/chat/activity?" + query, { signal: controller.signal, cache: "no-store" });
        if (result.status === 401) { disposed = true; setUnavailable(true); return; }
        if (!result.ok) throw new Error("Session activity unavailable");
        const value = await result.json() as Snapshot;
        if (disposed) return;
        setUnavailable(false);
        setSnapshot((previous) => JSON.stringify(previous) === JSON.stringify(value) ? previous : value);
        if (value.handle || value.delegations.length) delay = 1500;
      } catch {
        if (!disposed) setUnavailable(true);
      } finally {
        controller = undefined;
        if (!disposed) timer = setTimeout(() => void check(), delay);
      }
    }
    const refresh = () => void check();
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    refresh();
    return () => {
      disposed = true;
      clearTimeout(timer);
      controller?.abort();
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [thread, campaign, ready]);
  return { snapshot, unavailable };
}

type Child = Extract<AgentActivityUpdate, { phase: "delegation" }>["child"];
type Reply = Extract<AgentActivityUpdate, { phase: "update" | "writing" }> & { key: number };
type Updates = { handle: string; updates: Reply[]; children: Child[]; tools: ChatToolCall[]; reasoning: boolean; nextKey: number };

export function useChatRunEvents(handle: string | null | undefined) {
  const [feed, setFeed] = useState<Updates>();
  useEffect(() => {
    if (!handle) return;
    const run = handle;
    let lastSequence = -1;
    const stream = new EventSource("/api/chat/activity?" + new URLSearchParams({ run }));
    stream.onmessage = ({ data }) => {
      const event = JSON.parse(data) as AgentActivityUpdate;
      // On reconnect the server rebuilds cumulative text from retained Hermes events.
      // Discard seen sequence numbers here, not upstream of the text reducer.
      if (event.seq !== undefined) {
        if (event.seq <= lastSequence) return;
        lastSequence = event.seq;
      }
      setFeed((previous) => {
        const current = previous?.handle === run ? previous : { handle: run, updates: [], children: [], tools: [], reasoning: false, nextKey: 0 };
        if (event.phase === "delegation") {
          const same = current.children.find(({ id }) => id === event.child.id);
          const child = { ...same, ...event.child };
          return { ...current, children: [...current.children.filter(({ id }) => id !== child.id), child].slice(-40) };
        }
        if (event.phase === "reasoning") return current.reasoning ? current : { ...current, reasoning: true };
        if (event.phase === "tool") {
          const { tool } = event;
          const others = current.tools.filter(({ id, name }) => tool.id ? id !== tool.id : id || name !== tool.name);
          return { ...current, tools: [...others, tool].slice(-12) };
        }
        const last = current.updates.at(-1);
        if (last?.phase === event.phase && last.message === event.message) return current;
        // A finished draft keeps its key, so guidance anchored to the draft stays below it.
        const draft = last?.phase === "writing" ? last : undefined;
        const earlier = draft ? current.updates.slice(0, -1) : current.updates;
        const key = draft?.key ?? current.nextKey;
        return { ...current, nextKey: draft ? current.nextKey : key + 1, updates: [...earlier.slice(-19), { ...event, key }] };
      });
    };
    return () => stream.close();
  }, [handle]);
  return feed;
}
