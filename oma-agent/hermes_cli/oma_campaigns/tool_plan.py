"""Validate campaign task routes against authored roles and verified brand channels.

Suggested connectors describe how work could be done. Validation never connects or grants access to them.
"""

from dataclasses import dataclass
from pathlib import Path

from agent.skill_utils import parse_config_string_list
from hermes_cli.oma_campaigns.connection_state import IDENTIFIER, matches, validate_routing
from hermes_cli.oma_campaigns.integrations import canonical_integration_id, composio_integration_ids, integration_catalog
from hermes_cli.oma_campaigns.settings import read_agent_record
from hermes_cli.oma_campaigns.source import _member, _names, _text, checked_id, read_mapping
from hermes_constants import PROFILE_ID_RE
from toolsets import get_toolset, resolve_toolset


@dataclass(frozen=True)
class _TaskRoute:
    toolsets: tuple[str, ...]
    connectors: tuple[str, ...]


def read_task_role(home: Path, campaign_id: str, agent_id: str) -> tuple[dict, set[str]]:
    """Return an authored campaign role and its native task toolsets."""
    try:
        _, record = read_agent_record(home, campaign_id, agent_id)
    except FileNotFoundError:
        raise ValueError(f"Save an authored config for {agent_id} before validating its tasks.") from None
    settings = record.get("agent")
    if not isinstance(settings, dict):
        raise ValueError(f"{agent_id} needs authored agent.enabled_toolsets.")
    enabled = _names(settings.get("enabled_toolsets"), f"{agent_id}.agent.enabled_toolsets")
    disabled = set(parse_config_string_list(settings.get("disabled_toolsets")))
    return record, {name for name in enabled if name not in disabled and get_toolset(name, include_registry=False)}


def _task_routes(home: Path, campaign: dict, tasks: object, connectors: set[str]) -> dict[str, _TaskRoute]:
    if not isinstance(tasks, list) or not 1 <= len(tasks) <= 32:
        raise ValueError("Define between 1 and 32 tasks with native toolsets in the campaign tool plan.")
    campaign_id = checked_id(campaign.get("id"))
    roster = set(_names(campaign.get("agents"), "campaign agents"))
    by_agent: dict[str, set[str]] = {}
    routes: dict[str, _TaskRoute] = {}
    for index, task in enumerate(tasks, 1):
        context = f"Tool plan task {index}"
        if not isinstance(task, dict) or set(task) - {"task", "agent", "toolsets", "connectors", "fallback", "work", "verification"}:
            raise ValueError(f"{context} must map task, agent, toolsets, connectors, and optional instructions.")
        name = _text(task, "task", context).strip()
        if name in routes:
            raise ValueError("Give each tool-plan task a unique name so channel decisions can reference it.")
        agent = _text(task, "agent", context)
        if agent not in roster or not PROFILE_ID_RE.fullmatch(agent):
            raise ValueError(f"{context} must name an exact agent ID from the campaign roster.")
        if agent not in by_agent:
            _, by_agent[agent] = read_task_role(home, campaign_id, agent)
        toolsets = _names(task.get("toolsets"), f"{context} toolsets")
        if not 1 <= len(toolsets) <= 16 or not set(toolsets) <= by_agent[agent]:
            raise ValueError(f"{context} needs native toolsets enabled by {agent}.")
        needed = _names(task.get("connectors", []), f"{context} connectors")
        if len(needed) > 16 or not set(needed) <= connectors:
            raise ValueError(f"{context} connectors must be canonical Composio catalog IDs or selected campaign integrations.")
        if needed or "fallback" in task:
            _text(task, "fallback", context)
        for field in ("work", "verification"):
            if field in task and len(_text(task, field, context)) > 1000:
                raise ValueError(f"{context} {field} must be at most 1000 characters.")
        routes[name] = _TaskRoute(tuple(toolsets), tuple(needed))
    return routes


def observation_connector_id(provider: str, catalog: dict, slugs: dict[str, str]) -> str:
    """Normalize saved channel and observation IDs to their catalog ID where possible."""
    canonical = canonical_integration_id(provider.replace("_", "-"))
    return canonical if canonical in catalog else slugs.get(provider.replace("-", "_"), canonical)


