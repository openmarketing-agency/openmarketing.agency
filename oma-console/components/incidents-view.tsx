import Link from "next/link";
import { Cushion } from "@/components/design-system";
import { incidentCard, maintenanceBoard, type Incident } from "@/lib/incidents";
import type { MaintenanceTasks } from "@/lib/server/workspace-tasks";
import { groupTasks, taskHref, taskStatusLabel } from "@/lib/tasks";

const sources = { catalog: "Catalog app", core: "Core worker", infrastructure: "Infrastructure" };
const delivery = { pending: "Delivery pending", delivered: "Delivered to Maintenance", skipped: "Delivery skipped" };
const dateFormat = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

export function IncidentTime({ at }: { at: number }) {
  const date = new Date(at);
  return <time dateTime={date.toISOString()}>{dateFormat.format(date)} UTC</time>;
}

export function IncidentStatus({ incident }: { incident: Incident }) {
  return <span className="incident-status">
    <span className="ds-status" data-tone={incident.state === "open" ? "warn" : "good"}><i aria-hidden="true" />{incident.state === "open" ? "Open" : "Recovered"}</span>
    <span className="ds-status" data-tone="plain">{delivery[incident.delivery]}</span>
  </span>;
}

export function IncidentDetails({ incident, discussHref }: { incident: Incident; discussHref?: string }) {
  const card = incidentCard(incident);
  return <>
    <div className="incidents-section-heading"><h3>{incident.target}</h3><IncidentStatus incident={incident} /></div>
    <p>{incident.evidence.reason}</p>
    <dl className="incident-details-grid">
      <div><dt>Incident ID</dt><dd>{incident.id}</dd></div>
      <div><dt>Source</dt><dd>{sources[incident.source]}</dd></div>
      {incident.app_id && <div><dt>App</dt><dd>{incident.app_id}</dd></div>}
      {incident.instance_id && <div><dt>Instance</dt><dd>{incident.instance_id}</dd></div>}
      {incident.deployment_id && <div><dt>Deployment</dt><dd>{incident.deployment_id}</dd></div>}
      <div><dt>First seen</dt><dd><IncidentTime at={incident.first_seen} /></dd></div>
      <div><dt>Last seen</dt><dd><IncidentTime at={incident.last_seen} /></dd></div>
      <div><dt>Occurrences</dt><dd>{incident.occurrences}</dd></div>
    </dl>
    {!!incident.evidence.services?.length && <ul className="incident-services" aria-label="Affected services">
      {incident.evidence.services.map(({ service, state, health, exit_code, oom_killed, restarts }, i) =>
        <li key={`${service}-${i}`}><strong>{service}</strong>
          <span>{[state, health, exit_code != null ? `Exit ${exit_code}` : null,
            oom_killed ? "Killed due to memory limit" : null, restarts != null ? `${restarts} restarts` : null].filter(Boolean).join(" · ")}</span>
        </li>)}
    </ul>}
    <div className="incident-actions">
      {card && <Cushion asChild size="control"><Link prefetch={false} href={`${taskHref(card.board, { board: card.board, id: card.task_id })}#task-detail`}>
        View linked card</Link></Cushion>}
      {discussHref && <Cushion asChild tone="navy" size="control"><Link href={discussHref}>Discuss this incident</Link></Cushion>}
    </div>
  </>;
}

export function IncidentRow({ incident, href, selected }: { incident: Incident; href: string; selected?: boolean }) {
  const card = incidentCard(incident);
  return <li className="incident-row">
    <Link prefetch={false} href={href} aria-current={selected ? "true" : undefined}><strong>{incident.target}</strong>
      <small>{sources[incident.source]} · <IncidentTime at={incident.last_seen} /></small>
    </Link>
    <IncidentStatus incident={incident} />
    {card && <Link prefetch={false} className="incident-link" href={`${taskHref(card.board, { board: card.board, id: card.task_id })}#task-detail`}>Linked card</Link>}
  </li>;
}

export function MaintenanceTasksPanel({ result }: { result: MaintenanceTasks }) {
  return <>
    <div className="incidents-section-heading"><h2>Maintenance tasks</h2>
      {result.state === "ready" && <Link className="incident-link" prefetch={false} href={taskHref(maintenanceBoard)}>Open Maintenance board</Link>}
    </div>
    {result.state === "missing" ? <p role="status">The Maintenance board is missing or archived. Check this installation’s Maintenance setup.</p>
      : result.state === "unavailable" ? <p role="status">Kanban is unavailable. Couldn’t load the Maintenance board.</p>
      : result.board.tasks.length === 0 ? <p>No tasks on the Maintenance board yet.</p>
      : <div className="maintenance-task-groups">
        {groupTasks([result.board]).map(({ status, rows }) => <details open key={status}>
          <summary>{taskStatusLabel(status)} <small>{rows.length}</small></summary>
          <ul>{rows.map(({ task }) => <li key={task.id}>
            <Link prefetch={false} href={`${taskHref(maintenanceBoard, { board: maintenanceBoard, id: task.id })}#task-detail`}>
              <strong>{task.title || "Untitled task"}</strong><small>{task.id}{task.assignee ? ` · ${task.assignee}` : ""}</small>
            </Link>
          </li>)}</ul>
        </details>)}
      </div>}
  </>;
}
