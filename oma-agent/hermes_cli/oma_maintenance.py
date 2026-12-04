"""Publish native host incidents to Maintenance and provide bounded alert metadata."""

import argparse
from contextlib import closing
from dataclasses import dataclass
import json
import re
import sqlite3
import sys

from hermes_constants import get_default_hermes_root, named_profile_is_live
from hermes_cli import kanban_db as kb
from hermes_cli.kanban_db_connect import connect_closing, write_txn
from hermes_cli.sqlite_safe_read import connect_tracked

BOARD = PROFILE = "maintenance"
OWNER = "oma-incident-monitor-v1"
_LIMIT = 32 * 1024
_IDENTITY = re.compile(r"[A-Za-z0-9_-]{1,128}")
_SERVICE_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}")
_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I | re.ASCII)
_TASK = re.compile(r"t_[A-Za-z0-9_-]{1,60}")
_FIELDS = set("id source target app_id instance_id deployment_id first_seen last_seen occurrences state evidence delivery task_id".split())
_REASONS = set("unhealthy exited missing restarting dependency starting startup restart_loop restart_limit docker_unavailable".split())
_SERVICE_STATES = set("running exited dead created restarting paused removing missing unknown".split())
_HEALTH = {"healthy", "unhealthy", "starting", "none"}
_ALERT_HEADER = re.compile(
    r"\AOMA monitor incident `([0-9A-Fa-f-]{36})` — \*\*open\*\*\n\n"
    r"Source: `(?:catalog|core|infrastructure)`; target: `([A-Za-z0-9_-]{1,128})`; reason: `([a-z_]{1,32})`\.\n"
)


class MaintenanceError(ValueError):
    """Refuse without acknowledging the host outbox entry."""


@dataclass(frozen=True)
class IncidentAlert:
    id: str
    target: str
    reason: str


def _token(value, rule):
    return isinstance(value, str) and bool(rule.fullmatch(value))


def _choice(value, options):
    return isinstance(value, str) and value in options


def _number(value, minimum=0, maximum=2**53 - 1):
    return type(value) is int and minimum <= value <= maximum


def _valid_service(value):
    checks = {
        "service": lambda v: _token(v, _SERVICE_NAME), "state": lambda v: _choice(v, _SERVICE_STATES),
        "health": lambda v: _choice(v, _HEALTH), "exit_code": lambda v: _number(v, 0, 255),
        "oom_killed": lambda v: type(v) is bool, "restarts": lambda v: _number(v, 0, 2**31 - 1),
    }
    return (isinstance(value, dict) and {"service", "state"} <= value.keys()
            and all(k in checks and checks[k](v) for k, v in value.items()))


@dataclass(frozen=True)
class Incident:
    id: str
    source: str
    target: str
    app_id: str | None
    instance_id: str | None
    deployment_id: str | None
    first_seen: int
    last_seen: int
    occurrences: int
    state: str
    reason: str
    services: tuple[str, ...]
    task_id: str | None

    @classmethod
    def parse(cls, value):
        if not isinstance(value, dict) or value.keys() != _FIELDS:
            raise MaintenanceError("Invalid incident fields.")
        required = {"id": _UUID, "target": _IDENTITY}
        optional = {"app_id": _IDENTITY, "instance_id": _IDENTITY, "deployment_id": _UUID, "task_id": _TASK}
        if (not all(_token(value[k], rule) for k, rule in required.items())
                or not all(value[k] is None or _token(value[k], rule) for k, rule in optional.items())):
            raise MaintenanceError("Invalid incident identity.")
        if (not _choice(value["source"], {"catalog", "core", "infrastructure"})
                or not _choice(value["state"], {"open", "recovered"})
                or not _choice(value["delivery"], {"pending", "delivered", "skipped"})):
            raise MaintenanceError("Invalid incident state or source.")
        if (not all(_number(value[k]) for k in ("first_seen", "last_seen"))
                or value["first_seen"] > value["last_seen"] or not _number(value["occurrences"], 1)):
            raise MaintenanceError("Invalid incident timestamps or occurrence count.")
        evidence = value["evidence"]
        if not isinstance(evidence, dict) or evidence.keys() - {"reason", "services"} or not _choice(evidence.get("reason"), _REASONS):
            raise MaintenanceError("Invalid incident evidence.")
        services = evidence.get("services", [])
        if not isinstance(services, list) or len(services) > 32 or not all(map(_valid_service, services)):
            raise MaintenanceError("Invalid incident service evidence.")
        return cls(**{k: value[k] for k in _FIELDS - {"evidence", "delivery"}}, reason=evidence["reason"],
                   services=tuple(json.dumps(s, sort_keys=True) for s in services))

    def body(self):
        services = "\n".join(f"- `{service}`" for service in self.services)
        return (
            f"OMA monitor incident `{self.id}` — **{self.state}**\n\n"
            f"Source: `{self.source}`; target: `{self.target}`; reason: `{self.reason}`.\n"
            f"App: `{self.app_id or 'n/a'}`; instance: `{self.instance_id or 'n/a'}`; "
            f"deployment: `{self.deployment_id or 'n/a'}`.\n"
            f"First seen: {self.first_seen}; last seen: {self.last_seen} (Unix ms); occurrences: {self.occurrences}.\n"
            + (f"Expected long-lived services: running. Observed evidence:\n{services}\n" if services else "")
            + "\nUse the `oma-operations` skill as needed. Verify the current state and try the smallest safe, "
            "authorized fix before handing off. If the monitor records "
            "recovery and no operator action is needed, complete the card with the findings and any uncertainty. "
            "Block only if you cannot proceed safely or need operator input, access, or approval. Include "
            "what you checked in `reason` and the specific request in `user_summary`. If live host diagnostics "
            "are needed, ask the operator to run `oma incidents list --output json` or `oma doctor --output json` "
            "on the intended installation. This snapshot alone does not authorize remediation. Do not copy raw logs."
        )


