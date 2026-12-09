/** Searches the agent's integration catalog and adds Composio toolkits or OMA's local apps to a campaign's tools. */

"use client";

import { useEffect, useId, useRef, useState } from "react";
import { updateCampaignToolAction } from "@/app/actions/workspace";
import type { CatalogSearch, CatalogTool } from "@/lib/server/agent-workspace";
import { Cushion } from "@/components/design-system";

export const instantToolsDashboard = "https://dashboard.composio.dev/~/connect/apps?instant=true";
const composioDashboard = "https://dashboard.composio.dev";

/** Composio Instant is off by default for a project; guide the user through turning it on. */
export function InstantSetupGuide({ open = false, summary = "How to turn on Composio Instant" }: { open?: boolean; summary?: string }) {
  return (
    <details className="campaign-instant-guide" open={open || undefined}>
      <summary>{summary}</summary>
      <p>Instant tools run on Composio’s own accounts, so you don’t connect one. Composio turns Instant off by default.</p>
      <ol>
        <li>In your Composio project, open <a href={instantToolsDashboard} target="_blank" rel="noreferrer">Instant apps</a> or
          project Settings, and turn on <strong>Instant Toolkits</strong>.</li>
        <li>Add prepaid balance under Billing in the <a href={composioDashboard} target="_blank" rel="noreferrer">Composio
          dashboard</a>. Each Instant call is charged to it, and calls stop when it runs out.</li>
        <li>Add the tool here and choose <strong>Composio</strong> as its source, then use Sync tools.</li>
      </ol>
      <p>OMA uses the Composio MCP URL and API key from Settings. Use the same Composio project for both.</p>
    </details>
  );
}

type Search = { loading: boolean; data?: CatalogSearch; error?: string };

function ToolLogo({ tool }: { tool: CatalogTool }) {
  const [broken, setBroken] = useState(false);
  if (!tool.logo || broken) return <span className="campaign-tool-picker-logo" aria-hidden="true">{tool.name.slice(0, 1)}</span>;
  // eslint-disable-next-line @next/next/no-img-element -- Composio hosts toolkit logos on its own CDN.
  return <img src={tool.logo} alt="" width={28} height={28} loading="lazy" referrerPolicy="no-referrer"
    onError={() => setBroken(true)} />;
}

export function CampaignToolPicker({ campaignId, revision, added, disabled, onAdded }: {
  campaignId: string;
  revision?: string;
  added: ReadonlySet<string>;
  disabled: boolean;
  onAdded: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [instantOnly, setInstantOnly] = useState(false);
  const [search, setSearch] = useState<Search>({ loading: false });
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState<string>();
  const saving = useRef(false);
  const inputId = useId();

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setSearch((previous) => ({ ...previous, loading: true, error: undefined }));
      try {
        const params = new URLSearchParams({ q: query.trim(), ...(instantOnly ? { instant: "1" } : {}) });
        const response = await fetch(`/api/campaign-integrations?${params}`, { signal: controller.signal });
        const body = await response.json().catch(() => null);
        if (!response.ok) throw new Error(body?.error ?? "Couldn’t search tools. Try again.");
        if (!controller.signal.aborted) setSearch({ loading: false, data: body as CatalogSearch });
      } catch (failure) {
        if (!controller.signal.aborted) {
          setSearch((previous) => ({ ...previous, loading: false,
            error: failure instanceof Error ? failure.message : "Couldn’t search tools. Try again." }));
        }
      }
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [open, query, instantOnly]);

  async function add(tool: CatalogTool) {
    if (!revision || saving.current) return;
    saving.current = true;
    setPending(tool.id);
    setError(undefined);
    try {
      const result = await updateCampaignToolAction(campaignId, tool.id, "add", revision);
      if (result.staged) onAdded();
      else setError(result.error ?? "Couldn’t add the tool. Refresh connections and try again.");
    } catch {
      setError("Couldn’t add the tool. Refresh connections and try again.");
    } finally {
      saving.current = false;
      setPending(undefined);
    }
  }

  if (!open) {
    return <button type="button" className="set-quiet" disabled={disabled || !revision}
      onClick={() => { setError(undefined); setOpen(true); }}>Add a tool</button>;
  }

  const results = search.data?.results ?? [];
  return (
    <div className="campaign-tool-picker">
      <div className="campaign-tool-picker-controls">
        <label htmlFor={inputId} className="sr-only">Search tools</label>
        <input className="ds-input" id={inputId} type="search" autoFocus placeholder="Search tools, like Gmail, Firecrawl or Semrush"
          value={query} maxLength={100} onChange={(event) => setQuery(event.currentTarget.value)} />
        <label className="campaign-tool-picker-filter">
          <input type="checkbox" checked={instantOnly} onChange={(event) => setInstantOnly(event.currentTarget.checked)} />
          Instant only
        </label>
        <button className="ds-quiet" type="button" onClick={() => setOpen(false)}>Done</button>
      </div>
      <p className="campaign-tools-status">
        Tools marked Instant work without connecting an account once Composio Instant is on for your project.
      </p>
      <InstantSetupGuide open={instantOnly} />
      {search.error && <p role="alert" className="ds-problem">{search.error}</p>}
      {error && <p role="alert" className="ds-problem">{error}</p>}
      <p role="status" className={search.loading ? "campaign-tools-status" : "sr-only"}>{search.loading ? "Searching…" : ""}</p>
      {search.data && !search.loading && results.length === 0 && <p className="campaign-tools-status">No tools match this search.</p>}
      {results.length > 0 && <ul className="campaign-tool-picker-results">
        {results.map((tool) => <li key={tool.id}>
          <ToolLogo tool={tool} />
          <div>
            <strong className="campaign-tools-name">
              {tool.name}
              {tool.instant && <span className="ds-status" data-tone="good">Instant · no account needed</span>}
              {tool.local && <span className="ds-status">OMA local app</span>}
            </strong>
            {tool.slug && <code className="campaign-tools-status">{tool.slug}</code>}
          </div>
          {added.has(tool.id) ? <span className="campaign-tools-status">Added</span>
            : <Cushion tone="navy" size="xs" type="button" disabled={disabled || !revision || Boolean(pending)}
              onClick={() => void add(tool)}>{pending === tool.id ? "Adding…" : "Add"}</Cushion>}
        </li>)}
      </ul>}
      {search.data && results.length < search.data.total && <p className="campaign-tools-status">
        Showing {results.length} of {search.data.total}. Refine the search to see more.
      </p>}
    </div>
  );
}
