"""A campaign plan's short flow, as the workspace serves and edits it.

The team lead writes the flow next to the plan (format: the oma-campaigns skill's `references/plan-flow.md`, checked
by the campaign schema); the Console draws it on the Plan tab.
"""

import sqlite3

from hermes_cli import kanban_db
from hermes_cli.kanban_db_connect import connect_closing
from hermes_cli.oma_campaigns.plan_flow_card import queue_flow_card


def projection(data: dict) -> dict:
    """The saved flow for the Console, when the campaign has one."""
    flow = data.get("flow")
    return {"flow": flow} if isinstance(flow, dict) else {}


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
