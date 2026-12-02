"""Check plan-derived tools and legacy SEO coverage with a stubbed planner."""

from contextlib import nullcontext
import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from hermes_cli.oma_workspace import campaign_tool_replan as replan


pytestmark = pytest.mark.platforms("posix")


def _write_record(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data), encoding="utf-8")


def _campaign(home: Path, campaign_id: str, integrations=()) -> dict:
    agent = f"{campaign_id}__orchestrator"
    _write_record(home / "oma" / "agents" / agent / "config.yaml", {
        "id": agent, "name": "Orchestrator", "description": "Prepare public research and evidence.",
        "campaign_id": campaign_id, "oma_skills": ["oma-campaigns"],
        "agent": {"enabled_toolsets": ["web", "file"]},
    })
    return {
        "id": campaign_id, "name": "Campaign", "description": "Build awareness and publish useful buyer guides.",
        "orchestrator": agent, "agents": [agent], "integrations": list(integrations),
    }


def _assign_seo(home: Path, **owners: str) -> None:
    _write_record(home / "oma" / "brand" / ".onboarding.yaml", {
        "seo_coverage": {"priority": True, "coverage": {
            key.replace("_", "-"): {"campaign": value} for key, value in owners.items()
        }},
    })


def _task(campaign: dict, name: str, *connectors: str) -> dict:
    return {
        "task": name, "agent": campaign["orchestrator"], "toolsets": ["web", "file"],
        "connectors": list(connectors), "work": f"Research public evidence for {name} and write a bounded report.",
        "verification": "Save source URLs and the date of each observation.",
        **({"fallback": "Write a source audit from the public evidence available."} if connectors else {}),
    }


def _plan(campaign: dict, checks: dict[str, str], *connectors: str) -> dict:
    return {"tasks": [_task(campaign, task, *connectors) for task in checks.values()], "checks": checks.copy()}


def test_technical_regeneration_requires_an_ordered_comprehensive_baseline(tmp_path):
    technical = _campaign(tmp_path, "site-audit", ("google-search-console",))
    _assign_seo(tmp_path, technical=technical["id"])
    checks = {"page-speed": "Mobile performance baseline", "crawl-index": "Crawl and indexability",
              "render-canonicals": "Rendering and canonicals", "structured-data": "Structured data check",
              "regression": "Repeat measurements"}
    plan = _plan(technical, checks, "google-search-console", "github")
    assert replan.validate_generated_tool_plan(tmp_path, technical, plan) == ["github"]

    plan["checks"].pop("crawl-index")
    with pytest.raises(ValueError, match="needs these checks: crawl-index"):
        replan.validate_generated_tool_plan(tmp_path, technical, plan)
    plan["checks"] = checks
    plan["tasks"].reverse()
    with pytest.raises(ValueError, match="begin with the public page-speed baseline"):
        replan.validate_generated_tool_plan(tmp_path, technical, plan)


def test_content_refresh_has_no_geo_requirement_and_dedicated_owner_does(tmp_path):
    content = _campaign(tmp_path, "buyer-guides")
    dedicated = _campaign(tmp_path, "answer-engines")
    _assign_seo(tmp_path, content=content["id"])
    content_checks = {"content-demand": "Map buyer intent", "content-build": "Draft a guide",
                      "content-qa": "Check evidence and metadata", "content-measure": "Review page evidence"}
    basic = _plan(content, content_checks)
    assert replan.validate_generated_tool_plan(tmp_path, content, basic) == []

    _assign_seo(tmp_path, content=content["id"], ai_search=dedicated["id"])
    assert replan.validate_generated_tool_plan(tmp_path, content, basic) == []
    with pytest.raises(ValueError, match="ai-baseline"):
        replan.validate_generated_tool_plan(tmp_path, dedicated, {"tasks": [_task(dedicated, "Capture search evidence")]})

    checks = {"ai-baseline": "Capture AI citations", "ai-source-gap": "Identify citation gaps",
              "ai-asset-improvement": "Improve owned source evidence", "ai-resample": "Repeat citation samples"}
    assert replan.validate_generated_tool_plan(tmp_path, dedicated, _plan(dedicated, checks)) == []


@pytest.mark.parametrize(("area", "checks"), [
    ("authority", replan.AUTHORITY_CHECKS), ("local", replan.LOCAL_CHECKS),
])
def test_assigned_authority_and_local_work_require_full_workflows(tmp_path, area, checks):
    campaign = _campaign(tmp_path, "assigned-campaign")
    unrelated = _campaign(tmp_path, "other-campaign")
    _assign_seo(tmp_path, **{area: campaign["id"]})
    complete = _plan(campaign, {check: check.replace("-", " ") for check in checks})
    assert replan.validate_generated_tool_plan(tmp_path, campaign, complete) == []
    missing = next(iter(checks))
    complete["checks"].pop(missing)
    with pytest.raises(ValueError, match=f"needs these checks: {missing}"):
        replan.validate_generated_tool_plan(tmp_path, campaign, complete)
    assert replan.validate_generated_tool_plan(tmp_path, unrelated, {"tasks": [_task(unrelated, "Other work")]}) == []


