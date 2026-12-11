"""A campaign plan's short flow and the team lead's revisions, as the workspace serves and edits them.

The team lead writes the flow next to the plan (format: the oma-campaigns skill's `references/plan-flow.md`, checked
by the campaign schema); the Console draws it on the Plan tab, with what the team lead learned and the goals and
plans each of its revisions replaced (``oma_campaigns.learning``).
"""

import json
import sqlite3

from hermes_cli import kanban_db
from hermes_cli.kanban_db_connect import connect_closing
from hermes_cli.oma_campaigns.learning import CHANGES_FILE, LEARNINGS_FILE
from hermes_cli.oma_campaigns.plan_flow_card import queue_flow_card

from .errors import WorkspaceError
from .paths import read_file


def _text(directory, name: str) -> str | None:
    try:
        return read_file(directory, name)[0].decode("utf-8-sig")
    except (FileNotFoundError, WorkspaceError, UnicodeDecodeError):
        # Missing, oversized or unreadable: the Plan tab shows the plan without it.
        return None


def _changes(directory) -> list[dict]:
    try:
        changes = json.loads(_text(directory, CHANGES_FILE) or "[]")
    except ValueError:
        return []
    return [{"at": change["at"], "reason": change["reason"], "goals": change["goals"], "plans": change["plans"]}
            for change in changes if isinstance(change, dict) and isinstance(change.get("at"), str)
            and isinstance(change.get("reason"), str) and isinstance(change.get("goals"), list)
            and isinstance(change.get("plans"), list)] if isinstance(changes, list) else []


def projection(data: dict, directory) -> dict:
    """The saved flow, the team lead's learnings and its plan revisions for the Console, when the campaign has them."""
    flow = data.get("flow")
    learnings = _text(directory, LEARNINGS_FILE)
    return {**({"flow": flow} if isinstance(flow, dict) else {}),
            **({"learnings": learnings} if learnings and learnings.strip() else {}),
            "planChanges": _changes(directory)}


def drop_if_outgrown(document, plan: dict) -> None:
    """Drop the flow once a person rewrites the goals or plans it summarises, and ask the team lead for a new one."""
    if not any(document.get(key) != plan[key] for key in ("goals", "plans")):
        return
    document.pop("flow", None)
    board = document.get("kanban_board")
    if document.get("installation_state") != "installed" or not isinstance(board, str) or not kanban_db.board_exists(board):
        return
    try:
        with connect_closing(board=board) as conn:
            queue_flow_card(conn, {**document, **plan}, board)
    except sqlite3.Error:
        # The plan edit still saves; the campaign's next completed task asks for the flow instead.
        pass