def profile_ready():
    from hermes_cli.profiles import profile_is_parked, profile_is_standalone

    home = get_default_hermes_root() / "profiles" / PROFILE
    if not named_profile_is_live(home) or profile_is_parked(home) or profile_is_standalone(home):
        raise MaintenanceError("Enable the OMA maintenance profile before delivering incidents.")


def board_ready():
    meta = kb.read_board_metadata(BOARD)
    if meta.get("archived"):
        raise MaintenanceError("The Maintenance board is archived; restore it before delivering incidents.")
    if meta.get("managed_by") != OWNER:
        raise MaintenanceError("The Maintenance board is missing or not managed by OMA; check the board's identity.")


def ensure():
    profile_ready()
    if not kb.board_exists(BOARD):
        try:
            kb.create_board(BOARD, name="Maintenance", description="OMA maintenance and incident diagnostics",
                            managed_by=OWNER)
        except FileExistsError:
            pass  # Another provisioner can win; verify its marker, never adopt it.
    board_ready()
    kb.init_db(board=BOARD)
    return {"board": BOARD}


def _write_incident(conn, incident):
    matches = conn.execute("SELECT id, created_by, body FROM tasks WHERE idempotency_key = ? LIMIT 2", (incident.id,)).fetchall()
    row = matches[0] if len(matches) == 1 else None
    if (matches and (row is None or row["created_by"] != OWNER)
            or incident.task_id is not None and (row is None or incident.task_id != row["id"])):
        raise MaintenanceError("The incident card key or receipt conflicts with the Maintenance board.")
    conn.execute("""CREATE TABLE IF NOT EXISTS oma_incidents (
        incident_id TEXT PRIMARY KEY, task_id TEXT NOT NULL, last_seen INTEGER NOT NULL,
        occurrences INTEGER NOT NULL, state TEXT NOT NULL, body TEXT NOT NULL)""")
    prior = conn.execute("SELECT * FROM oma_incidents WHERE incident_id = ?", (incident.id,)).fetchone()
    body = incident.body()
    if prior and (row is None or row["id"] != prior["task_id"]):
        raise MaintenanceError("The original incident card is missing; restore it before replaying publication.")
    if row is None:
        if incident.source != "core" and incident.state == "recovered":
            return None
        task_id = kb.create_task(conn, board=BOARD, assignee=PROFILE, created_by=OWNER,
                                 title=f"OMA incident: {incident.target}", body=body, workspace_kind="scratch",
                                 user_summary=f"Check the health of {incident.target} and report what still needs attention.",
                                 idempotency_key=incident.id)
    else:
        task_id = row["id"]
        if prior and ((prior["state"] == "recovered" and incident.state == "open")
                      or (prior["last_seen"], prior["occurrences"]) > (incident.last_seen, incident.occurrences)
                      or prior["body"] == body):
            return task_id
        current = row["body"] or ""
        updated = (current.replace(prior["body"], body, 1) if prior and prior["body"] in current
                   else "\n\n".join(filter(None, (current, body))))
        conn.execute("UPDATE tasks SET body = ? WHERE id = ?", (updated, task_id))
    conn.execute("INSERT OR REPLACE INTO oma_incidents VALUES (?, ?, ?, ?, ?, ?)",
                 (incident.id, task_id, incident.last_seen, incident.occurrences, incident.state, body))
    return task_id


def publish(value):
    incident = Incident.parse(value)
    profile_ready()
    board_ready()
    with connect_closing(board=BOARD) as conn, write_txn(conn):
        board_ready()
        task_id = _write_incident(conn, incident)
    return {"board": BOARD, "task_id": task_id}


