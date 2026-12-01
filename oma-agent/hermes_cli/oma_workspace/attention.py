"""Read pending OMA publications and blocked Kanban tasks without mutating either store."""

from contextlib import closing
from dataclasses import dataclass
import json
from pathlib import Path
import sqlite3
from typing import Literal
from urllib.parse import quote, urlencode

from agent.redact import redact_credential_shapes
from agent.runtime_scope import bind_profile_scope
from hermes_cli import kanban_db
from hermes_cli.oma_campaigns.install import _campaigns_dir
from hermes_cli.oma_campaigns.publications import PublicationError, _campaign
from hermes_cli.oma_campaigns.storage import campaign_data_exists, connect_campaign_data
from hermes_cli.sqlite_safe_read import connect_tracked

AttentionKind = Literal["approval", "blocker"]


@dataclass(frozen=True)
class AttentionItem:
    key: tuple[str, str, int]
    label: str
    path: str
    reason: str = ""


def _chat_text(value: object, limit: int) -> str:
    if not isinstance(value, str):
        return ""
    redacted = redact_credential_shapes(value, force=True, redact_url_credentials=True)
    return " ".join(redacted.translate(str.maketrans("@<>`", "＠＜＞｀")).split())[:limit]


def _pending_approvals(home: Path, directory: Path) -> list[AttentionItem]:
    if not directory.is_dir() or directory.is_symlink() or not campaign_data_exists(directory):
        return []
    with connect_campaign_data(directory) as conn:
        if conn is None:
            return []
        pending = conn.execute(
            "SELECT id, revision FROM publications WHERE status = 'pending_approval' ORDER BY seq"
        ).fetchall()
    if not pending:
        return []
    _, config = _campaign(home, directory.name)
    name = _chat_text(config["name"], 100) or directory.name
    return [
        AttentionItem(
            (directory.name, row["id"], row["revision"]),
            f"{name} · publication {row['id'][:8]}",
            "/approvals#publication-" + quote(directory.name + "-" + row["id"], safe=""),
        )
        for row in pending
    ]


def _blocked_tasks(board: dict) -> list[AttentionItem]:
    path = Path(board["db_path"])
    if not path.is_file():
        return []
    with closing(connect_tracked(path.as_uri() + "?mode=ro", uri=True, timeout=0.25, tracking_path=path)) as conn:
        conn.row_factory = sqlite3.Row
        conn.execute("BEGIN")  # Read task state and its transition in the same snapshot.
        return [_task_item(conn, board["slug"], task) for task in kanban_db.list_tasks(conn, status="blocked")]


def _task_item(conn: sqlite3.Connection, board: str, task: kanban_db.Task) -> AttentionItem:
    event = conn.execute(
        """SELECT id, kind, payload FROM task_events
           WHERE task_id = ? AND kind IN ('blocked', 'gave_up', 'unblocked')
           ORDER BY id DESC LIMIT 1""",
        (task.id,),
    ).fetchone()
    # A previous blocker must not supply a reason after an unblock.
    payload = json.loads(event["payload"] or "{}") if event and event["kind"] != "unblocked" else {}
    reason = payload.get("reason") if isinstance(payload, dict) else None
    return AttentionItem(
        (board, task.id, event["id"] if event else 0),
        f"{_chat_text(task.title, 100) or task.id} ({board})",
        "/tasks?" + urlencode({"task": f"{board}/{task.id}"}) + "#task-detail",
        _chat_text(reason or task.last_failure_error, 160) or "Open the task in OMA for details.",
    )


def read_attention(home: Path, kind: AttentionKind) -> tuple[list[AttentionItem], bool]:
    """Return open items and whether any backing campaign or board was unavailable."""
    items = []
    partial = False
    with bind_profile_scope(home, hydrate_secrets=False):
        if kind == "approval":
            campaigns = _campaigns_dir(home)
            sources = sorted(campaigns.iterdir()) if campaigns.is_dir() else []
            read = lambda directory: _pending_approvals(home, directory)
        else:
            sources = kanban_db.list_boards(include_archived=False)
            read = _blocked_tasks
        for source in sources:
            try:
                items.extend(read(source))
            except PublicationError as exc:
                partial |= exc.status != 404
            except (OSError, sqlite3.Error, ValueError):
                partial = True
    return items, partial
