"""Keep a campaign's plan in step with its tools.

The campaign records the tools ({id: source}) its plan was last reviewed against. A resume after they
change queues one review card for the orchestrator; ``plan-tools`` and ``plan-save`` are its read and write.
"""

from datetime import UTC, datetime
from hashlib import sha256
import json
from pathlib import Path

from agent.runtime_scope import bind_profile_scope
from hermes_cli import kanban_db
from hermes_cli.config import atomic_config_replace
from hermes_cli.kanban_db_connect import connect_closing
from hermes_cli.oma_campaigns.connection_state import PLAN_TOOLS, PLAN_TOOLS_AT, effective_sources, plan_review_fields
from hermes_cli.oma_campaigns.install import _campaign_config_path, _campaigns_dir, _install_lock
from hermes_cli.oma_campaigns.integrations import integration_catalog
from hermes_cli.oma_campaigns.plan_flow_card import ask_for_flow
from hermes_cli.oma_campaigns.schema import retired_flow, retired_flow_field, validate_record
from hermes_cli.oma_campaigns.source import read_mapping

AUTHOR = "oma-plan-tools"
CLI = "hermes --run-module hermes_cli.oma_campaigns"
_CLOSED = {"done", "archived"}
_MAX_STEPS, _MAX_STEP = 32, 2000


