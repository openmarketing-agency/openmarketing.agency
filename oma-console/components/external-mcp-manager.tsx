"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Plus, Server } from "lucide-react";

import { Cushion } from "@/components/design-system";
import "./external-mcp-manager.css";
import type { ExternalMcpFlow, ExternalMcps } from "@/lib/server/external-mcp-http";

type Endpoint = ExternalMcps["endpoints"][number];
const api = "/api/external-mcps";
// The authorization leaves the page; this remembers which flow to finish when the provider sends the owner back.
const pendingFlowKey = "oma-external-mcp-oauth";
const returnCopy: Record<string, string> = {
  denied: "Authorization was declined at the provider.",
  expired: "This authorization expired. Start again.",
  invalid: "The provider returned an invalid authorization response. Start again.",
  "signed-out": "Sign in to Console, then authorize the endpoint again.",
};

async function registry(signal?: AbortSignal, body?: object): Promise<ExternalMcps> {
  const response = await fetch(api, { cache: "no-store", signal, ...(body && {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }) });
  const result = await response.json();
  if (!response.ok) throw new Error(typeof result.error === "string" ? result.error : "Couldn’t update the External MCP registry.");
  return result;
}

function status(entry: Endpoint) {
  if (entry.status === "ready") return `${entry.tool_count} ${entry.tool_count === 1 ? "tool" : "tools"} discovered on last test`;
  if (entry.status === "failed") return "Last test failed. Check the URL, authentication, and Streamable HTTP support.";
  return "Not tested yet";
}

function authentication(entry: Endpoint) {
  if (entry.auth === "oauth") return entry.authorized ? "Authorized with OAuth" : "OAuth authorization needed";
  return entry.has_headers ? "Authentication headers saved" : "No authentication headers";
}

