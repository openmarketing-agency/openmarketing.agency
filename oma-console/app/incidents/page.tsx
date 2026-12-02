import { Suspense } from "react";
import Link from "next/link";
import { CircleAlert } from "lucide-react";
import { ConsoleShell } from "@/components/console-shell";
import { IncidentDetails, IncidentRow, MaintenanceTasksPanel } from "@/components/incidents-view";
import { MaintenanceChat } from "@/components/maintenance-chat";
import { Loading } from "@/components/ui";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { requireUser } from "@/lib/dal";
import { incidentCursor, incidentId, incidentState } from "@/lib/incidents";
import { ApiError } from "@/lib/server/common/api-error";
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
  return <p role="status">The host incident journal is unavailable. On the host, run <code>sudo oma incidents list --output json</code>.</p>;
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
        <NativeSelect name="state" aria-label="Filter incidents by health" defaultValue={selection.state ?? ""} key={selection.state}>
          <option value="">All states</option><option value="open">Open</option><option value="recovered">Recovered</option>
        </NativeSelect>
        <Button type="submit" variant="outline">Apply</Button>
      </form>
    </div>
    {!page ? <HostUnavailable /> : <>
      {!page.incidents.length ? <p>{selection.state ? `No ${selection.state} incidents on this page.` : "No incidents on this page."}</p>
        : <ul className="incident-list">
          {page.incidents.map((incident) => <IncidentRow key={incident.id} incident={incident}
            href={href({ ...selection, incident: incident.id }, "incident-detail")} selected={incident.id === selection.incident} />)}
        </ul>}
      <nav className="incident-actions" aria-label="Incident pages">
        {selection.cursor && <Button asChild variant="outline"><Link href={href({ ...selection, cursor: undefined })}>First page</Link></Button>}
        {page.next_cursor && <Button asChild variant="outline"><Link href={href({ ...selection, cursor: page.next_cursor, incident: undefined })}>Next page</Link></Button>}
      </nav>
    </>}
  </section>;
}

async function Detail({ id, selection }: { id: string; selection: Selection }) {
  const result = await readIncident(id).then((incident) => ({ incident }), (error: unknown) => ({ missing: error instanceof ApiError && error.status === 404 }));
  return <section className="incidents-card" id="incident-detail" aria-labelledby="incident-detail-title">
    <div className="incidents-section-heading"><h2 id="incident-detail-title">Incident details</h2>
      <Link className="incident-link" href={href({ ...selection, incident: undefined })}>Close details</Link>
    </div>
    {"incident" in result ? <IncidentDetails incident={result.incident}
      discussHref={href({ ...selection, discussion: result.incident.id }, "maintenance-chat")} />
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
  return <ConsoleShell email={user.email}>
    <div className="incidents-page">
      <header className="incidents-heading">
        <h1><CircleAlert size={25} aria-hidden="true" /> Incidents</h1>
        <p>Review host incidents, track the Maintenance queue, and discuss diagnostics.</p>
      </header>
      <div className="incidents-layout">
        <div className="incidents-stack">
          {selection.incident && <Suspense key={selection.incident} fallback={<Loading label="Loading incident details…" />}>
            <Detail id={selection.incident} selection={selection} />
          </Suspense>}
          <Suspense key={`${selection.state ?? "all"}/${selection.cursor ?? "first"}`} fallback={<Loading label="Loading host incidents…" />}>
            <Journal selection={selection} />
          </Suspense>
          <Suspense fallback={<Loading label="Loading Maintenance board…" />}><Board /></Suspense>
        </div>
        <MaintenanceChat key={selection.discussion ?? "general"} incidentId={selection.discussion}
          generalHref={href({ ...selection, discussion: undefined }, "maintenance-chat")} />
      </div>
    </div>
  </ConsoleShell>;
}

export default function IncidentsPage(props: Props) {
  return <Suspense fallback={<Loading label="Loading Incidents…" />}><SignedInIncidents {...props} /></Suspense>;
}