def _verified_social_channels(home: Path, catalog: dict) -> set[str]:
    path = _member(_member(_member(home, "oma"), "brand"), "config.yaml")
    try:
        brand = read_mapping(path)
    except FileNotFoundError:
        return set()
    channels = brand.get("channels", {})
    social = channels.get("social", []) if isinstance(channels, dict) else None
    if not isinstance(social, list) or any(not isinstance(row, dict) for row in social):
        raise ValueError("Saved brand social channels must be a list of channel records.")
    slugs = {row["composio"]: name for name, row in catalog.items() if row.get("composio")}
    verified = set()
    for row in social:
        if row.get("status") == "verified":
            platform = _text(row, "platform", "Verified social channel")
            if not matches(IDENTIFIER, platform):
                raise ValueError("Verified social channels need canonical platform IDs.")
            verified.add(observation_connector_id(platform, catalog, slugs))
    return verified


def _validate_channel_decision(channel: str, decision: object, routes: dict[str, _TaskRoute], catalog: dict) -> None:
    context = f"Channel {channel}"
    if not isinstance(decision, dict) or set(decision) - {"mode", "reason", "task"}:
        raise ValueError(f"{context} must have a mode, reason, and a task when applicable.")
    _text(decision, "reason", context)
    mode = decision.get("mode")
    if mode not in ("use", "listen", "defer"):
        raise ValueError(f"{context} mode must be use, listen, or defer.")
    if mode == "defer":
        if "task" in decision:
            raise ValueError(f"{context} is deferred, so provide its reason without a task.")
        return
    route = routes.get(_text(decision, "task", context).strip())
    if route is None:
        raise ValueError(f"{context} must reference an existing tool-plan task.")
    if mode == "use" and channel in catalog and channel not in route.connectors:
        raise ValueError(f"{context} use needs the {channel} connector on its task.")
    if mode == "listen" and channel not in route.connectors:
        tools = {tool for name in route.toolsets for tool in resolve_toolset(name, include_registry=False)}
        if tools.isdisjoint({"web_search", "web_extract", "browser_navigate"}):
            raise ValueError(f"{context} listening needs public web research tools or the {channel} connector.")


def validate_tool_plan(home: Path, campaign: dict, plan: object, *, require_social: bool = False) -> list[str]:
    """Return ordered connector suggestions, excluding saved integrations. Invalid plans raise ValueError."""
    if not isinstance(plan, dict) or set(plan) - {"tasks", "channels", "checks"}:
        raise ValueError("The campaign tool plan must map tasks and optional channels and checks.")
    catalog = integration_catalog()
    selected = validate_routing(campaign)
    declared = _names(campaign.get("integrations", []), "campaign integrations")
    if len(selected) != len(declared):
        raise ValueError("Use distinct canonical integration IDs in the campaign record.")
    custom = {key for key, source in selected.items() if source == "external-mcp"}
    allowed = composio_integration_ids(catalog) | (selected.keys() & catalog.keys()) | custom
    routes = _task_routes(home, campaign, plan.get("tasks"), allowed)
    checks = plan.get("checks", {})
    if not isinstance(checks, dict) or len(checks) > 32 or any(
        not matches(IDENTIFIER, key) or not isinstance(task, str) or task not in routes for key, task in checks.items()
    ):
        raise ValueError("Tool-plan checks must map check IDs to existing tool-plan tasks.")
    used = dict.fromkeys(key for route in routes.values() for key in route.connectors)
    if missing := selected.keys() - used.keys():
        raise ValueError(f"Map every selected integration to a task. Missing: {', '.join(sorted(missing))}.")

    channels = plan.get("channels", {})
    if not isinstance(channels, dict) or len(channels) > 32 or any(not matches(IDENTIFIER, name) for name in channels):
        raise ValueError("Tool-plan channels must map canonical platform IDs to decisions.")
    verified = _verified_social_channels(home, catalog)
    if require_social or channels or verified.intersection(used):
        if missing := verified - channels.keys():
            raise ValueError(f"Account for every verified social channel. Missing: {', '.join(sorted(missing))}.")
    for channel, decision in channels.items():
        _validate_channel_decision(channel, decision, routes, catalog)
    return [key for key in used if key not in selected]
