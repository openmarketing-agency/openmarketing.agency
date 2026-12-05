"""Normalize Kanban reads for the Workspace and campaign progress views."""

from agent.redact import redact_credential_shapes


def progress_text(value, limit):
    return value.strip()[:limit] if isinstance(value, str) else ""


def progress_content(value, limit):
    if not value or not isinstance(value, str):
        return ""
    return redact_credential_shapes(value, force=True, redact_url_credentials=True).strip()[:limit]


def progress_timestamp(value):
    return value if type(value) is int and 0 < value < 253402300800 else None


def progress_task(task):
    return {
        "id": task["id"], "title": progress_content(task.get("title"), 240),
        "status": progress_text(task.get("status"), 40), "assignee": progress_text(task.get("assignee"), 100),
        "createdAt": progress_timestamp(task.get("created_at")),
        "startedAt": progress_timestamp(task.get("current_run_started_at")) or progress_timestamp(task.get("started_at")),
        "completedAt": progress_timestamp(task.get("completed_at")),
        "summary": progress_content(task.get("latest_summary"), 400),
        "userSummary": progress_content(task.get("user_summary"), 400) or None,
        "failure": progress_content(task.get("last_failure_error"), 500),
    }