def _digest(value: object) -> str:
    return sha256(json.dumps(value, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def tool_changes(campaign: dict) -> dict:
    """What changed between the reviewed tools and the selected ones."""
    before, now = campaign.get(PLAN_TOOLS) or {}, effective_sources(campaign)
    return {
        "added": sorted(now.keys() - before.keys()),
        "removed": sorted(before.keys() - now.keys()),
        "source_changed": sorted(key for key in now.keys() & before.keys() if now[key] != before[key]),
    }


def _describe(changes: dict) -> str:
    names = integration_catalog()
    label = {"added": "Added", "removed": "Removed", "source_changed": "Connection source changed"}
    return "\n".join(f"- {label[kind]}: {', '.join(names.get(key, {}).get('name', key) for key in keys)}"
                     for kind, keys in changes.items() if keys)


def _card_body(changes: dict) -> str:
    return "\n".join([
        "The campaign's tools changed since its plan was last reviewed:",
        _describe(changes),
        "",
        "Bring the plan in line with the tools the campaign has now:",
        f"1. Run `{CLI} plan-tools` to read the current tools, what changed, the plan and its revision. "
        "Use that output, not the list above, if they differ.",
        "2. Check with your own tools which of them you can actually use. A tool with no source isn't connected yet.",
        "3. Rewrite only the plan steps a changed tool affects: use a newly added tool where it serves the step, "
        "and move a step that relied on a removed or unusable tool to a native fallback, or drop it. Leave the "
        "other steps as they are.",
        "4. Don't edit the goals. If a goal can no longer be reached or measured with these tools, propose the "
        "change on one Blocked card (`kanban_block` with `needs_input`) for a person to decide.",
        "5. Move open cards that rely on a removed tool to the fallback, or close them with the reason.",
        f"6. Write `{{\"plans\": [...], \"flow\": {{...}}}}` with the full revised plan and its rewritten flow "
        "(or `{}` if both already fit) to a file, then "
        f"run `{CLI} plan-save --reviewed <tools_digest> --revision <plans_revision> < <file>` with the values "
        "from plan-tools. If it says the tools or the plan changed, run plan-tools again and redo the review.",
        "Reply with the steps you changed and why.",
    ])


def on_resume(home: Path, campaign: dict, board: str) -> dict:
    """Return the record to save on resume; queue one review card when the tools changed since the last review.

    A campaign without a review record is baselined at its current tools, without a card.
    """
    if PLAN_TOOLS not in campaign:
        return {**campaign, **plan_review_fields(campaign, datetime.now(UTC))}
    changes = tool_changes(campaign)
    if not any(changes.values()):
        return campaign
    orchestrator = campaign["orchestrator"]
    with bind_profile_scope(home, hydrate_secrets=False), connect_closing(board=board) as conn:
        # The open card reads the current tools when it runs, so a later change needs no second card.
        if not any(task.created_by == AUTHOR and task.status not in _CLOSED
                   for task in kanban_db.list_tasks(conn, assignee=orchestrator)):
            kanban_db.create_task(
                conn, board=board, assignee=orchestrator, created_by=AUTHOR,
                title="Update the plan for the campaign's changed tools", body=_card_body(changes),
                user_summary="Revise the campaign plan to use the tools it has now.", workspace_kind="scratch",
                idempotency_key=f"{AUTHOR}:{campaign['id']}:{_digest(effective_sources(campaign))}")
    return campaign


def _campaign(home: Path, campaign_id: str) -> tuple[Path, dict]:
    path = _campaign_config_path(_campaigns_dir(home), campaign_id)
    config = read_mapping(path)
    validate_record("campaign", config, path)
    return path, config


def plan_tools(home: Path, campaign_id: str) -> dict:
    _, config = _campaign(home, campaign_id)
    names = integration_catalog()
    sources = effective_sources(config)
    return {
        "campaign_id": campaign_id,
        "tools": [{"id": key, "name": names.get(key, {}).get("name", key), "source": source}
                  for key, source in sources.items()],
        "tools_digest": _digest(sources),
        "reviewed_at": config.get(PLAN_TOOLS_AT),
        "changes": tool_changes(config) if PLAN_TOOLS in config else None,
        "goals": config.get("goals", []),
        "plans": config.get("plans", []),
        "plans_revision": _digest(config.get("plans", [])),
        "flow": None if retired_flow(config.get("flow")) else config.get("flow"),
    }


def _revised(payload: object) -> tuple[list[str] | None, dict | None]:
    if not isinstance(payload, dict) or set(payload) - {"plans", "flow"}:
        raise ValueError('Supply {"plans": [...], "flow": {...}} with the full revised plan and its flow, or {} if it already fits.')
    plans = payload.get("plans")
    if plans is not None and not (
        isinstance(plans, list) and len(plans) <= _MAX_STEPS
        and all(isinstance(step, str) and step.strip() and len(step) <= _MAX_STEP for step in plans)
    ):
        raise ValueError(f"plans must be a list of at most {_MAX_STEPS} non-empty steps of up to {_MAX_STEP} characters.")
    flow = payload.get("flow")
    if flow is not None and not isinstance(flow, dict):
        raise ValueError("flow must be an object; see the plan flow format in the oma-campaigns skill.")
    if (field := retired_flow_field(flow)) is not None:
        raise ValueError(f"invalid OMA campaign {field} (additionalProperties): a flow has no phases; it is a few "
                         "`steps` (the campaign's main loop), each with a title, one line of text, an agent and a "
                         "tool or glyph, then the one-sentence goal.")
    return plans, flow


def save_plan(home: Path, campaign_id: str, reviewed: str, revision: str, payload: object) -> dict:
    """Save the reviewed plan and its flow, and mark it reviewed against the tools read by ``plan-tools``.

    A plan whose steps change without a new flow loses its old flow, which no longer summarises it.
    """
    plans, flow = _revised(payload)
    path = _campaign_config_path(_campaigns_dir(home), campaign_id)
    with _install_lock(path):
        _, config = _campaign(home, campaign_id)
        if _digest(effective_sources(config)) != reviewed:
            raise ValueError("The campaign's tools changed since plan-tools. Run plan-tools again and redo the review.")
        if _digest(config.get("plans", [])) != revision:
            raise ValueError("The plan changed since plan-tools. Run plan-tools again and redo the review.")
        updated = {**config, **({"plans": plans} if plans is not None else {}),
                   **({"flow": flow} if flow is not None else {}), **plan_review_fields(config, datetime.now(UTC))}
        if flow is None and plans is not None and plans != config.get("plans"):
            updated.pop("flow", None)
        validate_record("campaign", updated, path)
        # Replace, not merge: tools dropped since the last review leave the reviewed mapping.
        atomic_config_replace(path, updated)
    board = updated.get("kanban_board")
    if "flow" in config and "flow" not in updated and updated.get("installation_state") == "installed" and board:
        ask_for_flow(home, updated, board)
    return {"campaign_id": campaign_id, "plans_saved": plans is not None, "flow_saved": flow is not None,
            "flow_cleared": "flow" in config and "flow" not in updated, "reviewed_at": updated[PLAN_TOOLS_AT]}
