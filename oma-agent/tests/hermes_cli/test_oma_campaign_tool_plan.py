"""Exercise native task routes, optional connectors, and social coverage without connecting accounts."""

import json
from pathlib import Path

import pytest

from hermes_cli.oma_campaigns.tool_plan import validate_tool_plan


AGENT = "community__researcher"


def _write_record(path: Path, record: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(record), encoding="utf-8")


@pytest.fixture
def authored_campaign(tmp_path):
    _write_record(tmp_path / "oma" / "agents" / AGENT / "config.yaml", {
        "id": AGENT,
        "name": "Researcher",
        "description": "Research public conversations and prepare drafts.",
        "campaign_id": "community",
        "agent": {"enabled_toolsets": ["web", "file"], "disabled_toolsets": ["file"]},
    })
    _write_record(tmp_path / "oma" / "brand" / "config.yaml", {
        "channels": {"social": [
            {"platform": "instagram", "status": "verified", "url": "https://instagram.example/owner"},
            {"platform": "twitter", "status": "verified", "url": "https://x.example/owner"},
            {"platform": "reddit", "status": "verified", "url": "https://reddit.example/user/owner"},
            {"platform": "threads", "status": "not_checked"},
        ]},
    })
    return {"id": "community", "agents": [AGENT], "integrations": []}


def _task(name: str, *connectors: str) -> dict:
    result = {"task": name, "agent": AGENT, "toolsets": ["web"], "connectors": list(connectors)}
    if connectors:
        result["fallback"] = "Collect public evidence and prepare a reviewable brief."
    return result


def _channel(mode: str, reason: str, task: str | None = None) -> dict:
    return {"mode": mode, "reason": reason, **({"task": task} if task else {})}


def test_native_research_remains_runnable_with_zero_connectors(tmp_path, authored_campaign):
    assert validate_tool_plan(tmp_path, authored_campaign, {"tasks": [_task("Research relevant outlets")]}) == []


def test_verified_social_channels_require_a_decision_even_without_connectors(tmp_path, authored_campaign):
    plan = {"tasks": [_task("Read public conversations")]}
    with pytest.raises(ValueError, match="Account for every verified social channel.*instagram, reddit, x"):
        validate_tool_plan(tmp_path, authored_campaign, plan, require_social=True)


def test_channels_route_to_relevant_tasks_and_suggestions_exclude_existing_routes(tmp_path, authored_campaign):
    authored_campaign["integrations"] = ["instagram"]
    plan = {
        "tasks": [
            _task("Prepare Instagram content", "instagram"),
            _task("Listen on Reddit"),
            _task("Plan X updates", "x", "serpapi"),
            _task("Research sources", "serpapi"),
        ],
        "channels": {
            "instagram": _channel("use", "Use the brand's featured channel.", "Prepare Instagram content"),
            "reddit": _channel("listen", "Read public threads before considering replies.", "Listen on Reddit"),
            "x": _channel("use", "Plan updates for the verified account.", "Plan X updates"),
        },
    }

    assert validate_tool_plan(tmp_path, authored_campaign, plan) == ["x", "serpapi"]
    assert authored_campaign["integrations"] == ["instagram"]
    plan["channels"].pop("reddit")
    with pytest.raises(ValueError, match="Account for every verified social channel.*reddit"):
        validate_tool_plan(tmp_path, authored_campaign, plan)


def test_valid_authority_connectors_remain_optional(tmp_path, authored_campaign):
    plan = {"tasks": [_task("Find footwear publications", "bing-webmaster-tools"), _task("Prepare a pitch", "gmail")]}

    assert validate_tool_plan(tmp_path, authored_campaign, plan) == ["bing-webmaster-tools", "gmail"]
    assert authored_campaign.get("integration_connections") is None


@pytest.mark.parametrize("provider", ["listmonk", "composio"])
def test_optional_connector_requires_a_composio_toolkit(tmp_path, authored_campaign, provider):
    plan = {"tasks": [_task("Research a contact list", provider)]}
    with pytest.raises(ValueError, match="canonical Composio catalog IDs"):
        validate_tool_plan(tmp_path, authored_campaign, plan)


def test_already_selected_local_connector_remains_available_to_the_plan(tmp_path, authored_campaign):
    authored_campaign["integrations"] = ["listmonk"]
    assert validate_tool_plan(tmp_path, authored_campaign, {"tasks": [_task("Check the mailing list", "listmonk")]}) == []


@pytest.mark.parametrize(("changes", "error"), [
    ({"toolsets": []}, "native toolsets enabled"),
    ({"toolsets": ["file"]}, "native toolsets enabled"),
    ({"agent": "../another-agent"}, "agent ID from the campaign roster"),
    ({"connectors": ["email newsletters"]}, "canonical Composio catalog IDs"),
    ({"connectors": ["gmail"], "fallback": "  "}, "fallback must be a nonempty string"),
])
def test_tasks_reject_unusable_routes(tmp_path, authored_campaign, changes, error):
    task = {**_task("Research a contact list"), **changes}

    with pytest.raises(ValueError, match=error):
        validate_tool_plan(tmp_path, authored_campaign, {"tasks": [task]})


def test_custom_route_must_be_configured_and_used(tmp_path, authored_campaign):
    authored_campaign["integrations"] = ["press-database"]
    authored_campaign["integration_connections"] = {
        "press-database": {"source": "external-mcp", "endpoint_id": "approved-press-index"},
    }
    plan = {"tasks": [_task("Research press coverage", "press-database")]}

    assert validate_tool_plan(tmp_path, authored_campaign, plan) == []

    with pytest.raises(ValueError, match="Map every selected integration to a task.*press-database"):
        validate_tool_plan(tmp_path, authored_campaign, {"tasks": [_task("Read press coverage")]})

    authored_campaign.pop("integration_connections")
    with pytest.raises(ValueError, match="canonical Composio catalog IDs or selected campaign integrations"):
        validate_tool_plan(tmp_path, authored_campaign, plan)
