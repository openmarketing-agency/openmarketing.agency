/** Presents the personal WhatsApp linked-device flow inside Channels settings. */

"use client";

import { useEffect, useState, type ReactNode } from "react";

import { ChannelSetupGuide } from "@/components/channel-setup-guide";
import { Cushion } from "@/components/design-system";
import type { ChannelSettings, WhatsAppLinkRequest, WhatsAppLinkStatus } from "@/lib/channel-settings";

class LinkError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function requestLink<T>(request: WhatsAppLinkRequest, signal?: AbortSignal): Promise<T> {
  const response = await fetch("/api/workspace/channels/whatsapp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
    cache: "no-store",
    signal,
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new LinkError(typeof payload?.error === "string" ? payload.error : "Could not reach WhatsApp setup.", response.status);
  }
  if (!payload) throw new Error("The agent returned an invalid WhatsApp setup response.");
  return payload;
}

function LinkCode({ rows }: { rows: string[] }) {
  const size = rows.length;
  const path = rows.flatMap((row, y) => Array.from(row, (pixel, x) =>
    pixel === "1" ? `M${x} ${y}h1v1h-1z` : "",
  )).join("");
  return (
    <svg className="channel-link-code" viewBox={`0 0 ${size} ${size}`} role="img"
      aria-label="WhatsApp linked-device QR code" shapeRendering="crispEdges">
      <rect width={size} height={size} fill="white" />
      <path d={path} fill="black" />
    </svg>
  );
}

export function WhatsAppLink({ connection, updating, onLinked, children }: {
  connection: ChannelSettings["connections"]["whatsapp"];
  updating: boolean;
  onLinked: () => void;
  children: ReactNode;
}) {
  const [pairing, setPairing] = useState<WhatsAppLinkStatus>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const waiting = pairing?.state === "starting" || pairing?.state === "waiting";

  useEffect(() => {
    if (!pairing || !waiting || busy) return;
    const pairingId = pairing.pairingId;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;

    async function poll() {
      try {
        const next = await requestLink<WhatsAppLinkStatus>({ action: "status", pairingId }, abort.signal);
        if (!abort.signal.aborted) {
          setError("");
          setPairing(next);
        }
      } catch (failure) {
        if (abort.signal.aborted) return;
        if (failure instanceof LinkError && failure.status === 410) {
          setError(failure.message);
          setPairing(undefined);
        } else {
          setError("Could not check the WhatsApp link. Retrying…");
          timer = setTimeout(poll, 3000);
        }
      }
    }

    timer = setTimeout(poll, 1500);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [pairing, waiting, busy]);

  async function run(action: "start" | "cancel" | "apply", reset = false) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (action === "start") {
        setPairing(await requestLink<WhatsAppLinkStatus>({ action, reset }));
      } else if (pairing) {
        await requestLink<{ ok: true }>({ action, pairingId: pairing.pairingId });
        setPairing(undefined);
        if (action === "apply") {
          setNotice("Connection saved. Give the gateway up to 30 seconds, then refresh the status. Once connected, open Message yourself in WhatsApp and send a message.");
          onLinked();
        }
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not update the WhatsApp link.");
      if (failure instanceof LinkError && failure.status === 410) setPairing(undefined);
    } finally {
      setBusy(false);
    }
  }

  const ready = pairing?.state === "connected";
  return (
    <div className="channel-form">
      <p>Link your personal WhatsApp account, then talk to your agent in <strong>Message yourself</strong>.</p>
      {connection.disabled && <p>Reconnect to resume messages. To remove the device from your WhatsApp account, open <strong>Linked devices</strong> on your phone.</p>}
      {(error || pairing?.error) && <p role="alert">{error || pairing?.error}</p>}
      {pairing?.state === "expired" && <p role="status">The QR code expired. Start a new link.</p>}
      {notice && !connection.disabled && <p role="status">{notice}</p>}
      {waiting && (
        <>
          <p role="status">{pairing.qr
            ? <>On your phone, open <strong>WhatsApp → Linked devices → Link a device</strong> and scan this code.</>
            : "Preparing your WhatsApp QR code…"}</p>
          {pairing.qr && <LinkCode rows={pairing.qr} />}
          <div><button type="button" className="ds-quiet" disabled={busy} onClick={() => void run("cancel")}>Cancel</button></div>
        </>
      )}
      {ready && (
        <>
          <p role="status">WhatsApp is linked. Save the connection to enable it in OMA.</p>
          <div><Cushion type="button" tone="navy" size="xs" disabled={busy} onClick={() => void run("apply")}>
            {busy ? "Saving…" : "Save connection"}
          </Cushion></div>
        </>
      )}
      {!waiting && !ready && !connection.disabled && (!notice || connection.state === "fatal") && connection.state !== "connected" && (
        <div><Cushion type="button" tone="navy" size="xs" disabled={busy || updating} onClick={() => void run("start", connection.state === "fatal")}>
          {busy ? "Starting…" : connection.state === "fatal" ? "Relink WhatsApp" : "Link WhatsApp"}
        </Cushion></div>
      )}
      {!waiting && !ready && !busy && children}
      <ChannelSetupGuide platform="whatsapp" />
    </div>
  );
}