export function ExternalMcpManager() {
  const [data, setData] = useState<ExternalMcps>();
  const [error, setError] = useState("");
  const [working, setWorking] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [headerCount, setHeaderCount] = useState(0);
  const [confirm, setConfirm] = useState<string>();
  const [notice, setNotice] = useState("");
  const [authMode, setAuthMode] = useState<"headers" | "oauth">("headers");
  const busy = Boolean(working);

  useEffect(() => {
    const controller = new AbortController();
    void registry(controller.signal).then(setData, (cause) => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Couldn’t load External MCPs.");
    });
    return () => controller.abort();
  }, [attempt]);

  /** Poll until the Workspace has exchanged the code and listed the endpoint's tools. */
  const finish = useCallback(async (id: string, flow: ExternalMcpFlow) => {
    setWorking("Finishing authorization…");
    setError("");
    try {
      let current = flow;
      for (let tries = 0; current.status === "starting" && tries < 60; tries++) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        const result = await registry(undefined, { action: "oauth-status", id, flow_id: current.flow_id });
        setData(result);
        current = result.flow ?? current;
      }
      if (current.status === "approved") setNotice("Endpoint authorized and given to the default agent. Choose it by name in Campaign Tools for a campaign.");
      else setError(current.status === "error" ? "Authorization failed. The endpoint must support MCP OAuth with dynamic client registration."
        : "Authorization is taking longer than expected. Refresh to check its status.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn’t confirm the authorization.");
    } finally {
      setWorking("");
    }
  }, []);

  useEffect(() => {
    // Deferred so React's development double-run of effects reads the return state once.
    const timer = setTimeout(() => {
      const result = new URLSearchParams(window.location.search).get("oauth");
      if (!result) return;
      const pending = sessionStorage.getItem(pendingFlowKey);
      sessionStorage.removeItem(pendingFlowKey);
      window.history.replaceState(null, "", window.location.pathname);
      let saved: { id?: string; flow_id?: string } = {};
      try { saved = JSON.parse(pending ?? "{}"); } catch { /* treated as no pending flow */ }
      if (result === "returned" && saved.id && saved.flow_id) {
        void finish(saved.id, { flow_id: saved.flow_id, status: "starting", authorization_url: null });
      } else if (returnCopy[result]) {
        setError(returnCopy[result]);
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [finish]);

  async function authorize(entry: Endpoint) {
    setWorking("Starting authorization…");
    setError("");
    setNotice("");
    try {
      const result = await registry(undefined, { action: "authorize", id: entry.id });
      setData(result);
      const flow = result.flow;
      if (flow?.status === "authorization_required" && flow.authorization_url) {
        sessionStorage.setItem(pendingFlowKey, JSON.stringify({ id: entry.id, flow_id: flow.flow_id }));
        window.location.assign(flow.authorization_url);
        return;
      }
      setWorking("");
      if (flow) await finish(entry.id, flow);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn’t start the authorization.");
      setWorking("");
    }
  }

  async function act(body: object, pending: string) {
    setWorking(pending);
    setError("");
    setNotice("");
    try {
      setData(await registry(undefined, body));
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn’t update External MCPs.");
      return false;
    } finally {
      setWorking("");
    }
  }

  async function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const name = String(fields.get("name") ?? "").trim();
    if (!name) {
      setError("Enter a name for this External MCP.");
      return;
    }
    const values = authMode === "oauth" ? [] : Array.from({ length: headerCount }, (_, index) => [
      String(fields.get(`header-name-${index}`)).trim().toLowerCase(), String(fields.get(`header-value-${index}`)),
    ]);
    if (new Set(values.map(([name]) => name)).size !== values.length) {
      setError("Use each header name only once.");
      return;
    }
    if (await act({ action: "register", name, url: String(fields.get("url")).trim(),
      ...(authMode === "oauth" ? { auth: "oauth" } : { headers: Object.fromEntries(values) }) }, "Adding External MCP…")) {
      form.reset();
      setHeaderCount(0);
      setNotice(authMode === "oauth" ? "External MCP added. Authorize it to give it to the default agent."
        : "External MCP added and given to the default agent. Choose it by name in Campaign Tools to use it in a campaign.");
      setAuthMode("headers");
    }
  }

  return <section className="ds-page external-mcps" data-width="narrow" aria-labelledby="external-mcps-title">
    <header className="ds-page-head">
      <div>
        <h1 id="external-mcps-title">External MCPs</h1>
        <p>Add a named Streamable HTTP service. To give a campaign access, choose the External MCP by name in Campaign → Tools, then use Sync tools. The default agent gets every External MCP you add (OAuth ones once authorized) and loses it when you revoke it.</p>
      </div>
    </header>
    {error && <p className="ds-problem" role="alert">{error}</p>}
    {(working || notice) && <p className="ds-saved" role="status">{working || notice}</p>}
    {!data && (error ? <div><Cushion type="button" size="control" onClick={() => { setError(""); setAttempt((value) => value + 1); }}>Retry</Cushion></div>
      : <p className="ds-note" role="status">Loading External MCPs…</p>)}
    {data && !data.available && <div className="ds-panel ds-section"><p className="ds-lead external-mcps-off" role="status">Registration is unavailable on this deployment. It requires a protected native OMA installation. Operator-approved endpoints, if configured, can still be used in Campaign Tools.</p></div>}
    {data?.available && <>
      <section className="ds-panel ds-section" aria-labelledby="external-mcps-registered">
        <div className="ds-section-title"><h3 id="external-mcps-registered">Registered External MCPs <small>{data.endpoints.length}</small></h3></div>
        {data.endpoints.length === 0 && <p className="ds-lead">No External MCPs added yet.</p>}
        {data.endpoints.length > 0 && <ul className="external-mcps-list">
          {data.endpoints.map((entry) => <li key={entry.id} className="ds-item">
            <span className="ds-ball" data-size="sm" aria-hidden="true"><Server size={18} strokeWidth={2.2} /></span>
            <div>
              <strong>{entry.name}</strong>
              <span className="external-mcps-url">{entry.url}</span>
              <span data-tone={entry.status === "ready" ? "good" : entry.status === "failed" ? "warn" : undefined}>
                {status(entry)} · {authentication(entry)}</span>
              {confirm === entry.id && <p className="ds-problem">Revoke this endpoint? Connected campaigns will lose access. Registering a replacement will not reconnect them.</p>}
            </div>
            {confirm === entry.id ? <div className="ds-row external-mcps-actions">
              <Cushion type="button" size="xs" tone="peach" disabled={busy} onClick={async () => {
                if (await act({ action: "revoke", id: entry.id }, "Revoking endpoint…")) {
                  setConfirm(undefined);
                  setNotice("Endpoint revoked.");
                }
              }}>Confirm revoke</Cushion>
              <button type="button" className="ds-quiet" disabled={busy} onClick={() => setConfirm(undefined)}>Cancel</button>
            </div> : <div className="ds-row external-mcps-actions">
              {entry.auth === "oauth" && <Cushion type="button" size="xs" tone={entry.authorized ? "white" : "navy"} disabled={busy}
                onClick={() => void authorize(entry)}>{entry.authorized ? "Authorize again" : "Authorize"}</Cushion>}
              <Cushion type="button" size="xs" disabled={busy} onClick={() => void act({ action: "test", id: entry.id }, "Testing discovery…")}>Test discovery</Cushion>
              <button type="button" className="ds-quiet" data-tone="danger" disabled={busy} onClick={() => setConfirm(entry.id)}>Revoke</button>
            </div>}
          </li>)}
        </ul>}
      </section>
      <form onSubmit={register} className="ds-panel" autoComplete="off">
        <fieldset className="ds-section" disabled={busy}>
          <div className="ds-section-title"><h3>Add External MCP</h3></div>
          <p className="ds-lead">Use a public HTTPS hostname on port 443, with no query string or credentials in the URL. To change the URL, add a replacement and select it in each campaign.</p>
          <div className="ds-two">
            <div className="ds-field">
              <label htmlFor="external-mcp-name">Name</label>
              <input id="external-mcp-name" className="ds-input" name="name" required maxLength={120} placeholder="e.g. Marketing analytics" aria-describedby="external-mcp-name-help" />
              <small id="external-mcp-name-help">This name appears in the Campaign Tools dropdown.</small>
            </div>
            <div className="ds-field">
              <label htmlFor="external-mcp-url">MCP URL</label>
              <input id="external-mcp-url" className="ds-input" name="url" type="url" required maxLength={2048} placeholder="https://example.com/mcp" />
            </div>
          </div>
          <fieldset className="external-mcps-auth">
            <legend>Authentication</legend>
            <label><input type="radio" name="auth" value="headers" checked={authMode === "headers"}
              onChange={() => setAuthMode("headers")} />Headers (API key or token), or none</label>
            <label><input type="radio" name="auth" value="oauth" checked={authMode === "oauth"}
              onChange={() => setAuthMode("oauth")} />OAuth sign-in with the service</label>
          </fieldset>
          {authMode === "oauth" && <p className="ds-note">After adding it, choose Authorize to sign in with the service. Its tokens stay in the protected Workspace.</p>}
          {authMode === "headers" && Array.from({ length: headerCount }, (_, index) => <div className="ds-two" key={index}>
            <div className="ds-field">
              <label htmlFor={`external-mcp-header-name-${index}`}>Header {index + 1} name</label>
              <input id={`external-mcp-header-name-${index}`} className="ds-input" name={`header-name-${index}`} required maxLength={64} placeholder="Authorization" />
            </div>
            <div className="ds-field">
              <label htmlFor={`external-mcp-header-value-${index}`}>Header {index + 1} value</label>
              <input id={`external-mcp-header-value-${index}`} className="ds-input" name={`header-value-${index}`} type="password" autoComplete="new-password" required maxLength={1024} />
            </div>
          </div>)}
          <div className="ds-row">
            {authMode === "headers" && headerCount < 8 && <Cushion type="button" size="control" onClick={() => setHeaderCount(headerCount + 1)}>
              <Plus size={16} strokeWidth={2.6} aria-hidden="true" />Add auth header</Cushion>}
            {authMode === "headers" && headerCount > 0 && <button type="button" className="ds-quiet" onClick={() => setHeaderCount(headerCount - 1)}>Remove last header</button>}
            <Cushion type="submit" tone="navy" size="control" className="external-mcps-submit">Add External MCP</Cushion>
          </div>
          <p className="ds-note">Test discovery initializes the endpoint and lists tools; it never calls a tool. Connected agents can call exposed tools with the upstream account’s permissions. Direct MCP writes are not gated by OMA publication approval.</p>
        </fieldset>
      </form>
    </>}
  </section>;
}
