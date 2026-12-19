"""What one campaign waits for from its owner: drafts to approve, steps the owner does by hand (a "you post" reply or
a profile change, approved and waiting for them) and cards that ask the owner something.

The chat reads this to answer "does the team need anything from me?" without opening the campaign's files.
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
import json
from pathlib import Path

from hermes_cli.oma_campaigns.install import _campaign_config_path, _campaigns_dir, installed
from hermes_cli.oma_campaigns.source import read_mapping

_PAGE = 50
# A step with no post-by time is late a day after it could start.
STEP_GRACE = timedelta(days=1)
# The chat retells each draft's stage to the owner, so it says in plain words that nothing has gone out yet.
WAITING_STAGE = "Waits for the owner's approval: it has not gone out yet."
PULL_REQUEST_STAGE = ("A change that waits for the owner's approval: OMA opens the pull request only once they approve "
                      "it, so no pull request exists yet.")


def _approvals(home: Path, campaign_id: str) -> list[dict]:
    from hermes_cli.oma_campaigns.publications import PULL_REQUEST_KIND, list_publications
    from hermes_cli.oma_workspace.links import approval_path, link

    items = list_publications(home, campaign_id, limit=_PAGE)["publications"]
    return [{"id": item["id"], "kind": item.get("kind"), "channel": item.get("channel") or item.get("platform"),
             **({"title": title} if (title := str((item.get("content") or {}).get("title") or "")[:140]) else {}),
             "stage": PULL_REQUEST_STAGE if item.get("kind") == PULL_REQUEST_KIND else WAITING_STAGE,
             "go_live": item.get("scheduled_at"), "text": str((item.get("content") or {}).get("text") or "")[:280],
             "url": link(approval_path(campaign_id, item["id"]), home)}
            for item in items if item.get("status") == "pending_approval"]


def _due_line(due: datetime, now: datetime) -> tuple[bool, str]:
    """Whether a step is late, and one plain line that says so."""
    if due > now:
        due = due.astimezone(UTC)
        return False, f"Do it by {due.day} {due:%b, %H:%M} UTC."
    days = (now - due).days
    late = "today" if days == 0 else "1 day ago" if days == 1 else f"{days} days ago"
    return True, f"Late: it was due {late}. Do it now, or skip it."


def _instant(value: object) -> datetime | None:
    try:
        at = datetime.fromisoformat(value) if isinstance(value, str) else None
    except ValueError:
        return None
    return at if at is None or at.tzinfo else at.replace(tzinfo=UTC)


def _due(item: dict) -> datetime | None:
    """When an approved step of the owner's is due: its post-by time, else a day after it could start (its release
    time or its approval, whichever is later)."""
    if post_by := _instant(item.get("post_by")):
        return post_by
    starts = [at for at in (_instant(item.get("scheduled_at")), _instant((item.get("approval") or {}).get("at"))) if at]
    return max(starts) + STEP_GRACE if starts else None


def your_steps(home: Path, campaign_id: str, now: datetime | None = None) -> list[dict]:
    """Approved steps only the owner can do, with whether each is late. OMA never does these itself, so a late one
    waits until the owner acts: it must say so where the owner looks."""
    from hermes_cli.oma_campaigns.publications import PROFILE_KIND, list_publications
    from hermes_cli.oma_workspace.links import approval_path, link

    now = now or datetime.now(UTC)
    out = []
    for item in list_publications(home, campaign_id, limit=_PAGE)["publications"]:
        if item.get("status") != "approved" or item.get("delivery") != "person":
            continue
        due = _due(item)
        late, line = _due_line(due, now) if due else (False, "")
        what = "profile change" if item.get("kind") == PROFILE_KIND else str(item.get("kind") or "post")
        out.append((due or now, {"id": item["id"], "channel": item.get("channel") or item.get("platform"), "what": what,
                    "due": due.astimezone(UTC).isoformat() if due else None, "late": late,
                    **({"note": line} if line else {}),
                    "text": str((item.get("content") or {}).get("text") or "")[:280],
                    "url": link(approval_path(campaign_id, item["id"]), home)}))
    # The late ones first, oldest due first.
    return [step for _due, step in sorted(out, key=lambda pair: (not pair[1]["late"], pair[0]))]


def _questions(home: Path, board: str) -> list[dict]:
    from hermes_cli import kanban_db
    from hermes_cli.kanban_db_connect import connect_closing
    from hermes_cli.oma_workspace.links import blocked_task_path, link

    out = []
    with connect_closing(board=board) as conn:
        for task in kanban_db.list_tasks(conn, status="blocked"):
            event = kanban_db.latest_block_event(conn, task.id)
            payload = json.loads(event["payload"] or "{}") if event and event["kind"] == "blocked" else {}
            if (payload.get("kind") or task.block_kind) == "dependency":
                continue  # waits on another card, not on the owner
            out.append({"id": task.id, "title": task.title, "question": payload.get("reason") or "",
                        "url": link(blocked_task_path(board, task.id), home)})
    return out


def app_login(home: Path, campaign: dict) -> dict | None:
    """The test account the owner still has to add or correct, with the page that takes it."""
    from hermes_cli.oma_campaigns.app_logins import status
    from hermes_cli.oma_workspace.links import campaign_path, link

    login = status(home, campaign)
    if login is None or login["state"] not in {"missing", "failed"}:
        return None
    return {**login, "form": link(campaign_path(campaign["id"], "settings") + "#app-sign-in", home)}


def waiting(home: Path, campaign_id: str) -> dict:
    if campaign_id not in {item["id"] for item in installed(home)}:
        return {"error": f"No installed campaign {campaign_id!r}."}
    campaign = read_mapping(_campaign_config_path(_campaigns_dir(home), campaign_id))
    board, login = campaign.get("kanban_board"), app_login(home, campaign)
    return {"campaign_id": campaign_id, "approvals": _approvals(home, campaign_id),
            "your_steps": your_steps(home, campaign_id),
            "questions": _questions(home, board) if board else [], **({"app_login": login} if login else {})}
