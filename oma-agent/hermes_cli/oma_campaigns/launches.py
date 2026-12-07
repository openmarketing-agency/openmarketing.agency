"""The product launches of a campaign and the launch pages OMA keeps for the person.

A launch page is kept twice: on the publication's result once the launch is live (or once the
publisher recorded a browser launch), and in the directory ledger as soon as an API board
scheduled it. Either is the link the person gets.
"""

import json
from pathlib import Path
from urllib.parse import urlsplit

from . import directory_ledger
from .launch_catalog import LAUNCH_KIND, get_launch
from .publications import _SELECT, _campaign
from .storage import connect_campaign_data

_WAITING = {"draft": "drafting", "pending_approval": "waiting for your approval", "approved": "approved",
            "publishing": "launching"}


def _https(value: object) -> str | None:
    if not isinstance(value, str) or len(value) > 2048 or any(char.isspace() for char in value):
        return None
    try:
        parsed = urlsplit(value)
    except ValueError:
        return None
    return value if parsed.scheme == "https" and parsed.hostname and not parsed.username and not parsed.password else None


def _state(status: str, attempt: dict | None, result: dict | None) -> str:
    if status == "published":
        # An API board confirmed the launch is live; a browser launch is recorded once it is on the board.
        return "live" if attempt and attempt.get("state") == "live" else "launched"
    if status == "failed":
        if isinstance(result, dict) and result.get("next_step") == "already_listed":
            return "already launched"
        return "needs you" if isinstance(result, dict) and result.get("next_step") else "stopped"
    if attempt and attempt.get("state") == "queued":
        return "scheduled"
    if attempt and attempt.get("state") == "blocked":
        return "needs you"
    return _WAITING.get(status, status)


def campaign_launches(home: Path, campaign_id: str) -> list[dict]:
    """Every launch in the campaign: board, state, launch day and the launch page once there is one."""
    directory, _config = _campaign(home, campaign_id)
    with connect_campaign_data(directory) as conn:
        rows = conn.execute(_SELECT + " ORDER BY p.seq").fetchall() if conn else []
    launches = []
    for row in rows:
        draft = json.loads(row["draft"])
        if draft.get("kind") != LAUNCH_KIND:
            continue
        launches.append((row, draft))
    attempts = directory_ledger.for_publications(home, [row["id"] for row, _ in launches], campaign_id=campaign_id)
    records = []
    for row, draft in launches:
        result = json.loads(row["result"]) if row["result"] else None
        attempt = attempts.get(row["id"])
        url = _https((result or {}).get("url")) or _https((attempt or {}).get("listing_url"))
        if (result or {}).get("next_step") == "already_listed" and not url:
            error = str(result.get("error", ""))
            url = next((_https(word.rstrip(".,")) for word in error.split() if word.startswith("https://")), None)
        entry = get_launch(draft.get("platform", "")) or {}
        records.append({
            "publication_id": row["id"], "platform": draft.get("platform"), "board": entry.get("name", draft.get("platform")),
            "product": (draft.get("content") or {}).get("title"), "product_url": (draft.get("target") or {}).get("url"),
            "state": _state(row["status"], attempt, result), "launch_date": (attempt or {}).get("launch_date"),
            "launch_url": url,
            **({"blocker": result["error"]} if isinstance(result, dict) and result.get("error")
               and result.get("next_step") != "already_listed" else {}),
        })
    return records


def live_launches(home: Path, campaign_id: str) -> list[dict]:
    """Launches with a launch page the person has not necessarily seen yet: live or launched on the board."""
    return [record for record in campaign_launches(home, campaign_id)
            if record["launch_url"] and record["state"] in {"live", "launched"}]
