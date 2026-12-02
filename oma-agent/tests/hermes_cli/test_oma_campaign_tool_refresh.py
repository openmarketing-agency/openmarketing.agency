"""Exercise plan refresh and proposed campaigns against saved records and the Workspace API."""

from contextlib import contextmanager, nullcontext
from hashlib import sha256
import json
from threading import Lock, Thread
from types import SimpleNamespace
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pytest

from hermes_cli.oma_workspace import campaign_tool_replan, server
from hermes_cli.oma_workspace.errors import WorkspaceError
from hermes_yaml import safe_load


@pytest.fixture
def workspace(tmp_path):
    root = tmp_path / "oma"
    record = root / "campaigns" / "authority" / "config.yaml"
    record.parent.mkdir(parents=True)
    record.write_text(
        "id: authority\nname: Authority\ndescription: Find relevant mentions.\n"
        "orchestrator: authority__orchestrator\nagents: [authority__orchestrator]\n"
        "installation_state: installed\nlifecycle_state: paused\nmode: approve\n"
        "integrations: [gmail]\nintegration_connections: {gmail: {source: composio}}\n"
        "plans: [Review the brand's approved scope before outreach.]\n"
    )
    agent = root / "agents" / "authority__orchestrator" / "config.yaml"
    agent.parent.mkdir(parents=True)
    agent.write_text(
        "id: authority__orchestrator\ncampaign_id: authority\nname: Orchestrator\n"
        "description: Review prospect evidence.\nagent: {enabled_toolsets: [web, file]}\n"
    )
    plan = {"tasks": [
        {"task": "Verify mentions", "agent": "authority__orchestrator", "toolsets": ["web", "file"],
         "connectors": ["bing-webmaster-tools", "gmail"], "work": "Audit relevant sources and prepare pitches.",
         "verification": "Save sourced links and a list of pitch approvals needed.",
         "fallback": "Find public mentions and save review drafts locally."},
    ]}
    return root, record, agent, plan


def _revision(record):
    return sha256(record.read_bytes()).hexdigest()


@contextmanager
def _workspace_http(root):
    with server.WorkspaceHTTPServer(("127.0.0.1", 0), root, "a" * 64) as http:
        thread = Thread(target=http.serve_forever, daemon=True)
        thread.start()
        try:
            def request(path, data=None):
                return Request(f"http://127.0.0.1:{http.server_port}{path}", data=data,
                               headers={"Content-Type": "application/json", "Authorization": "Bearer " + "a" * 64})
            yield request
        finally:
            http.shutdown()
            thread.join()


def test_tool_refresh_saves_suggestions_without_changing_the_plan_or_connections(workspace, monkeypatch):
    root, record, agent, _ = workspace
    original = safe_load(record.read_text())
    original_agent = agent.read_bytes()

    def suggest(_home, saved):
        assert saved["plans"] == original["plans"]
        return ["bing-webmaster-tools"]

    monkeypatch.setattr(campaign_tool_replan, "generate_tool_suggestions", suggest)

    with _workspace_http(root) as request:
        refresh = request("/workspace/campaigns/authority/tool-plan", json.dumps({"revision": _revision(record)}).encode())
        with urlopen(refresh, timeout=5) as response:
            result = json.load(response)

    saved = safe_load(record.read_text())
    assert result == {"revision": _revision(record), "taskCount": 0, "suggestionCount": 1}
    assert saved.pop("tool_suggestions") == ["bing-webmaster-tools"]
    assert saved == original
    assert agent.read_bytes() == original_agent


def test_refresh_rejects_plan_changes_during_model_generation(workspace, monkeypatch):
    root, record, _, _ = workspace
    changed = record.read_text().replace("Review the brand's approved scope before outreach.", "Audit secured mentions.")

    def edit_plan(_home, _saved):
        record.write_text(changed)
        return ["bing-webmaster-tools"]

    monkeypatch.setattr(campaign_tool_replan, "generate_tool_suggestions", edit_plan)
    with pytest.raises(WorkspaceError, match="campaign changed") as error:
        server.regenerate_campaign_tool_plan(root, "authority", {"revision": _revision(record)}, Lock())
    assert error.value.status == 409
    assert record.read_text() == changed