def read_open_incident_alerts() -> tuple[IncidentAlert, ...]:
    """Read still-open incidents handed off to this installation's managed Maintenance board."""
    board = kb.board_dir(BOARD)
    metadata = kb.board_metadata_path(BOARD)
    path = kb.kanban_db_path(BOARD)
    if path.parent != board or any(candidate.is_symlink() for candidate in (board, metadata, path)):
        return ()
    try:
        board_ready()
    except MaintenanceError:
        return ()
    if not path.is_file():
        return ()
    with closing(connect_tracked(path.as_uri() + "?mode=ro", uri=True, timeout=0.25, tracking_path=path)) as conn:
        if conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'oma_incidents'").fetchone() is None:
            return ()
        # The host projection body starts with validated tokens from Incident.body().
        # Read just that header for compatibility with existing boards, never task text or logs.
        rows = conn.execute("""
            SELECT i.incident_id, substr(i.body, 1, 320)
            FROM oma_incidents AS i JOIN tasks AS t ON t.id = i.task_id
            WHERE i.state = 'open' AND t.created_by = ? AND t.idempotency_key = i.incident_id
            ORDER BY i.last_seen, i.incident_id
        """, (OWNER,))
        alerts = []
        for incident_id, header in rows:
            match = _ALERT_HEADER.match(header) if isinstance(header, str) else None
            if match and _token(incident_id, _UUID) and match[1] == incident_id and match[3] in _REASONS:
                alerts.append(IncidentAlert(incident_id, match[2], match[3]))
        return tuple(alerts)


def _fix_note(actor):
    return (f"{actor} asked Maintenance to fix this incident from an OMA alert. This authorizes the smallest fix "
            "for this incident, including restarting the affected services. It does not authorize destructive "
            "changes, credential changes, removal, or restore: block this card with your findings and ask for "
            "those. Verify the result and report it on this card.")


def request_fix(incident_id, actor):
    """Authorize Maintenance to fix an open incident and queue its work.

    Returns ``queued`` (the card will run), ``working`` (it is already queued or running; the
    authorization is on the card), ``paused`` (the board holds the card), or ``recovered``."""
    if not _token(incident_id, _UUID):
        raise MaintenanceError("Unknown incident.")
    actor = " ".join(str(actor or "").split())[:128] or "someone"
    profile_ready()
    board_ready()
    with connect_closing(board=BOARD) as conn:
        row = None
        if conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'oma_incidents'").fetchone():
            row = conn.execute("""
                SELECT i.task_id, i.state, i.last_seen, i.body, t.title
                FROM oma_incidents AS i JOIN tasks AS t ON t.id = i.task_id
                WHERE i.incident_id = ? AND t.created_by = ? AND t.idempotency_key = i.incident_id
            """, (incident_id, OWNER)).fetchone()
        if row is None:
            raise MaintenanceError("This incident is no longer on the Maintenance board.")
        if row["state"] != "open":
            return "recovered"
        task = kb.get_task(conn, row["task_id"])
        if task is None or task.status == "archived":
            raise MaintenanceError("This incident's card is no longer on the Maintenance board.")
        note = _fix_note(actor)
        if task.status in ("done", "archived"):
            # The first assessment finished without a fix: a fix card carries the authorization.
            kb.create_task(conn, board=BOARD, assignee=PROFILE, created_by=OWNER, title=f"Fix {row['title']}",
                           body=f"{row['body']}\n\n{note}", workspace_kind="scratch",
                           user_summary="Investigate the reported incident and apply the smallest authorized fix.",
                           idempotency_key=f"{incident_id}:fix:{row['last_seen']}")
            return "queued"
        kb.add_comment(conn, task.id, actor, note,
                       user_summary=f"{actor} authorized Maintenance to apply the smallest fix for this incident.")
        if task.status in ("blocked", "scheduled"):
            return "queued" if kb.unblock_task(conn, task.id) else "paused"
        if task.status == "review":
            return "queued" if kb.reopen_review_task(conn, task.id) else "working"
        return "working"


def _read_incident():
    data = sys.stdin.buffer.read(_LIMIT + 1)
    if len(data) > _LIMIT:
        raise MaintenanceError("Incident payload exceeds size limit.")
    try:
        return json.loads(data)
    except (ValueError, RecursionError) as exc:
        raise MaintenanceError("Invalid incident JSON.") from exc


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("verb", choices=("ensure", "publish"))
    try:
        result = ensure() if parser.parse_args(argv).verb == "ensure" else publish(_read_incident())
    except MaintenanceError as exc:
        print(str(exc), file=sys.stderr)
        return 1
    except (OSError, sqlite3.Error):
        print("Maintenance board storage is unavailable; check the pinned Agent installation.", file=sys.stderr)
        return 1
    print(json.dumps(result, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
