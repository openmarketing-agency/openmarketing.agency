"""Publish native incidents, surface Maintenance escalations, and request guarded recovery."""

import argparse
from contextlib import closing
from dataclasses import dataclass
from http.client import HTTPException
import json
import os
from pathlib import Path
import re
import sqlite3
import sys

from agent.delegation_context import kanban_path_is_fenced
from hermes_constants import get_default_hermes_root, get_hermes_home, named_profile_is_live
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
_INCIDENT_HEADER = re.compile(
    r"\AOMA monitor incident `(?P<id>[0-9A-Fa-f-]{36})` — \*\*(?P<state>open|recovered)\*\*\n\n"
    r"Source: `(?P<source>catalog|core|infrastructure)`; target: `(?P<target>[A-Za-z0-9_-]{1,128})`; "
    r"reason: `(?P<reason>[a-z_]{1,32})`\.\n"
)
_DEPLOYMENT_HEADER = re.compile(
    rf"App: `{_IDENTITY.pattern}`; instance: `{_IDENTITY.pattern}`; deployment: `{_UUID.pattern}`\.\n",
    _UUID.flags,
)
_RECOVERY_STATUSES = {"started", "healthy", "inactive", "busy", "unsafe", "stale", "attempted", "failed"}
_RECOVERY_SCOPE = "Run recovery from the local terminal of the active managed Maintenance card for this incident."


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
            + "\nThe supervisor detects, journals and delivers this incident; you own diagnosis and recovery. "
            "Use tools to check current state and identify the likely cause. Use `oma-operations` for read-only "
            "diagnostics as needed. Try the smallest safe fix without per-incident approval. "
            "Do not make destructive or credential changes, restart healthy or unknown services, "
            "or start an app that OMA intended to be stopped. Never act from this snapshot alone.\n"
            + self._recovery_guidance()
            + "\nVerify the result with current evidence. Use `kanban_complete` to record the diagnosis, "
            "what you tried and the verified result, including when no action is needed. Use `kanban_block` "
            "only if safe remediation or verification is genuinely unavailable. In `reason` record what "
            "you checked and tried; in `user_summary` give the operator a specific next step. If host access "
            "is missing, ask for the relevant result from `oma incidents list --output json` or "
            "`oma doctor --output json` on this installation. Do not copy raw logs or ask for secrets."
        )

    def _recovery_guidance(self):
        if not (self.state == "open" and self.source == "catalog"
                and self.app_id and self.instance_id and self.deployment_id):
            return ""
        return (
            "\nFor a catalog incident, use the local terminal to run "
            f"`hermes --run-module hermes_cli.oma_maintenance recover {self.id}` "
            "for persistent exits, including exit code 0, and other suspected recoverable stops. "
            "The host checks the pinned deployment and current state; a guarded start of an exited service "
            "that should be running is not a disruptive restart. `started` is not success: after a short "
            "startup interval run the same command again to verify. `healthy` means a current Docker probe "
            "verified recovery. `inactive` means leave it stopped; `stale` means do not touch a replacement; "
            "confirm no action is needed before closing. If `busy`, wait briefly and recheck; do not loop indefinitely. "
            "If `unsafe`, `attempted`, `failed`, or the command cannot reach the host, diagnose with read-only checks; "
            "do not bypass the guard or claim recovery.\n"
        )