def test_refresh_hides_old_review_directive_and_preserves_declared_routes(workspace, monkeypatch):
    root, record, _, legacy = workspace
    record.write_text(record.read_text().replace("integrations: [gmail]", "integrations: [gmail, serpapi, listmonk]"))
    original = safe_load(record.read_text())
    plan = original["plans"]
    record.write_text(json.dumps({**original, "plans": [server.TOOL_PLAN_REVIEW, *plan], "tool_plan": legacy}))
    assert server.records(root)["campaigns"][0]["plans"] == plan

    def suggest(_home, saved):
        assert saved["plans"] == plan
        return ["bing-webmaster-tools"]

    monkeypatch.setattr(campaign_tool_replan, "generate_tool_suggestions", suggest)

    result = server.regenerate_campaign_tool_plan(root, "authority", {"revision": _revision(record)}, Lock())

    saved = safe_load(record.read_text())
    assert result["suggestionCount"] == 1
    assert saved["tool_suggestions"] == ["bing-webmaster-tools"]
    assert saved["integrations"] == ["gmail", "serpapi", "listmonk"]
    assert saved["integration_connections"] == {"gmail": {"source": "composio"}}
    assert saved["plans"] == plan
    assert saved["tool_plan"] == legacy  # Older saved schedules may still reference these notes.


@pytest.mark.parametrize("reason", ["running", "stale"])
def test_refresh_checks_pause_and_revision_before_calling_model(workspace, monkeypatch, reason):
    root, record, _, _ = workspace
    if reason == "running":
        record.write_text(record.read_text().replace("lifecycle_state: paused", "lifecycle_state: resumed"))
    revision = _revision(record) if reason == "running" else "0" * 64

    def generate(*args):
        pytest.fail("A stale or running campaign must not call the model.")

    monkeypatch.setattr(campaign_tool_replan, "generate_tool_suggestions", generate)
    with pytest.raises(WorkspaceError) as error:
        server.regenerate_campaign_tool_plan(root, "authority", {"revision": revision}, Lock())
    assert error.value.status == 409


@pytest.fixture
def geo_workspace(workspace):
    root, record, agent, _ = workspace
    brand = root / "brand" / "config.yaml"
    brand.parent.mkdir()
    brand.write_text(json.dumps({
        "id": "clozva", "name": "CLOZVA", "description": "Makes clogs for everyday wear.",
        "website": {"status": "verified", "url": "https://example.com/shop?token=omit-query#omit-fragment"},
        "channels": {"blog": {"status": "verified", "url": "https://example.com/journal"}},
        "knowledge_base": "omit-private-knowledge",
        "integrations": {"google_analytics": {"status": "observed", "signal": "omit-private-signal",
                                             "evidence": "research/evidence/analytics.md"}},
    }))
    state = brand.with_name(".onboarding.yaml")
    state.write_text(json.dumps({"confirmed_at": "2035-04-01T00:00:00Z", "campaigns": ["authority"],
                                 "seo_coverage": {"priority": True, "coverage": {
                                     "authority": {"campaign": "authority"}, "ai-search": {"campaign": None},
                                 }}}))
    playbook = root / "playbook" / "config.yaml"
    playbook.parent.mkdir()
    playbook.write_text(json.dumps({"id": "clozva-playbook", "name": "CLOZVA playbook",
                                    "description": "A rollout for useful clog buyer guides.",
                                    "strategy": "Start by researching what buyers ask."}))
    return root, record, agent, brand, state, playbook


def _geo_model_reply():
    names = {
        "ai-baseline": "Sample citation coverage for clog buyers",
        "ai-source-gap": "Find gaps in cited buying guides",
        "ai-asset-improvement": "Draft verifiable evidence for an owned guide",
        "ai-resample": "Repeat comparable citation sampling",
    }
    return {
        "name": "CLOZVA AI Search & Citations",
        "description": "Audit buyer questions and prepare evidence readers and AI search can cite.",
        "goals": ["Track when buyer questions cite CLOZVA and its peers."],
        "cadence": "Repeat the baseline each week on the same engines and locales.",
        "tasks": {key: {"name": name, "work": f"{name} and record public sources in the campaign workspace.",
                        "verification": "Save query, engine, locale, sample date, and citation URLs.",
                        "toolsets": ["web", "file"], "connectors": ["serpapi"],
                        "fallback": "Audit public cited pages and mark unsupported engine results unmeasured."}
                  for key, name in reversed(list(names.items()))},
    }


