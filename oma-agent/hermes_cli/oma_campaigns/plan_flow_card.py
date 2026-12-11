"""Ask the team lead for a campaign's plan flow whenever its plan has none.

The Console animates the flow on the Plan tab. Code can't shorten long plan text into a few cards, so OMA queues one
card for the orchestrator instead; it writes the flow and saves it with ``plan-save``, which checks the format.
Triggers: a resume, any member's completed task (which reaches campaigns already running), and new goals or plans
saved without a flow, by ``plan-save`` or by a person in the Console, which drop the old one.
"""

from hashlib import sha256
import json
from pathlib import Path
import sqlite3

from agent.runtime_scope import bind_profile_scope
from hermes_cli import kanban_db
from hermes_cli.kanban_db_connect import connect_closing
from hermes_cli.oma_campaigns.schema import retired_flow

AUTHOR = "oma-plan-flow"
CLI = "hermes --run-module hermes_cli.oma_campaigns"
_CLOSED = {"done", "archived"}

# Part of the card's key: a flow in an earlier format gets one new card, even for a plan already asked about.
FORMAT = "loop"

_BODY = "\n".join([
    "The campaign's Plan tab animates what the campaign does, so a person understands it at a glance without "
    "reading the long plan text. This campaign has no flow in the current format for its plan yet.",
    "",
    "1. Load `references/plan-flow.md` with `skill_view` in `oma-campaigns` and follow it.",
    f"2. Run `{CLI} plan-tools` to read the goals, the plan, its flow, the tools and the revision values. If it "
    "already shows a flow for this plan, close this card.",
    "3. Write what the campaign does as its main loop, not the plan in detail: usually four to six cards in the "
    "order the work happens. Each card is a two- or three-word title, one plain line on what that step does, its "
    "agent (the role part of the agent id, or `you` for a person's step), the campaign tool that does it or a step "
    "icon, how often it happens, what it hands to the next card, and the plan items it stands for. Add the loop "
    "label if the work repeats, then the goal in one short sentence. No phases; add nothing the plan doesn't say.",
    f"4. Write `{{\"flow\": {{...}}}}` to a file and run `{CLI} plan-save --reviewed <tools_digest> --revision "
    "<plans_revision> < <file>`. If it refuses the flow, fix the field it names and save again; if it says the "
    "plan changed, run plan-tools again.",
    "Don't change the goals or plan steps on this card. Reply with the card titles.",
])


def _digest(value: object) -> str:
    return sha256(json.dumps(value, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def needs_flow(campaign: dict) -> bool:
    plans = campaign.get("plans")
    flow = campaign.get("flow")
    return isinstance(plans, list) and bool(plans) and (not isinstance(flow, dict) or retired_flow(flow))


def queue_flow_card(conn: sqlite3.Connection, campaign: dict, board: str) -> str | None:
    """Queue one card for the orchestrator to write the flow; never a second while one is open.

    The key follows the goals and plans, so a finished card that didn't save a flow isn't repeated for the same plan,
    and a changed plan gets a new card.
    """
    orchestrator = campaign.get("orchestrator")
    if not needs_flow(campaign) or not isinstance(orchestrator, str) or not orchestrator:
        return None
    if any(task.created_by == AUTHOR and task.status not in _CLOSED
           for task in kanban_db.list_tasks(conn, assignee=orchestrator)):
        return None
    return kanban_db.create_task(
        conn, board=board, assignee=orchestrator, created_by=AUTHOR,
        title="Write the plan flow for the Plan tab", body=_BODY,
        user_summary="Turn the campaign plan into the short flow its Plan tab shows.", workspace_kind="scratch",
        idempotency_key=f"{AUTHOR}:{FORMAT}:{campaign.get('id')}:{_digest([campaign.get('goals'), campaign.get('plans')])}")


def ask_for_flow(home: Path, campaign: dict, board: str) -> None:
    """Queue the card from outside a board transaction, such as a resume or a plan saved without a flow."""
    if needs_flow(campaign):
        with bind_profile_scope(home, hydrate_secrets=False), connect_closing(board=board) as conn:
            queue_flow_card(conn, campaign, board)