def profile_ready():
    from hermes_cli.profiles import profile_is_parked, profile_is_standalone

    home = get_default_hermes_root() / "profiles" / PROFILE
    if not named_profile_is_live(home) or profile_is_parked(home) or profile_is_standalone(home):
        raise MaintenanceError("Enable the OMA maintenance profile before working on incidents.")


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
    """Read open incidents that Maintenance has blocked and handed off to the operator."""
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
            WHERE i.state = 'open' AND t.status = 'blocked'
              AND t.created_by = ? AND t.idempotency_key = i.incident_id
            ORDER BY i.last_seen, i.incident_id
        """, (OWNER,))
        alerts = []
        for incident_id, header in rows:
            match = _INCIDENT_HEADER.match(header) if isinstance(header, str) else None
            if (match and match["state"] == "open" and _token(incident_id, _UUID)
                    and match["id"] == incident_id and match["reason"] in _REASONS):
                alerts.append(IncidentAlert(incident_id, match["target"], match["reason"]))
        return tuple(alerts)


def _recovery_projection(incident_id, path, workspace):
    with closing(connect_tracked(path.as_uri() + "?mode=ro", uri=True, timeout=0.25, tracking_path=path)) as conn:
        if not conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'oma_incidents'").fetchone():
            return None
        # Accept the original incident card or a legacy Fix card. A recovered projection can still
        # be verified in the same run: the bridge probes current health before refusing another start.
        return conn.execute("""
            SELECT substr(i.body, 1, 768)
            FROM oma_incidents AS i JOIN tasks AS original ON original.id = i.task_id
            JOIN tasks AS active ON active.id = original.id OR active.idempotency_key GLOB i.incident_id || ':fix:[0-9]*'
            WHERE i.incident_id = ? AND original.created_by = ? AND original.idempotency_key = i.incident_id
              AND active.created_by = ? AND active.assignee = ? AND active.status = 'running'
              AND active.workspace_path = ?
            LIMIT 1
        """, (incident_id, OWNER, OWNER, PROFILE, workspace)).fetchone()


def _check_recovery_scope(incident_id):
    # The OS-local terminal deliberately drops task/run/claim IDs. Use the retained board and
    # workspace pins to check the existing live case without undoing the descendant write fence.
    workspace = os.environ.get("HERMES_KANBAN_WORKSPACE", "")
    path = Path(os.environ.get("HERMES_KANBAN_DB", ""))
    board = kb.board_dir(BOARD)
    expected_path = board / "kanban.db"
    profile = get_default_hermes_root() / "profiles" / PROFILE
    if (os.environ.get("HERMES_KANBAN_BOARD") != BOARD or not Path(workspace).is_absolute()
            or not path.is_absolute() or path.resolve() != expected_path.resolve()
            or not kanban_path_is_fenced(path) or get_hermes_home().resolve() != profile.resolve()):
        raise MaintenanceError(_RECOVERY_SCOPE)
    if any(candidate.is_symlink() for candidate in (board, kb.board_metadata_path(BOARD), expected_path, path)):
        raise MaintenanceError(_RECOVERY_SCOPE)
    board_ready()
    if not path.is_file():
        raise MaintenanceError(_RECOVERY_SCOPE)
    row = _recovery_projection(incident_id, path, workspace)
    if not row or not isinstance(header := row[0], str):
        raise MaintenanceError(_RECOVERY_SCOPE)
    match = _INCIDENT_HEADER.match(header)
    if not (match and match["id"] == incident_id and match["source"] == "catalog"
            and _DEPLOYMENT_HEADER.match(header, match.end())):
        raise MaintenanceError(_RECOVERY_SCOPE)


def recover(incident_id):
    """Ask the loopback app manager to check or safely start this case's deployment."""
    if not _token(incident_id, _UUID):
        raise MaintenanceError("Pass the incident UUID exactly as shown on the Maintenance card.")
    _check_recovery_scope(incident_id)
    from hermes_cli.oma_workspace.integration_bindings import _bridge_json

    try:
        result = _bridge_json("POST", f"/incidents/{incident_id}/recover", "OMA_APP_MANAGER_RECOVERY_KEY_FILE",
                              limit=4096, timeout=35, provision=True)
    except TimeoutError:
        raise MaintenanceError("Recovery timed out; the result is unknown. Recheck live state with this command. "
                               "If it still times out, ask the operator to check the host app manager and Docker.") from None
    except (OSError, ValueError, HTTPException, RecursionError):
        raise MaintenanceError("Recovery bridge unavailable or refused access. Ask the operator to check the "
                               "loopback app manager and Maintenance worker's recovery access.") from None
    status = result.get("status") if isinstance(result, dict) else None
    if not _choice(status, _RECOVERY_STATUSES):
        raise MaintenanceError("Recovery bridge returned an unknown status. Ask the operator to check that "
                               "the host app manager and Agent releases match.")
    return {"status": status}


def _fix_note(actor):
    return (f"{actor} asked Maintenance to retry this incident from an OMA alert. Recheck current state, "
            "try the smallest fix that is safe, and verify the result. This request does not authorize destructive "
            "changes, credential changes, or restarting healthy or unknown services. Leave intentionally stopped "
            "apps stopped. If still blocked, record the checks and the specific next step for the operator.")


def request_fix(incident_id, actor):
    """Ask Maintenance to retry an open incident and queue its work.

    Returns ``queued`` (the card will run), ``working`` (it is already queued or running; the
    retry request is on the card), ``paused`` (the board holds the card), or ``recovered``."""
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
        if task.status == "done":
            # Legacy assessments could close while the incident remained open.
            kb.create_task(conn, board=BOARD, assignee=PROFILE, created_by=OWNER, title=f"Fix {row['title']}",
                           body=f"{row['body']}\n\n{note}", workspace_kind="scratch",
                           user_summary="Recheck the reported incident and try the smallest safe fix.",
                           idempotency_key=f"{incident_id}:fix:{row['last_seen']}")
            return "queued"
        kb.add_comment(conn, task.id, actor, note,
                       user_summary=f"{actor} asked Maintenance to try the smallest safe fix for this incident.")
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
    verbs = parser.add_subparsers(required=True)
    verbs.add_parser("ensure").set_defaults(run=lambda _: ensure())
    verbs.add_parser("publish").set_defaults(run=lambda _: publish(_read_incident()))
    recovery = verbs.add_parser("recover")
    recovery.add_argument("incident_id", metavar="INCIDENT_UUID")
    recovery.set_defaults(run=lambda args: recover(args.incident_id))
    args = parser.parse_args(argv)
    try:
        result = args.run(args)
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
