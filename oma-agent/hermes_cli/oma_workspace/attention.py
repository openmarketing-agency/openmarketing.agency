"""Read open workspace items that need the operator's attention."""

from contextlib import closing
from dataclasses import dataclass
import json
from pathlib import Path
import re
import sqlite3
from textwrap import shorten
from typing import Literal
from urllib.parse import urlencode, urlsplit

from agent.redact import redact_credential_shapes
from agent.runtime_scope import bind_profile_scope
from hermes_cli import kanban_db
from hermes_cli.kanban_db_dispatch import WORKER_OUTPUT_SEP
from hermes_cli.oma_campaigns.install import _campaigns_dir
from hermes_cli.oma_campaigns.publications import PublicationError, _campaign, _directory_terms
from hermes_cli.oma_campaigns.storage import campaign_data_exists, connect_campaign_data
from hermes_cli.oma_workspace.errors import WorkspaceError
from hermes_cli.oma_workspace.links import approval_path, blocked_task_path
from hermes_cli.sqlite_safe_read import connect_tracked

AttentionKind = Literal["approval", "blocker"]
WorkspaceAlertKind = Literal[AttentionKind, "incident", "input", "launch"]
AlertKind = Literal[WorkspaceAlertKind, "console_input", "tool_approval"]
_PUBLICATION_TITLE = re.compile(r"Publish publication ([a-f0-9]{32})")
_WORKER_EXIT = re.compile(r"^pid [0-9]+ exited with code (-?[0-9]+)")
_TASK_REF = re.compile(r"([a-z0-9][a-z0-9_-]{0,63})/([a-z0-9][a-z0-9_-]{0,63})")


@dataclass(frozen=True)
class AttentionItem:
    key: tuple[str, str, int]
    label: str
    path: str
    reason: str = ""
    preview: str = ""
    image_url: str = ""
    schedule_version: int = 0
    board_name: str = ""
    list_label: str = ""
    list_reason: str = ""
    needs_input: bool = False
    choices: tuple[str, ...] = ()
    operator_handoff: bool = False


def _chat_text(value: object, limit: int) -> str:
    if not isinstance(value, str):
        return ""
    redacted = redact_credential_shapes(value, force=True, redact_url_credentials=True)
    return " ".join(redacted.translate(str.maketrans("@<>`", "＠＜＞｀")).split())[:limit]


def _chat_block(value: object, limit: int) -> str:
    """Like ``_chat_text`` but keeps paragraph breaks so a caption preview stays readable."""
    if not isinstance(value, str):
        return ""
    text = "\n".join(part for part in (_chat_text(line, limit) for line in value.split("\n")) if part)
    return text if len(text) <= limit else text[:limit - 1].rstrip() + "…"


def detail_text(value: str) -> str:
    """Preserve the content and its line breaks while filtering credentials and chat mentions."""
    text = redact_credential_shapes(value, force=True, redact_url_credentials=True)
    text = re.sub(r"(?i)@(everyone|here)\b", r"＠\1", text)
    return re.sub(r"<(?=[@!#])", "＜", text)


def _https_url(value: object) -> str:
    if not isinstance(value, str) or len(value) > 2048 or any(ch.isspace() for ch in value):
        return ""
    try:
        url = urlsplit(value)
    except ValueError:
        return ""
    return value if url.scheme == "https" and url.hostname and url.username is None and url.password is None else ""


