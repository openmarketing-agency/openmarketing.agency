import { Suspense } from "react";
import Link from "next/link";
import { ConsoleShell } from "@/components/console-shell";
import { IncidentDetails, IncidentRow, MaintenanceTasksPanel } from "@/components/incidents-view";
import { MaintenanceChat } from "@/components/maintenance-chat";
import { MaintenanceToggle } from "@/components/maintenance-toggle";
import { Loading } from "@/components/ui";
import { Cushion } from "@/components/design-system";
import { requireUser } from "@/lib/dal";
import { incidentCursor, incidentId, incidentState } from "@/lib/incidents";
import { ApiError } from "@/lib/server/common/api-error";
import { readMaintenance } from "@/lib/server/apps-http";
import { readIncident, readIncidentPage } from "@/lib/server/incidents-http";
import { maintenanceTasks } from "@/lib/server/workspace-tasks";
import "./incidents.css";

export const metadata = { title: "Incidents" };
export const instant = false;

type Props = PageProps<"/incidents">;
type Selection = { state?: string; cursor?: string; incident?: string; discussion?: string };

function href(selection: Selection, anchor?: string) {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(selection)) if (value) params.set(name, value);
  return `/incidents${params.size ? `?${params}` : ""}${anchor ? `#${anchor}` : ""}`;
}

function HostUnavailable() {
  return <p role="status" className="incidents-note">The host incident journal is unavailable. On the host, run <code>sudo oma incidents list --output json</code>.</p>;
}

async function Journal({ selection }: { selection: Selection }) {
  const params = new URLSearchParams();
  if (selection.state) params.set("state", selection.state);
  if (selection.cursor) params.set("cursor", selection.cursor);
  const page = await readIncidentPage(params).catch(() => null);
  return <section className="incidents-card" aria-labelledby="host-incidents-title">
    <div className="incidents-section-heading"><h2 id="host-incidents-title">Host incidents</h2>
      <form action="/incidents" className="incidents-filter">
        {selection.discussion && <input type="hidden" name="discussion" value={selection.discussion} />}
        <select className="ds-input" name="state" aria-label="Filter incidents by health" defaultValue={selection.state ?? ""} key={selection.state}>
          <option value="">All states</option><option value="open">Open</option><option value="recovered">Recovered</option>
        </select>
        <Cushion type="submit" size="control">Apply</Cushion>
      </form>
    </div>
    {!page ? <HostUnavailable /> : <>
      {!page.incidents.length ? <p>{selection.state ? `No ${selection.state} incidents on this page.` : "No incidents on this page."}</p>
        : <ul className="incident-list">
          {page.incidents.map((incident) => <IncidentRow key={incident.id} incident={incident}
            href={href({ ...selection, incident: incident.id }, "incident-detail")} selected={incident.id === selection.incident} />)}
        </ul>}
      <nav className="incident-actions" aria-label="Incident pages">
        {selection.cursor && <Cushion asChild size="control"><Link href={href({ ...selection, cursor: undefined })}>First page</Link></Cushion>}
        {page.next_cursor && <Cushion asChild size="control"><Link href={href({ ...selection, cursor: page.next_cursor, incident: undefined })}>Next page</Link></Cushion>}
      </nav>
    </>}
  </section>;
}

async function Detail({ id, selection, chat }: { id: string; selection: Selection; chat: boolean }) {
  const result = await readIncident(id).then((incident) => ({ incident }), (error: unknown) => ({ missing: error instanceof ApiError && error.status === 404 }));
  return <section className="incidents-card" id="incident-detail" aria-labelledby="incident-detail-title">
    <div className="incidents-section-heading"><h2 id="incident-detail-title">Incident details</h2>
      <Link className="incident-link" href={href({ ...selection, incident: undefined })}>Close details</Link>
    </div>
    {"incident" in result ? <IncidentDetails incident={result.incident}
      discussHref={chat ? href({ ...selection, discussion: result.incident.id }, "maintenance-chat") : undefined} />
      : result.missing ? <p role="status">Incident not found.</p> : <HostUnavailable />}
  </section>;
}

async function Board() {
  return <section className="incidents-card"><MaintenanceTasksPanel result={await maintenanceTasks()} /></section>;
}

async function SignedInIncidents({ searchParams }: Props) {
  const user = await requireUser();
  const query = await searchParams;
  const selection = {
    state: incidentState.safeParse(query.state).data, cursor: incidentCursor.safeParse(query.cursor).data,
    incident: incidentId.safeParse(query.incident).data, discussion: incidentId.safeParse(query.discussion).data,
  };
  // The Maintenance chat is offered only while the host assigns incidents to the Maintenance agent.
  const maintenance = await readMaintenance();
  const chat = maintenance?.enabled === true;
  return <ConsoleShell email={user.email}>
    <div className="ds-page incidents-page">
      <header className="ds-page-head incidents-heading">
        <div>
          <h1>Incidents</h1>
          <p>{chat ? "Review host incidents, track the Maintenance queue, and discuss diagnostics."
            : "Review host incidents and track the Maintenance queue."}</p>
        </div>
      </header>
      <div className="incidents-layout" data-chat={chat ? "on" : "off"}>
        <div className="incidents-stack">
          <MaintenanceToggle enabled={maintenance?.enabled ?? null} />
          {selection.incident && <Suspense key={selection.incident} fallback={<Loading label="Loading incident details…" />}>
            <Detail id={selection.incident} selection={selection} chat={chat} />
          </Suspense>}
          <Suspense key={`${selection.state ?? "all"}/${selection.cursor ?? "first"}`} fallback={<Loading label="Loading host incidents…" />}>
            <Journal selection={selection} />
          </Suspense>
          <Suspense fallback={<Loading label="Loading Maintenance board…" />}><Board /></Suspense>
        </div>
        {chat && <MaintenanceChat key={selection.discussion ?? "general"} incidentId={selection.discussion}
          generalHref={href({ ...selection, discussion: undefined }, "maintenance-chat")} />}
      </div>
    </div>
  </ConsoleShell>;
}

export default function IncidentsPage(props: Props) {
  return <Suspense fallback={<Loading label="Loading Incidents…" />}><SignedInIncidents {...props} /></Suspense>;
}
