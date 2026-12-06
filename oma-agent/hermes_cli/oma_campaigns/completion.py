"""Turn a campaign member's completed task into an internal orchestrator handoff."""

from pathlib import Path
import sqlite3

from hermes_constants import get_default_hermes_root
from hermes_cli import kanban_db
from hermes_cli.kanban_db_connect import _main_db_file
from hermes_cli.oma_campaigns.source import campaign_role_id, checked_id, read_mapping

_REVIEW_AUTHOR = "oma-completion-review"


def queue_completion_review(conn: sqlite3.Connection, task_id: str) -> None:
    """Called inside the completion transaction; the result and review commit together."""
    filename = _main_db_file(conn)
    if not filename:
        return
    path = Path(filename)
    board = path.parent.name
    if (not board.startswith("campaign-") or path.name != "kanban.db"
            or path.parent.parent != kanban_db.boards_root().resolve()):
        return

    task = kanban_db.get_task(conn, task_id)
    if not task or not task.assignee or task.created_by == _REVIEW_AUTHOR:
        return
    try:
        campaign_id = checked_id(board.removeprefix("campaign-"))
        config = get_default_hermes_root().resolve() / "oma" / "campaigns" / campaign_id / "config.yaml"
        if config.resolve() != config:
            return
        record = read_mapping(config)
    except (OSError, ValueError):
        return
    orchestrator = campaign_role_id(campaign_id, "orchestrator")
    roster = record.get("agents")
    if (record.get("id") != campaign_id or record.get("installation_state") != "installed"
            or record.get("kanban_board", board) != board or record.get("orchestrator") != orchestrator
            or not isinstance(roster, list) or orchestrator not in roster
            or task.assignee == orchestrator or task.assignee not in roster):
        return

    kanban_db.create_task(
        conn, title=f"Review completed task {task_id}",
        user_summary="Check the campaign agent’s completed work and record the outcome.",
        body=(f"Review the result on {task_id}. Check the original requirements against the handoff and available "
              "evidence. Record what you verified, any gaps, and the next action if needed. Do not repeat the work, "
              "approve a publication, or make live changes as part of this review."),
        assignee=orchestrator, created_by=_REVIEW_AUTHOR, workspace_kind="scratch",
        parents=(task_id,), inherit_parent_notifications=False,
    )