def _publication_item(campaign_id: str, campaign: str, row: sqlite3.Row) -> AttentionItem:
    try:
        draft = json.loads(row["draft"]) if row["draft"] else {}
    except ValueError:
        draft = {}
    draft = draft if isinstance(draft, dict) else {}
    content = draft.get("content") if isinstance(draft.get("content"), dict) else {}
    account = draft.get("account") if isinstance(draft.get("account"), dict) else {}
    title = _chat_text(content.get("title"), 160)
    platform = _chat_text(draft.get("platform"), 64).replace("_", " ").replace("-", " ").title()
    kind = {"post": "Post", "reply": "Reply", "directory-listing": "Directory listing",
            "product-launch": "Product launch"}.get(draft.get("kind"), "")
    handle = _chat_text(account.get("handle") or account.get("name"), 80)
    meta = " · ".join(part for part in (platform, kind, handle) if part)
    media = [item for item in content.get("media") or [] if isinstance(item, dict)]
    image = next((url for item in media if item.get("kind") == "image" and (url := _https_url(item.get("url")))), "")
    attachments = f"{len(media)} media attachment{'' if len(media) == 1 else 's'}" if media else ""
    columns = row.keys()
    scheduled = row["scheduled_at"] if "scheduled_at" in columns else None
    release = f"Release time: {_chat_text(scheduled, 40)}" if isinstance(scheduled, str) and scheduled else "No release time set."
    terms = _directory_terms(draft)
    terms_note = "Approving accepts the directory terms at " + terms if terms else ""
    return AttentionItem(
        (campaign_id, row["id"], row["revision"]),
        f"{campaign} · {title}" if title else f"{campaign} · publication {row['id'][:8]}",
        approval_path(campaign_id, row["id"]),
        preview="\n\n".join(part for part in (meta, terms_note, _chat_block(content.get("text"), 700), attachments, release) if part),
        image_url=image,
        schedule_version=row["schedule_version"] if "schedule_version" in columns else 0,
    )


def _pending_approvals(home: Path, directory: Path) -> list[AttentionItem]:
    if not directory.is_dir() or directory.is_symlink() or not campaign_data_exists(directory):
        return []
    with connect_campaign_data(directory) as conn:
        if conn is None:
            return []
        pending = conn.execute(
            "SELECT p.*, r.draft FROM publications p LEFT JOIN publication_revisions r "
            "ON r.publication_id = p.id AND r.revision = p.revision "
            "WHERE p.status = 'pending_approval' ORDER BY p.seq"
        ).fetchall()
    if not pending:
        return []
    _, config = _campaign(home, directory.name)
    name = _chat_text(config["name"], 100) or directory.name
    return [_publication_item(directory.name, name, row) for row in pending]


def _launch_pages(home: Path, directory: Path) -> list[AttentionItem]:
    """Launches with a launch page: the one link the person gets for each launch, sent once."""
    from hermes_cli.oma_campaigns.launches import live_launches

    if not directory.is_dir() or directory.is_symlink() or not campaign_data_exists(directory):
        return []
    _, config = _campaign(home, directory.name)
    name = _chat_text(config["name"], 100) or directory.name
    items = []
    for launch in live_launches(home, directory.name):
        url = _https_url(launch["launch_url"])
        if not url:
            continue
        product = _chat_text(launch.get("product"), 80) or "Your product"
        board = _chat_text(launch.get("board"), 60)
        verb = "is live on" if launch["state"] == "live" else "is launched on"
        items.append(AttentionItem((directory.name, launch["publication_id"], 1), f"{name} · {product} {verb} {board}",
                                   approval_path(directory.name, launch["publication_id"]), url))
    return items


def _blocked_tasks(board: dict, *, for_notification: bool) -> list[AttentionItem]:
    path = Path(board["db_path"])
    if not path.is_file():
        return []
    with closing(connect_tracked(path.as_uri() + "?mode=ro", uri=True, timeout=0.25, tracking_path=path)) as conn:
        conn.row_factory = sqlite3.Row
        conn.execute("BEGIN")  # Read task state and its transition in the same snapshot.
        excluded = set()
        if for_notification:
            from hermes_cli import oma_maintenance

            if board["slug"] == oma_maintenance.BOARD and path == oma_maintenance.incident_alert_board_path():
                # Managed incident cards keep their single incident notification path.
                excluded = oma_maintenance.blocked_incident_task_ids(conn)
        return [_task_item(conn, board, task) for task in kanban_db.list_tasks(conn, status="blocked")
                if task.id not in excluded]


