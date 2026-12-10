"""A blocked task as the Console shows it, and the answer a person gives to continue it.

``kanban_block(kind="needs_input", options=[...])`` keeps the answers it offers on its ``blocked`` event.
A person either picks one (``choose``: the comment ``Chose: "<label>"``) or writes their own instructions
(``answer``: their text as the comment). The resumed worker reads comments in its context. The comment and
the unblock share one transaction, so a refused unblock leaves no answer behind.
"""

import json

from hermes_cli import kanban_db

from .errors import WorkspaceError
from .kanban_projection import progress_content

_AUTHOR_LIMIT = 254
_ANSWER_LIMIT = 4000
_ANSWER_ACTIONS = {"choose": "option", "answer": "body"}


def blocker(task: dict, result: dict) -> dict:
    """``blockReason`` and ``block`` (the open blocker's event, when it started and the offered answers) for a dashboard
    task read."""
    if task.get("status") != "blocked":
        return {"blockReason": "", "block": None}
    event_id, options, at = result.get("block_event_id"), result.get("block_options"), result.get("block_at")
    block = {"event": event_id, "at": at if type(at) is int and at > 0 else None,
             "options": [progress_content(item, 80) for item in options if isinstance(item, str)]
             if isinstance(options, list) else []} if type(event_id) is int else None
    return {"blockReason": task_block_reason(task, result), "block": block}


def task_block_reason(task: dict, result: dict) -> str:
    if task.get("status") != "blocked":
        return ""
    if "block_reason" in result:
        return progress_content(result["block_reason"], 1000)
    events = result.get("events")
    for event in reversed(events if isinstance(events, list) else []):
        payload = event.get("payload") if isinstance(event, dict) and event.get("kind") == "blocked" else None
        if isinstance(payload, dict):
            return progress_content(payload.get("reason"), 1000)
    return ""


def block_options(event) -> list[str]:
    """The answers the task's open blocker offers; none once it was unblocked or gave up."""
    if event is None or event["kind"] != "blocked":
        return []
    try:
        payload = json.loads(event["payload"] or "{}")
    except ValueError:
        return []
    options = payload.get("options") if isinstance(payload, dict) else None
    return [item for item in options if isinstance(item, str)] if isinstance(options, list) else []


def _answer_text(request: dict, event) -> str:
    """The comment that carries the person's answer, from a picked option or their own instructions."""
    if request["action"] == "answer":
        body = request["body"].strip() if isinstance(request["body"], str) else ""
        if not 0 < len(body) <= _ANSWER_LIMIT:
            raise WorkspaceError(422, "Write instructions of 1–4,000 characters.")
        return body
    option, options = request["option"], block_options(event)
    if type(option) is not int or not 0 <= option < len(options):
        raise WorkspaceError(422, "Choose one of the answers the task offers.")
    return f'Chose: "{options[option]}"'


def answer_blocked_task(conn, task_id: str, request: dict) -> dict:
    """Record a person's answer and continue the task, or change nothing."""
    field = _ANSWER_ACTIONS.get(str(request.get("action")))
    raw_author, event_id = request.get("author"), request.get("blockEvent")
    author = raw_author.strip() if isinstance(raw_author, str) else ""
    if field is None or set(request) != {"action", "author", field, "blockEvent"} \
            or not 0 < len(author) <= _AUTHOR_LIMIT or type(event_id) is not int:
        raise WorkspaceError(422, "Invalid task update.")
    with kanban_db.write_txn(conn):
        task = kanban_db.get_task(conn, task_id)
        if task is None or task.status == "archived":
            raise WorkspaceError(404, "Task not found on this board.")
        event = kanban_db.latest_block_event(conn, task_id)
        if task.status != "blocked" or (event["id"] if event else 0) != event_id:
            raise WorkspaceError(409, "This task isn't waiting on that question anymore. Refresh to see where it stands.")
        answer = _answer_text(request, event)
        kanban_db.add_comment(conn, task_id, author, answer)
        if not kanban_db.unblock_task(conn, task_id, expected_block_event_id=event_id):
            raise WorkspaceError(409, "OMA couldn't continue this task. Its campaign may be paused.")
        resumed = kanban_db.get_task(conn, task_id)
        return {"status": resumed.status if resumed else "", "answer": answer}
