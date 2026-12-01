"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { ExternalMcps } from "@/lib/server/external-mcp-http";

type Endpoint = ExternalMcps["endpoints"][number];
const api = "/api/external-mcps";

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

export function ExternalMcpManager() {
  const [data, setData] = useState<ExternalMcps>();
  const [error, setError] = useState("");
  const [working, setWorking] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [headerCount, setHeaderCount] = useState(0);
  const [confirm, setConfirm] = useState<string>();
  const [notice, setNotice] = useState("");
  const busy = Boolean(working);

  useEffect(() => {
    const controller = new AbortController();
    void registry(controller.signal).then(setData, (cause) => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Couldn’t load External MCPs.");
    });
    return () => controller.abort();
  }, [attempt]);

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
    const values = Array.from({ length: headerCount }, (_, index) => [
      String(fields.get(`header-name-${index}`)).trim().toLowerCase(), String(fields.get(`header-value-${index}`)),
    ]);
    if (new Set(values.map(([name]) => name)).size !== values.length) {
      setError("Use each header name only once.");
      return;
    }
    if (await act({ action: "register", name, url: String(fields.get("url")).trim(),
      headers: Object.fromEntries(values) }, "Adding External MCP…")) {
      form.reset();
      setHeaderCount(0);
      setNotice("External MCP added. Test it here, or choose it by name in Campaign Tools.");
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
            <p>{status(entry)} · {entry.has_headers ? "Authentication headers saved" : "No authentication headers"}</p>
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
          {Array.from({ length: headerCount }, (_, index) => <div className="grid gap-2 sm:grid-cols-2" key={index}>
            <label>Header {index + 1} name<Input name={`header-name-${index}`} required maxLength={64} placeholder="Authorization" /></label>
            <label>Header {index + 1} value<Input name={`header-value-${index}`} type="password" autoComplete="new-password" required maxLength={1024} /></label>
          </div>)}
          <div className="flex flex-wrap gap-2">
            {headerCount < 8 && <Button type="button" variant="outline" onClick={() => setHeaderCount(headerCount + 1)}>Add auth header</Button>}
            {headerCount > 0 && <Button type="button" variant="outline" onClick={() => setHeaderCount(headerCount - 1)}>Remove last header</Button>}
            <Button type="submit">Add External MCP</Button>
          </div>
        </fieldset>
        <p>Test discovery initializes the endpoint and lists tools; it never calls a tool. Connected agents can call exposed tools with the upstream account’s permissions. Direct MCP writes are not gated by OMA publication approval.</p>
      </form>
    </>}
  </section>;
}