def _block_reason(event: sqlite3.Row | None, task: kanban_db.Task) -> str:
    # A previous blocker must not supply a reason after an unblock.
    payload = json.loads(event["payload"] or "{}") if event and event["kind"] != "unblocked" else {}
    reason = payload.get("reason") if isinstance(payload, dict) else None
    if isinstance(reason, str) and reason.strip():
        return reason
    return task.last_failure_error or "No blocker reason was recorded."


def _blocker_overview(title: str, reason: str) -> tuple[str, str]:
    """Keep the overview focused on the reason and preserve diagnostics in the detail view."""
    head = reason.partition(WORKER_OUTPUT_SEP)[0].strip()
    if "owner admission settled interrupted" in head.casefold():
        head = "The worker was interrupted."
    elif exit_status := _WORKER_EXIT.match(head):
        head = f"The worker exited with code {exit_status[1]}."
    if publication := _PUBLICATION_TITLE.fullmatch(title):
        title = f"Publish · {publication[1][:8]}"
        prefix = rf"^Publication {publication[1]}(?: rev(?:ision)? [0-9]+)? (?:could not be delivered:\s*|is )?"
        head = re.sub(prefix, "", head, count=1, flags=re.IGNORECASE)
        if head.startswith(("a ", "an ", "the ")):
            head = head[:1].upper() + head[1:]
    summary = _chat_text(head, 500) or "See task details for the blocker reason."
    return _chat_text(title, 100), shorten(summary, width=120, placeholder="…")


def _task_item(conn: sqlite3.Connection, board: dict, task: kanban_db.Task) -> AttentionItem:
    slug = board["slug"]
    event = kanban_db.latest_block_event(conn, task.id)
    reason = _block_reason(event, task)
    label, summary = _blocker_overview(task.title, reason)
    if event is not None and event["kind"] == "gave_up":
        # OMA stopped retrying: its own plain sentence beats the last run's error text.
        payload = json.loads(event["payload"] or "{}")
        plain = payload.get("summary") if isinstance(payload, dict) else None
        if isinstance(plain, str) and plain.strip():
            summary = shorten(_chat_text(plain, 500), width=120, placeholder="…")
    return AttentionItem(
        (slug, task.id, event["id"] if event else 0),
        f"{_chat_text(task.title, 100) or task.id} ({slug})",
        blocked_task_path(slug, task.id),
        _chat_text(reason, 160),
        board_name=_chat_text(board.get("name"), 80) or slug,
        list_label=label or task.id,
        list_reason=summary,
        needs_input=task.block_kind == "needs_input",
    )


def read_blocker(home: Path, board: str, task_id: str, page: int) -> tuple[int, str]:
    """Read a blocked task and one page of comments in the same snapshot."""
    with bind_profile_scope(home, hydrate_secrets=False):
        if not kanban_db.board_exists(board) or kanban_db.read_board_metadata(board).get("archived"):
            raise WorkspaceError(404, "Kanban board not found.")
        path = kanban_db.kanban_db_path(board=board)
        if path.is_symlink() or kanban_db.board_dir(board).is_symlink() or not path.is_file():
            raise WorkspaceError(404, "Kanban board not found.")
        with closing(connect_tracked(path.as_uri() + "?mode=ro", uri=True, timeout=0.25, tracking_path=path)) as conn:
            conn.row_factory = sqlite3.Row
            conn.execute("BEGIN")
            task = kanban_db.get_task(conn, task_id)
            if task is None or task.status != "blocked":
                raise WorkspaceError(409, "This task is no longer blocked.")
            event = kanban_db.latest_block_event(conn, task_id)
            reason = _block_reason(event, task)
            size = 5
            comments = conn.execute(
                """SELECT author, body FROM task_comments WHERE task_id = ?
                   ORDER BY id DESC LIMIT ? OFFSET ?""",
                (task_id, size + 1, (page - 1) * size),
            ).fetchall()
    ref = f"{board}/{task_id}"
    lines = [f"Blocked task · {ref}", detail_text(task.title),
             f"Assigned to: {detail_text(task.assignee or 'Unassigned')}", f"Blocker: {detail_text(reason)}"]
    if task.body:
        lines.extend(("", "Task description", detail_text(task.body)))
    if task.user_summary or task.result:
        lines.extend(("", "Latest update", detail_text(task.user_summary or task.result)))
    lines.extend(("", f"Comments · page {page}"))
    lines.extend(f"{detail_text(row['author'])}\n{detail_text(row['body'])}" for row in comments[:size])
    if not comments:
        lines.append("No comments on this page.")
    if len(comments) > size:
        lines.append(f"Older comments · /blockers show {ref} {page + 1}")
    if page > 1:
        lines.append(f"Newer comments · /blockers show {ref} {page - 1}")
    return (event["id"] if event else 0), "\n".join(lines)


