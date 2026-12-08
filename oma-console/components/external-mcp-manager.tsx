"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
      if (current.status === "approved") setNotice("Endpoint authorized. Choose it by name in Campaign Tools.");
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
      setNotice(authMode === "oauth" ? "External MCP added. Authorize it to finish connecting."
        : "External MCP added. Test it here, or choose it by name in Campaign Tools.");
      setAuthMode("headers");
    }
  }

  return <section className="mx-auto w-full max-w-4xl space-y-6 p-4 md:p-8" aria-labelledby="external-mcps-title">
    <header className="space-y-2">
      <h1 id="external-mcps-title" className="text-2xl font-semibold">External MCPs</h1>
      <p>Add a named Streamable HTTP service. To give a campaign access, choose the External MCP by name in Campaign → Tools, then use Sync tools.</p>
    </header>
    {error && <p className="form-error" role="alert">{error}</p>}
    {(working || notice) && <p role="status">{working || notice}</p>}
    {!data && (error ? <Button type="button" variant="outline" onClick={() => { setError(""); setAttempt((value) => value + 1); }}>Retry</Button>
      : <p role="status">Loading External MCPs…</p>)}
    {data && !data.available && <p role="status">Registration is unavailable on this deployment. It requires a protected native OMA installation. Operator-approved endpoints, if configured, can still be used in Campaign Tools.</p>}
    {data?.available && <>
      <section className="space-y-3" aria-label="Registered External MCPs">
        <h2 className="text-lg font-semibold">Registered External MCPs</h2>
        {data.endpoints.length === 0 && <p>No External MCPs added yet.</p>}
        <ul className="space-y-3">
          {data.endpoints.map((entry) => <li key={entry.id} className="space-y-2 rounded-lg border p-4">
            <strong>{entry.name}</strong>
            <p className="break-all">{entry.url}</p>
            <p>{status(entry)} · {authentication(entry)}</p>
            {confirm === entry.id ? <div className="space-y-2">
              <p>Revoke this endpoint? Connected campaigns will lose access. Registering a replacement will not reconnect them.</p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="destructive" disabled={busy} onClick={async () => {
                  if (await act({ action: "revoke", id: entry.id }, "Revoking endpoint…")) {
                    setConfirm(undefined);
                    setNotice("Endpoint revoked.");
                  }
                }}>Confirm revoke</Button>
                <Button type="button" variant="outline" disabled={busy} onClick={() => setConfirm(undefined)}>Cancel</Button>
              </div>
            </div> : <div className="flex flex-wrap gap-2">
              {entry.auth === "oauth" && <Button type="button" variant={entry.authorized ? "outline" : "default"} disabled={busy}
                onClick={() => void authorize(entry)}>{entry.authorized ? "Authorize again" : "Authorize"}</Button>}
              <Button type="button" variant="outline" disabled={busy} onClick={() => void act({ action: "test", id: entry.id }, "Testing discovery…")}>Test discovery</Button>
              <Button type="button" variant="outline" disabled={busy} onClick={() => setConfirm(entry.id)}>Revoke</Button>
            </div>}
          </li>)}
        </ul>
      </section>
      <form onSubmit={register} className="space-y-4 rounded-lg border p-4" autoComplete="off">
        <h2 className="text-lg font-semibold">Add External MCP</h2>
        <p>Use a public HTTPS hostname on port 443, with no query string or credentials in the URL. To change the URL, add a replacement and select it in each campaign.</p>
        <fieldset className="space-y-3" disabled={busy}>
          <label className="block">Name<Input name="name" required maxLength={120} placeholder="e.g. Marketing analytics" aria-describedby="external-mcp-name-help" /></label>
          <p id="external-mcp-name-help">This name appears in the Campaign Tools dropdown.</p>
          <label className="block">MCP URL<Input name="url" type="url" required maxLength={2048} placeholder="https://example.com/mcp" /></label>
          <fieldset className="space-y-2">
            <legend>Authentication</legend>
            <label className="flex items-center gap-2"><input type="radio" name="auth" value="headers" checked={authMode === "headers"}
              onChange={() => setAuthMode("headers")} />Headers (API key or token), or none</label>
            <label className="flex items-center gap-2"><input type="radio" name="auth" value="oauth" checked={authMode === "oauth"}
              onChange={() => setAuthMode("oauth")} />OAuth sign-in with the service</label>
          </fieldset>
          {authMode === "oauth" && <p>After adding it, choose Authorize to sign in with the service. Its tokens stay in the protected Workspace.</p>}
          {authMode === "headers" && Array.from({ length: headerCount }, (_, index) => <div className="grid gap-2 sm:grid-cols-2" key={index}>
            <label>Header {index + 1} name<Input name={`header-name-${index}`} required maxLength={64} placeholder="Authorization" /></label>
            <label>Header {index + 1} value<Input name={`header-value-${index}`} type="password" autoComplete="new-password" required maxLength={1024} /></label>
          </div>)}
          <div className="flex flex-wrap gap-2">
            {authMode === "headers" && headerCount < 8 && <Button type="button" variant="outline" onClick={() => setHeaderCount(headerCount + 1)}>Add auth header</Button>}
            {authMode === "headers" && headerCount > 0 && <Button type="button" variant="outline" onClick={() => setHeaderCount(headerCount - 1)}>Remove last header</Button>}
            <Button type="submit">Add External MCP</Button>
          </div>
        </fieldset>
        <p>Test discovery initializes the endpoint and lists tools; it never calls a tool. Connected agents can call exposed tools with the upstream account’s permissions. Direct MCP writes are not gated by OMA publication approval.</p>
      </form>
    </>}
  </section>;
}
