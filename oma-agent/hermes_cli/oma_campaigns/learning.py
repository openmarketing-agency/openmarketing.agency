"""Let a campaign's team lead learn from what happens and adapt the goals and plan.

There is no review schedule. Every card OMA queues for the orchestrator (a teammate's finished work, a blocked
card, changed tools, and new results) ends with ``LEARN_STEP``, so each run records what it taught in the
campaign's ``learnings.md`` and revises the goals or plan with ``plan-save`` when the evidence says so.
``plan-save`` keeps what each revision replaced, and why, in ``plan_changes.json`` for the Console.

New measurements reach the team lead through ``note_new_results``: the first save that covers a newer day than
the last results card queues one "Learn from new results" card, or joins one that hasn't started.
"""

from datetime import UTC, datetime
import json
import logging
from pathlib import Path
import sqlite3

from agent.runtime_scope import bind_profile_scope
from hermes_cli import kanban_db
from hermes_cli.kanban_db_connect import connect_closing
from hermes_cli.oma_campaigns.source import _member, read_mapping
from hermes_cli.oma_campaigns.storage import connect_campaign_data
from utils import atomic_write_text

logger = logging.getLogger(__name__)

LEARNINGS_FILE = "learnings.md"
CHANGES_FILE = "plan_changes.json"
RESULTS_AUTHOR = "oma-new-results"
PUBLICATIONS_SOURCE = "oma-publications"
CLI = "hermes --run-module hermes_cli.oma_campaigns"
_KEPT_CHANGES = 20
# Under the workspace's 256 KiB read limit, so the Console can always show the history.
_MAX_CHANGES_BYTES = 200 * 1024
_MAX_LEARNINGS = 64 * 1024
_WATERMARK = "CREATE TABLE IF NOT EXISTS analytics_learning (id INTEGER PRIMARY KEY CHECK (id = 1), through TEXT NOT NULL)"

LEARN_STEP = (
    "Before you finish, load `references/learn-and-adapt.md` with `skill_view` in `oma-campaigns` and follow it: "
    "write down what this taught you about the campaign, and when the evidence says the goals or the plan should "
    "change, change them with `plan-save`."
)


def learnings(directory: Path) -> str:
    # Replace undecodable bytes rather than fail: the team lead reads this before every plan-save.
    try:
        return _member(directory, LEARNINGS_FILE).read_text(encoding="utf-8-sig", errors="replace")[:_MAX_LEARNINGS]
    except FileNotFoundError:
        return ""


def plan_changes(directory: Path) -> list[dict]:
    """The team lead's revisions, newest first: when, why, and the goals and plans each one replaced."""
    path = _member(directory, CHANGES_FILE)
    try:
        changes = json.loads(path.read_text(encoding="utf-8-sig"))
    except FileNotFoundError:
        return []
    except ValueError:
        # Invalid JSON or not UTF-8. An unreadable history must not stop plan-tools and plan-save, which every
        # orchestrator card runs; the next recorded change replaces the file.
        logger.warning("Ignoring unreadable campaign plan history %s", path)
        return []
    return [change for change in changes if isinstance(change, dict)] if isinstance(changes, list) else []


def record_plan_change(directory: Path, reason: str, previous: dict) -> None:
    entry = {"at": datetime.now(UTC).isoformat(timespec="seconds"), "reason": reason,
             "goals": previous.get("goals", []), "plans": previous.get("plans", [])}
    kept = [entry, *plan_changes(directory)][:_KEPT_CHANGES]
    text = json.dumps(kept, ensure_ascii=False, indent=2) + "\n"
    while len(text.encode()) > _MAX_CHANGES_BYTES and len(kept) > 1:
        kept.pop()
        text = json.dumps(kept, ensure_ascii=False, indent=2) + "\n"
    atomic_write_text(_member(directory, CHANGES_FILE), text)


def _results_body(campaign_id: str, through: str) -> str:
    return " ".join([
        f"New results were saved for this campaign; the latest measured period ends {through}.",
        f"Read them with `{CLI} analytics-read {campaign_id}` (narrow with `--source`, `--metric`, `--start` and "
        "`--end`) and compare equivalent periods, not a partial day with a full one.",
        LEARN_STEP,
        "Then queue only the work the goals and plan, as they now stand, make due and that open cards don't "
        "already cover. Complete this card with what you learned and what you changed, or why nothing changed.",
    ])


def _queue_results_card(conn: sqlite3.Connection, campaign: dict, through: str) -> None:
    orchestrator, board = campaign["orchestrator"], campaign["kanban_board"]
    waiting = next((task for task in kanban_db.list_tasks(conn, assignee=orchestrator)
                    if task.created_by == RESULTS_AUTHOR and task.status in ("todo", "ready")), None)
    if waiting is not None:
        # It reads the saved results when it starts, so newer ones need no second card.
        kanban_db.add_comment(conn, waiting.id, RESULTS_AUTHOR,
                              f"Newer results arrived before this card started; the latest period now ends {through}.")
        return
    kanban_db.create_task(
        conn, board=board, assignee=orchestrator, created_by=RESULTS_AUTHOR, workspace_kind="scratch",
        title="Learn from new results", body=_results_body(campaign["id"], through),
        user_summary="Check what the latest results say and adapt the campaign's goals and plan.",
        idempotency_key=f"{RESULTS_AUTHOR}:{campaign['id']}:{through}")


def note_new_results(home: Path, campaign_id: str, directory: Path, rows: list[dict]) -> None:
    """Wake the team lead once per newer day of results; OMA's own publication counts don't count."""
    if all(row["source"] == PUBLICATIONS_SOURCE for row in rows):
        return
    campaign = read_mapping(_member(directory, "config.yaml"))
    orchestrator, board = campaign.get("orchestrator"), campaign.get("kanban_board")
    if (campaign.get("installation_state") != "installed" or campaign.get("lifecycle_state") != "resumed"
            or not isinstance(board, str) or orchestrator not in (campaign.get("agents") or [])):
        return
    with connect_campaign_data(directory, write=True) as data:
        data.execute(_WATERMARK)
        through = data.execute(
            "SELECT MAX(substr(period_end, 1, 10)) FROM analytics_observations WHERE source != ?",
            (PUBLICATIONS_SOURCE,)).fetchone()[0]
        seen = data.execute("SELECT through FROM analytics_learning WHERE id = 1").fetchone()
        if through is None or (seen is not None and through <= seen[0]):
            return
        try:
            with bind_profile_scope(home, hydrate_secrets=False), connect_closing(board=board) as conn:
                _queue_results_card(conn, campaign, through)
        except sqlite3.Error as error:
            # The results stay saved; the watermark stays put, so the next save asks again.
            logger.warning("Could not queue the results card for campaign %s: %s", campaign_id, error)
            return
        data.execute("INSERT OR REPLACE INTO analytics_learning VALUES (1, ?)", (through,))