def test_refresh_checks_must_point_to_distinct_concrete_tasks(tmp_path):
    technical = _campaign(tmp_path, "audits")
    _assign_seo(tmp_path, technical=technical["id"])
    plan = {"tasks": [_task(technical, "SEO catchall")],
            "checks": {key: "SEO catchall" for key in replan.TECHNICAL_CHECKS}}
    with pytest.raises(ValueError, match="each required workflow check its own task"):
        replan.validate_generated_tool_plan(tmp_path, technical, plan)
    plan["tasks"][0]["verification"] = " "
    with pytest.raises(ValueError, match="verification evidence"):
        replan.validate_generated_tool_plan(tmp_path, technical, plan)


def test_legacy_social_campaign_requires_all_verified_channels_without_connections(tmp_path):
    campaign = _campaign(tmp_path, "community")
    campaign["integration_categories"] = ["social media accounts"]
    _write_record(tmp_path / "oma" / "brand" / "config.yaml", {"channels": {"social": [
        {"status": "verified", "platform": channel} for channel in ("instagram", "reddit", "x")
    ]}})
    task = _task(campaign, "Listen to public conversations")
    plan = {"tasks": [task]}
    with pytest.raises(ValueError, match="Missing: instagram, reddit, x"):
        replan.validate_generated_tool_plan(tmp_path, campaign, plan)

    plan["channels"] = {channel: {"mode": "listen", "reason": "Verify relevant public conversations.",
                                 "task": task["task"]} for channel in ("instagram", "reddit", "x")}
    assert replan.validate_generated_tool_plan(tmp_path, campaign, plan) == []


def test_model_gets_only_planning_context_and_returns_validated_tasks(tmp_path, monkeypatch):
    campaign = _campaign(tmp_path, "outreach", ("gmail", "google-search-console"))
    campaign["integration_connections"] = {"gmail": None}
    campaign["model"] = {"api_key": "omit-account-value"}
    campaign["description"] += ' password="omit-inline password" token=omit-inline-token'
    campaign["tool_suggestions"] = ["listmonk", "slack"]
    _write_record(tmp_path / "oma" / "brand" / ".onboarding.yaml", {
        "campaign_execution": {campaign["id"]: {"social_scope": True}},
    })
    _write_record(tmp_path / "oma" / "brand" / "config.yaml", {
        "website": {"status": "verified", "url": "https://example.com/shop?token=omit-website-query#omit-fragment"},
        "channels": {"social": [{"status": "verified", "platform": "twitter", "url": "https://x.test/example"}]},
        "integrations": {"google_analytics": {"status": "observed", "notes": "omit-private-provider-note"},
                         "shopify": {"status": "unknown"}},
        "knowledge_base": "omit-private-brand-text",
    })
    plan = {"tasks": [_task(campaign, "Research buyer publications", "gmail", "google-search-console")],
            "channels": {"x": {"mode": "listen", "reason": "Check public conversations and publisher mentions.",
                               "task": "Research buyer publications"}}}
    captured = {}

    def reply(**kwargs):
        captured.update(kwargs)
        return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=f"```json\n{json.dumps(plan)}\n```"))])

    monkeypatch.setattr(replan, "bind_profile_scope", lambda home: nullcontext())
    monkeypatch.setattr(replan, "call_llm", reply)

    assert replan.generate_tool_plan(tmp_path, campaign) == plan
    assert captured["tools"] == []
    facts = json.loads(captured["messages"][1]["content"])
    assert facts["brand_facts"]["website"] == "https://example.com/shop"
    assert facts["brand_facts"]["verified_social"] == [{"platform": "x", "url": "https://x.test/example"}]
    assert facts["brand_facts"]["observed_integrations"] == ["google-analytics"]
    assert facts["selected_connectors"] == ["gmail", "google-search-console"]
    assert facts["unbound_candidates"] == ["google-search-console"]
    assert facts["composio_catalog_matches"]["google-search-console"]["toolkit"] == "google_search_console"
    assert facts["composio_catalog_matches"]["x"]["toolkit"] == "twitter"
    assert facts["composio_catalog_matches"]["slack"]["toolkit"] == "slack"
    assert "listmonk" not in facts["composio_catalog_matches"]
    assert facts["requires_social_decisions"] is True
    assert facts["roles"] == {campaign["orchestrator"]: {
        "description": "Prepare public research and evidence.", "toolsets": ["file", "web"],
        "skills": ["oma-campaigns"],
    }}
    assert "omit-" not in captured["messages"][1]["content"]


def test_model_failures_do_not_surface_provider_message(tmp_path, monkeypatch):
    campaign = _campaign(tmp_path, "outreach")

    def failed(**kwargs):
        raise RuntimeError("Provider details that must never appear on the wire.")

    monkeypatch.setattr(replan, "bind_profile_scope", lambda home: nullcontext())
    monkeypatch.setattr(replan, "call_llm", failed)
    with pytest.raises(ValueError, match="OMA couldn’t return a tool plan") as error:
        replan.generate_tool_plan(tmp_path, campaign)
    assert "Provider details" not in str(error.value)