def test_geo_suggestion_http_is_normalized_cached_and_leaves_existing_campaigns_untouched(geo_workspace, monkeypatch):
    root, *paths = geo_workspace
    original = {path: path.read_bytes() for path in paths}
    generated = _geo_model_reply()
    calls = []

    def respond(**kwargs):
        calls.append(kwargs)
        return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=json.dumps(generated)))])

    monkeypatch.setattr(campaign_tool_replan, "bind_profile_scope", lambda home: nullcontext())
    monkeypatch.setattr(campaign_tool_replan, "call_llm", respond)
    with _workspace_http(root) as request:
        with pytest.raises(HTTPError) as invalid:
            urlopen(request("/workspace/campaign-suggestions", b'{"name":"ignored"}'), timeout=5)
        assert invalid.value.code == 422
        with urlopen(request("/workspace/campaign-suggestions", b"{}"), timeout=5) as response:
            result = json.load(response)
        with urlopen(request("/workspace/campaign-suggestions", b"{}"), timeout=5) as response:
            assert json.load(response) == result
        with urlopen(request("/workspace"), timeout=5) as response:
            records = json.load(response)

    expected = {**generated, "tasks": [generated["tasks"][key] for key in campaign_tool_replan.AI_CHECKS]}
    assert result == {"suggestion": expected}
    assert records["campaignSuggestion"] == expected
    assert [campaign["id"] for campaign in records["campaigns"]] == ["authority"]
    assert (root / "brand" / ".geo-campaign-suggestion.json").is_file()
    assert not (root / "staging").exists()
    assert list((root / "agents").iterdir()) == [paths[1].parent]
    assert {path: path.read_bytes() for path in paths} == original
    assert len(calls) == 1
    assert calls[0]["tools"] == []
    prompt = calls[0]["messages"][1]["content"]
    assert "CLOZVA" in prompt and "https://example.com/shop" in prompt
    assert "omit-" not in prompt


@pytest.mark.parametrize("reason", ["nonpriority", "unverified", "dedicated-owner", "no-campaigns"])
def test_geo_suggestion_requires_unowned_work_and_verified_brand(geo_workspace, monkeypatch, reason):
    root, record, _, brand, state, _ = geo_workspace
    if reason == "nonpriority":
        state.write_text(state.read_text().replace('"priority": true', '"priority": false'))
    elif reason == "unverified":
        brand.write_text(brand.read_text().replace('"status": "verified"', '"status": "not_checked"'))
    elif reason == "dedicated-owner":
        state.write_text(state.read_text().replace('"ai-search": {"campaign": null}',
                                                   '"ai-search": {"campaign": "authority"}'))
    else:
        record.unlink()

    def fail(*args):
        pytest.fail("An ineligible workspace must not call the model.")

    monkeypatch.setattr(campaign_tool_replan, "generate_geo_campaign_suggestion", fail)
    assert server.suggest_geo_campaign(root, {}, Lock()) == {"suggestion": None}
    assert not brand.with_name(".geo-campaign-suggestion.json").exists()


def test_geo_suggestion_rejects_stale_brand_context(geo_workspace, monkeypatch):
    root, _, _, brand, _, _ = geo_workspace

    def suggest(home, context):
        brand.write_text(brand.read_text().replace("https://example.com/shop", "https://example.com/launch"))
        generated = _geo_model_reply()
        return {**generated, "tasks": [generated["tasks"][key] for key in campaign_tool_replan.AI_CHECKS]}

    monkeypatch.setattr(campaign_tool_replan, "generate_geo_campaign_suggestion", suggest)
    with pytest.raises(WorkspaceError) as stale:
        server.suggest_geo_campaign(root, {}, Lock())
    assert stale.value.status == 409
    assert not brand.with_name(".geo-campaign-suggestion.json").exists()


def test_geo_suggestion_handles_model_failure_and_releases_the_request_lock(geo_workspace, monkeypatch):
    root, _, _, brand, _, _ = geo_workspace

    def fail(**kwargs):
        raise RuntimeError("Private provider routing failure")

    monkeypatch.setattr(campaign_tool_replan, "bind_profile_scope", lambda home: nullcontext())
    monkeypatch.setattr(campaign_tool_replan, "call_llm", fail)
    with _workspace_http(root) as request:
        geo_request = request("/workspace/campaign-suggestions", b"{}")
        for _ in range(2):
            with pytest.raises(HTTPError) as failed:
                urlopen(geo_request, timeout=5)
            with failed.value as error:
                assert error.code == 502
                assert json.load(error) == {"message": "OMA couldn’t generate a complete GEO campaign suggestion. Try again."}

    assert not brand.with_name(".geo-campaign-suggestion.json").exists()


@pytest.mark.parametrize(("field", "value", "message"), [
    ("connectors", ["gmail"], "available tools and optional connectors"),
    ("toolsets", ["terminal"], "available tools and optional connectors"),
    ("fallback", " ", "concise text"),
])
def test_geo_model_cannot_add_unavailable_routes_or_skip_fallback(geo_workspace, monkeypatch, field, value, message):
    root, record, *_ = geo_workspace
    context = campaign_tool_replan.geo_suggestion_context(root.parent, [safe_load(record.read_text())])
    generated = _geo_model_reply()
    generated["tasks"]["ai-baseline"][field] = value

    def respond(**kwargs):
        return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=json.dumps(generated)))])

    monkeypatch.setattr(campaign_tool_replan, "bind_profile_scope", lambda home: nullcontext())
    monkeypatch.setattr(campaign_tool_replan, "call_llm", respond)
    with pytest.raises(ValueError, match=message):
        campaign_tool_replan.generate_geo_campaign_suggestion(root.parent, context)