def show_blocker(home: Path, args: list[str]) -> str:
    page = args[2] if len(args) == 3 else "1"
    if (len(args) not in (2, 3) or not (ref := _TASK_REF.fullmatch(args[1]))
            or not re.fullmatch(r"[1-9][0-9]{0,5}", page)):
        return "Use /blockers show <board/task> [page]."
    return read_blocker(home, *ref.groups(), int(page))[1]


def _onboarding_attention(home: Path) -> list[AttentionItem]:
    from hermes_cli.oma_workspace.onboarding import RESEARCH, onboarding_progress, revision_keys

    progress = onboarding_progress(home)
    if progress["confirmed"]:
        return []
    done = {card["key"]: card["completedAt"] for card in progress["cards"] if card["status"] == "done"}
    revisions = revision_keys(progress["cards"])
    # A plan revision in progress replaces the plan under review; alert again once it is done.
    if not all(key in done for key in (*RESEARCH, *revisions)):
        return []
    revision = max(int(done[key] or 0) for key in (*RESEARCH, *revisions))
    return [AttentionItem(
        ("onboarding", "confirm-plan", revision),
        "Your onboarding plan is ready for review.",
        "/onboarding/progress",
        "Confirm the plan in OMA when you’re ready.",
    )]


def read_attention(home: Path, kind: WorkspaceAlertKind, *, for_notification: bool = False) -> tuple[list[AttentionItem], bool]:
    """Return open items and whether any backing campaign or board was unavailable."""
    items = []
    partial = False
    with bind_profile_scope(home, hydrate_secrets=False):
        if kind == "incident":
            from hermes_cli.oma_maintenance import read_open_incident_alerts

            return [
                AttentionItem(("host", incident.id, incident.block_event_id), _chat_text(incident.target, 100),
                              "/incidents?" + urlencode({"incident": incident.id}) + "#incident-detail",
                              _chat_text(incident.reason.replace("_", " ").capitalize(), 120),
                              operator_handoff=incident.operator_handoff)
                for incident in read_open_incident_alerts()
            ], False
        if kind == "input":
            try:
                return _onboarding_attention(home), False
            except WorkspaceError:
                return [], True
        if kind in ("approval", "launch"):
            campaigns = _campaigns_dir(home)
            sources = sorted(campaigns.iterdir()) if campaigns.is_dir() else []
            reader = _pending_approvals if kind == "approval" else _launch_pages
            read = lambda directory: reader(home, directory)
        else:
            sources = kanban_db.list_boards(include_archived=False)
            read = lambda board: _blocked_tasks(board, for_notification=for_notification)
        for source in sources:
            try:
                items.extend(read(source))
            except PublicationError as exc:
                partial |= exc.status != 404
            except (OSError, sqlite3.Error, ValueError):
                partial = True
    return items, partial