def _suggestion(step, connector, reason="Provides evidence for this plan step."):
    return {"step": step, "connector": connector, "reason": reason}


def test_tool_suggestions_use_all_saved_step_positions_and_exclude_selected_tools(tmp_path, monkeypatch):
    campaign = {
        "id": "prelaunch", "name": "Prelaunch list and first drop", "description": "Build the Comfort Club list.",
        "goals": ["Measure opt-ins and first-drop sales."],
        "plans": ["Audit the signup form and prepare the welcome sequence.", "", "Verify the inbox reply workflow.",
                  *[f"Review launch readiness checkpoint {index}." for index in range(4, 32)],
                  "Compare signup and purchase events after the drop. token=omit-private-token"],
        "integrations": ["gmail"], "tool_suggestions": ["omit-stale-suggestion"],
        "tool_plan": {"tasks": [{"task": "omit-parallel-task"}]}, "model": {"api_key": "omit-model-secret"},
    }
    brand = tmp_path / "oma" / "brand" / "config.yaml"
    _write_record(brand, {
        "name": "CLOZVA", "description": "Makes everyday clogs.", "knowledge_base": "omit-private-knowledge",
        "website": {"status": "verified", "url": "https://example.com/shop?token=omit-url-secret"},
        "integrations": {"google_analytics": {"status": "observed"}, "listmonk": {"status": "observed"}},
    })
    original = json.dumps(campaign), brand.read_bytes()
    proposal = {"suggestions": [_suggestion(32, "google-analytics"), _suggestion(3, "gmail"),
                                 _suggestion(1, "mailchimp"), _suggestion(32, "mailchimp")]}
    captured = {}

    def reply(**kwargs):
        captured.update(kwargs)
        return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=json.dumps(proposal)))])

    monkeypatch.setattr(replan, "bind_profile_scope", lambda home: nullcontext())
    monkeypatch.setattr(replan, "call_llm", reply)

    assert replan.generate_tool_suggestions(tmp_path, campaign) == ["mailchimp", "google-analytics"]
    assert (json.dumps(campaign), brand.read_bytes()) == original
    assert captured["tools"] == []
    instruction, facts = [message["content"] for message in captured["messages"]]
    assert "Product Hunt only" in instruction
    assert "omit-" not in facts
    context = json.loads(facts)
    assert context["goals"] == campaign["goals"]
    assert [step["step"] for step in context["plans"]] == [1, *range(3, 33)]
    assert context["plans"][-1]["text"].startswith("Compare signup and purchase events")
    assert context["selected_connectors"] == ["gmail"]
    assert context["brand_facts"]["website"] == "https://example.com/shop"
    [provider] = context["composio_catalog_matches"]
    assert provider == "google-analytics"
    assert context["composio_catalog_matches"][provider]["toolkit"] == "google_analytics"


@pytest.mark.parametrize(("proposal", "message"), [
    ({"tasks": []}, "only tool suggestions"),
    ({"suggestions": [_suggestion(2, "mailchimp")]}, "existing campaign plan step"),
    ({"suggestions": [_suggestion(4, "mailchimp")]}, "existing campaign plan step"),
    ({"suggestions": [_suggestion(True, "mailchimp")]}, "existing campaign plan step"),
    ({"suggestions": [_suggestion(1, "unknown-provider")]}, "canonical Composio toolkit"),
    ({"suggestions": [_suggestion(1, "listmonk")]}, "canonical Composio toolkit"),
    ({"suggestions": [_suggestion(1, "composio")]}, "canonical Composio toolkit"),
    ({"suggestions": [_suggestion(1, "mailchimp", "")]}, "concise reason"),
])
def test_tool_suggestions_reject_invalid_rows(proposal, message):
    with pytest.raises(ValueError, match=message):
        replan.validate_plan_tool_suggestions({"plans": ["Plan launch delivery.", "", "Review engagement."]}, proposal)


def test_tool_suggestions_may_be_empty_and_skip_model_if_there_is_no_plan(tmp_path, monkeypatch):
    def fail(**kwargs):
        pytest.fail("A campaign without a saved plan should not call the model.")

    monkeypatch.setattr(replan, "call_llm", fail)
    assert replan.generate_tool_suggestions(tmp_path, {"plans": ["", " "]}) == []
    assert replan.validate_plan_tool_suggestions({"plans": ["Record public results."]}, {"suggestions": []}) == []


def test_tool_suggestions_sanitize_unreadable_model_output(tmp_path, monkeypatch):
    def reply(**kwargs):
        return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content="private provider diagnostic"))])

    monkeypatch.setattr(replan, "bind_profile_scope", lambda home: nullcontext())
    monkeypatch.setattr(replan, "call_llm", reply)
    with pytest.raises(ValueError, match="OMA couldn’t return tool suggestions") as error:
        replan.generate_tool_suggestions(tmp_path, {"plans": ["Verify the launch signup form."]})
    assert "private provider diagnostic" not in str(error.value)
