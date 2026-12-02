"use client";

import Link from "next/link";
import { Bot, Send } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { maxChatMessageLength, type ChatMessage } from "@/lib/agent-chat";
import type { MaintenanceConnection, MaintenanceHistory, MaintenanceRun } from "@/lib/maintenance-chat";
import { ChatMessageText } from "./chat-message-text";
import "./hermes-chat.css";

const path = "/api/incidents/chat";
const labels = { idle: "Idle", "missing-profile": "Profile unavailable", "missing-model": "Model unavailable", disconnected: "Disconnected" };
const guidance = {
  "missing-profile": "Check that this installation serves the named Maintenance profile.",
  "missing-model": "Configure a model for the Maintenance profile, then check the connection.",
  disconnected: "Couldn’t connect to Maintenance chat. Check that oma-agent is running.",
};

class ChatRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function chatRequest<T>(url: string, body?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, { cache: "no-store", signal, ...(body && {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }) });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new ChatRequestError(typeof error?.detail === "string" ? error.detail : "Couldn’t reach Maintenance chat.", response.status);
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}

export function MaintenanceChat({ incidentId, generalHref }: { incidentId?: string; generalHref: string }) {
  const id = useId();
  const [connection, setConnection] = useState<MaintenanceConnection>();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [handle, setHandle] = useState<string | null>(null);
  const [pending, setPending] = useState("");
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  const requestInFlight = useRef(false);
  const lastTurn = useRef<{ id: string; text: string } | null>(null);
  const log = useRef<HTMLDivElement>(null);

  const readHistory = useCallback((offset = 0, signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (incidentId) params.set("incidentId", incidentId);
    if (offset) params.set("offset", String(offset));
    return chatRequest<MaintenanceHistory>(path + (params.size ? `?${params}` : ""), undefined, signal);
  }, [incidentId]);

  const applySnapshot = useCallback((snapshot: MaintenanceHistory) => {
    setConnection(snapshot.connection);
    if (snapshot.connection !== "disconnected" && snapshot.connection !== "missing-profile") {
      setMessages(snapshot.messages);
      setNextOffset(snapshot.nextOffset);
      setHandle(snapshot.handle);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void readHistory(0, controller.signal).then((snapshot) => {
      if (!controller.signal.aborted) applySnapshot(snapshot);
    }, () => {
      if (!controller.signal.aborted) setConnection("disconnected");
    });
    return () => controller.abort();
  }, [applySnapshot, readHistory]);

  useEffect(() => {
    if (!handle) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    async function poll(active: string) {
      try {
        const run = await chatRequest<MaintenanceRun>(path, { action: "run", incidentId, handle: active }, signal);
        if (signal.aborted) return;
        setConnection("idle");
        if (run.status === "running") {
          timer = setTimeout(() => void poll(active), 1500);
          return;
        }
        const snapshot = await readHistory(0, signal).catch(() => null);
        if (signal.aborted) return;
        if (snapshot && snapshot.connection !== "disconnected") {
          setMessages(snapshot.messages);
          setNextOffset(snapshot.nextOffset);
        } else if (run.status === "completed") {
          setMessages((previous) => [...previous, ...(pending ? [{ id: `${active}-user`, role: "user" as const, text: pending }] : []),
            { id: `${active}-answer`, role: "assistant", text: run.answer }]);
        }
        setError(run.status === "failed" ? run.failureReason ?? "Maintenance couldn’t finish this turn."
          : run.status === "cancelled" ? "Turn stopped." : "");
        setHandle(null);
        setPending("");
        setStopping(false);
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof ChatRequestError && [401, 403, 404].includes(error.status)) {
          setError(error.message);
          setHandle(null);
          setPending("");
          setStopping(false);
          return;
        }
        setConnection("disconnected");
        timer = setTimeout(() => void poll(active), 3000);
      }
    }
    void poll(handle);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [handle, incidentId, pending, readHistory]);

  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [pending, handle]);

  async function send() {
    const text = draft.trim();
    if (!text || handle || requestInFlight.current || checking || connection !== "idle") return;
    requestInFlight.current = true;
    const turn = lastTurn.current?.text === text ? lastTurn.current : { id: crypto.randomUUID(), text };
    lastTurn.current = turn;
    setSending(true);
    setBusy(false);
    setError("");
    try {
      const receipt = await chatRequest<{ handle: string }>(path, { action: "send", incidentId, turnId: turn.id, message: text });
      setHandle(receipt.handle);
      setPending(text);
      setDraft((current) => current.trim() === text ? "" : current);
      lastTurn.current = null;
    } catch (error) {
      if (error instanceof ChatRequestError && error.status === 409) {
        setBusy(true);
        lastTurn.current = null;
      }
      setError(error instanceof ChatRequestError ? error.message : "Connection interrupted. Your draft is still in the composer.");
    } finally {
      requestInFlight.current = false;
      setSending(false);
    }
  }

  async function stop() {
    if (!handle || stopping) return;
    setStopping(true);
    setError("");
    try {
      await chatRequest(path, { action: "stop", incidentId, handle });
      // Keep polling until the Gateway reports exit; a stop request does not release its slot.
    } catch (error) {
      setError(error instanceof ChatRequestError ? error.message : "Couldn’t stop this turn. Try again.");
      setStopping(false);
    }
  }

  async function loadOlder() {
    if (!nextOffset || checking || handle) return;
    setChecking(true);
    try {
      const snapshot = await readHistory(nextOffset);
      if (snapshot.connection === "disconnected" || snapshot.connection === "missing-profile") throw new Error();
      setMessages((previous) => [...snapshot.messages.filter(({ id }) => !previous.some((message) => message.id === id)), ...previous]);
      setNextOffset(snapshot.nextOffset);
    } catch {
      setError("Couldn’t load older messages. Try again.");
    } finally { setChecking(false); }
  }

  return <section id="maintenance-chat" className="runtime-chat incidents-chat" aria-labelledby={id}>
    <header className="chat-page-heading">
      <div className="surface-heading"><span className="playbook-mark"><Bot size={24} aria-hidden="true" /></span>
        <div><h2 id={id}>Chat with Maintenance</h2><p>Read-only diagnostics</p></div>
      </div>
      <Badge role="status" variant={busy ? "warning" : connection === "idle" ? "success" : "secondary"}>
        {busy ? "Maintenance is busy" : connection && connection !== "idle" ? labels[connection]
          : stopping ? "Stopping…" : sending ? "Sending…" : handle ? "Working…" : connection ? labels[connection] : "Connecting…"}
      </Badge>
    </header>
    <div className="runtime-chat-history">
      <p>{incidentId ? `Incident ${incidentId}` : "General Maintenance chat"}</p>
      {incidentId && <Link className="incident-link" href={generalHref}>General chat</Link>}
    </div>
    <div className="runtime-messages" ref={log} role="log" aria-label="Maintenance conversation">
      {nextOffset !== null && <Button type="button" variant="outline" className="runtime-load-older" onClick={() => void loadOlder()} disabled={checking || !!handle}>Load older messages</Button>}
      {!messages.length && !pending && <div className="runtime-conversation-empty">
        <h3>{incidentId ? "What would you like to know about this incident?" : "What would you like to investigate?"}</h3>
      </div>}
      {messages.map(({ id, role, text }) => <div className={`runtime-message${role === "user" ? " from-user" : ""}`} key={id}>
        <strong>{role === "user" ? "You" : "Maintenance"}</strong><ChatMessageText text={text} />
      </div>)}
      {pending && messages.findLast(({ role }) => role === "user")?.text !== pending && <div className="runtime-message from-user">
        <strong>You</strong><ChatMessageText text={pending} />
      </div>}
    </div>
    {error && <p role="alert" className="form-error chat-error">{error}</p>}
    {connection && connection !== "idle" && <div className="runtime-progress">
      <p>{guidance[connection]}</p>
      {!handle && <Button type="button" variant="outline" disabled={checking} onClick={() => {
        setChecking(true);
        void readHistory().then(applySnapshot, () => setConnection("disconnected")).finally(() => setChecking(false));
      }}>Check connection</Button>}
    </div>}
    <form className="runtime-form runtime-composer" onSubmit={(event) => { event.preventDefault(); void send(); }}>
      <label className="sr-only" htmlFor={id + "-message"}>Message Maintenance</label>
      <Textarea id={id + "-message"} value={draft} onChange={(event) => setDraft(event.target.value)}
        placeholder="Message Maintenance…" maxLength={maxChatMessageLength} rows={3} required />
      <div className="runtime-actions">
        {handle && <Button type="button" variant="outline" disabled={stopping} onClick={() => void stop()}>Stop turn</Button>}
        <Button disabled={connection !== "idle" || !draft.trim() || sending || checking || !!handle}>
          <Send size={16} aria-hidden="true" />{busy ? "Retry send" : "Send message"}
        </Button>
      </div>
    </form>
  </section>;
}
