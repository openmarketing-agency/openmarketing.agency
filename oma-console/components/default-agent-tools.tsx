/** Connects installed local apps and registered External MCPs to the default agent. Campaigns don't inherit them. */

"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Cushion } from "@/components/design-system";
import type { DefaultAgentTools as Tools } from "@/lib/server/default-agent-tools-http";

const api = "/api/settings/default-tools";

async function request(signal?: AbortSignal, body?: object): Promise<Tools> {
  const response = await fetch(api, { cache: "no-store", signal, ...(body && {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }) });
  const result = await response.json();
  if (!response.ok) throw new Error(typeof result.error === "string" ? result.error : "Couldn’t update the default agent’s tools.");
  return result;
}

const appStatus: Record<string, string> = {
  connected: "Connected", running: "Installed", missing: "Not installed", "needs-setup": "Needs setup",
  replaced: "Reinstalled; reconnect it", stopped: "Stopped", starting: "Starting", unhealthy: "Not healthy",
  unavailable: "Host app manager unavailable", uninitialized: "Host app manager not set up", unsupported: "Not available here",
};

export function DefaultAgentTools({ blocked, onBusy, onSettled }: {
  blocked: boolean; onBusy: (busy: boolean) => void; onSettled: () => void;
}) {
  const [data, setData] = useState<Tools>();
  const [error, setError] = useState("");
  const [working, setWorking] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void request(controller.signal).then(setData, (cause) => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Couldn’t load the default agent’s tools.");
    });
    return () => controller.abort();
  }, [attempt]);

  async function toggle(id: string, connect: boolean) {
    if (!data || working || blocked) return;
    setWorking(id);
    setError("");
    onBusy(true);
    try {
      setData(await request(undefined, { revision: data.revision, id, connect }));
      onSettled();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn’t update the default agent’s tools.");
    } finally {
      setWorking("");
      onBusy(false);
    }
  }

  const button = (id: string, connected: boolean, enabled: boolean) => (
    <Cushion type="button" size="xs" tone={connected ? "white" : "navy"} disabled={!enabled || Boolean(working) || blocked}
      onClick={() => void toggle(id, !connected)}>
      {working === id ? (connected ? "Disconnecting…" : "Connecting…") : connected ? "Disconnect" : "Connect"}
    </Cushion>
  );

  return (
    <fieldset className="ds-panel ds-section" disabled={blocked && !working}>
      <legend className="sr-only">Default agent tools (optional)</legend>
      <h3 aria-hidden="true">Default agent tools <small>optional</small></h3>
      <p className="ds-lead">
        Give the default agent apps installed on this host and your External MCPs. Campaigns don’t inherit these;
        connect tools for a campaign in its Tools tab.
      </p>
      {error && <div className="ds-row">
        <p className="ds-problem" role="alert">{error}</p>
        {!data && <Cushion type="button" size="xs" onClick={() => { setError(""); setAttempt((n) => n + 1); }}>Retry</Cushion>}
      </div>}
      {!data && !error && <p className="ds-note" role="status">Loading tools…</p>}
      {data && !data.available && <p className="ds-note" role="status">
        Connecting tools to the default agent requires a protected native OMA installation.
      </p>}
      {data?.available && <>
        <ul className="ds-list" aria-label="Local apps">
          {data.apps.map((app) => {
            const running = app.deployments.some((row) => row.state === "running");
            return <li key={app.id} className="ds-row">
              <span><strong>{app.name}</strong> · {appStatus[app.status] ?? app.status}</span>
              {app.connected || running ? button(app.id, app.connected, true)
                : app.status === "missing" && <Link className="ds-quiet" href="/apps">Install in Apps</Link>}
            </li>;
          })}
        </ul>
        {data.external.length > 0 ? <ul className="ds-list" aria-label="External MCPs">
          {data.external.map((entry) => <li key={entry.id} className="ds-row">
            <span><strong>{entry.name}</strong> · External MCP{entry.connected ? " · Connected" : ""}</span>
            {button(entry.id, entry.connected, true)}
          </li>)}
        </ul> : <p className="ds-note">No External MCPs yet. <Link href="/external-mcps">Add one</Link> to connect it here.</p>}
        <p className="ds-note">
          The agent can call every tool these apps and MCPs expose, with their accounts’ permissions. Direct writes, such as
          publishing a post or sending a newsletter, are not gated by OMA publication approval.
        </p>
      </>}
    </fieldset>
  );
}
