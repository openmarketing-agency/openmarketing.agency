"""A campaign's monitoring plan picks what its owner needs from the sources it can read, and reaches the analyst."""

import json
from pathlib import Path

import pytest

from agent.runtime_scope import bind_profile_scope
from hermes_cli import kanban_db as kb
from hermes_cli.kanban_db_connect import connect_closing
from hermes_cli.oma_campaigns import monitoring
from hermes_cli.oma_campaigns.analytics_cron import PROMPT, _PREVIOUS_PROMPT, is_managed_job
from hermes_cli.oma_workspace import monitoring_plan
from hermes_cli.oma_workspace.errors import WorkspaceError
from hermes_yaml import safe_dump

CONFIG = {
    "id": "news", "name": "Weekly digest", "description": "A weekly issue for blog readers.",
    "orchestrator": "news__orchestrator", "agents": ["news__orchestrator", "news__publisher", "news__analyst"],
    "integrations": ["listmonk", "google-analytics", "linkedin"],
    "goals": ["Readers build a weekly habit; measure open and click rates and unsubscribes."],
    "plans": ["Send one issue a week to opted-in readers."],
    "integration_connections": {
        "listmonk": {"instance_id": "inst_0123456789ab", "app_id": "listmonk",
                     "deployment_id": "c50182ea-3944-48ed-86ba-37fd57f3cafc", "source": "oma-managed"},
        "composio": {"source": "composio", "integrations": ["google-analytics"]},
    },
}


def _measure(**changes):
    return {"id": "open-rate", "label": "Open rate", "question": "Are readers opening each issue?",
            "description": "Share of each issue's recipients who opened it.",
            "source": "listmonk", "metric": "open_rate", "unit": "ratio", "window": "per-send",
            "how": "views ÷ sent per campaign from GET /api/campaigns", "headline": True, **changes}


PLAN = {
    "summary": "Whether readers open and click each weekly issue, and whether the list is healthy.",
    "measures": [
        _measure(),
        _measure(id="click-rate", label="Click rate", metric="click_rate", question="Do readers click an item?"),
        _measure(id="unsubscribes", label="Unsubscribes", metric="unsubscribes", unit="count", headline=False,
                 question="Is the list shrinking?"),
        _measure(id="issues-sent", label="Issues published", source="oma-publications", metric="published",
                 unit="count", window="weekly", headline=False, question="Did this week's issue go out?"),
    ],
    "gaps": [{"label": "LinkedIn followers from the issue", "reason": "LinkedIn isn't connected."}],
}


@pytest.fixture
def home(tmp_path: Path) -> Path:
    campaign = tmp_path / "oma/campaigns/news"
    campaign.mkdir(parents=True)
    (campaign / "config.yaml").write_text(safe_dump(CONFIG), encoding="utf-8")
    for agent, name in (("news__orchestrator", "Orchestrator"), ("news__publisher", "Publisher")):
        record = tmp_path / "oma/agents" / agent
        record.mkdir(parents=True)
        (record / "config.yaml").write_text(safe_dump({"id": agent, "name": name, "description": f"{name} role."}))
    return tmp_path


def test_planner_sees_goals_connected_tools_and_team(home):
    ctx = monitoring.context(home, "news")
    assert ctx["campaign"]["goals"] == CONFIG["goals"] and ctx["campaign"]["plans"] == CONFIG["plans"]
    assert [(tool["id"], tool["connected"], tool["via"]) for tool in ctx["tools"]] == [
        ("listmonk", True, "oma-managed"), ("google-analytics", True, "composio"), ("linkedin", False, None)]
    assert "views (opens)" in ctx["tools"][0]["reports"]
    assert [agent["name"] for agent in ctx["team"]] == ["Orchestrator", "Publisher", "news__analyst"]
    assert monitoring.context_digest(ctx) == monitoring.context_digest(monitoring.context(home, "news"))


def test_plan_keeps_only_measures_a_connected_source_can_supply(home):
    ctx = monitoring.context(home, "news")
    plan = monitoring.validate(PLAN, ctx)
    assert [measure["id"] for measure in plan["measures"]] == ["open-rate", "click-rate", "unsubscribes", "issues-sent"]
    assert plan["gaps"] == PLAN["gaps"]
    for broken, problem in (
        ({**PLAN, "measures": [*PLAN["measures"][:3], _measure(id="followers", source="linkedin", headline=False)]},
         "not a connected tool"),
        ({**PLAN, "measures": PLAN["measures"][:2]}, "3 to 10"),
        ({**PLAN, "measures": [_measure(id=f"m{i}") for i in range(5)]}, "1 to 4"),
        ({**PLAN, "measures": [*PLAN["measures"][:3], _measure(headline=False)]}, "unique"),
        ({**PLAN, "measures": [*PLAN["measures"][:3], _measure(id="x", window="hourly", headline=False)]}, "window"),
        ({**PLAN, "summary": " "}, "summary"),
        ({**PLAN, "measures": [*PLAN["measures"][:3], _measure(id="weekly", source="oma-publications",
                                                                metric="published_per_week", headline=False)]},
         "saves only published and drafts_created"),
    ):
        with pytest.raises(monitoring.MonitoringError, match=problem):
            monitoring.validate(broken, ctx)
    assert monitoring.parse_reply("```json\n" + json.dumps(PLAN) + "\n```") == PLAN
    with pytest.raises(monitoring.MonitoringError, match="JSON"):
        monitoring.parse_reply("Here is the plan: {")


def test_start_writes_the_plan_once_and_hands_it_to_the_analyst(home, monkeypatch):
    replies = iter(["not json", json.dumps(PLAN), json.dumps(PLAN)])
    prompts, queued = [], []

    def complete(system, message):
        prompts.append((system, message))
        return next(replies)

    monkeypatch.setattr(monitoring, "queue_task", lambda home, campaign_id, plan: queued.append(plan) or "task-1")
    root = home / "oma"
    first = monitoring_plan._plan(root, "news", complete, replace=False)
    assert first["task_id"] == "task-1" and first["plan"]["task_id"] == "task-1"
    assert [plan["measures"] for plan in queued] == [first["plan"]["measures"]]
    assert prompts[0][0] == monitoring.SYSTEM_PROMPT and "Weekly digest" in prompts[0][1]
    assert "previous plan was rejected" in prompts[1][1]
    saved = monitoring.read_plan(home, "news")
    assert saved["measures"][0]["metric"] == "open_rate" and saved["context"] == monitoring.context_digest(
        monitoring.context(home, "news"))

    # Starting again with the same goals, tools and team keeps the plan and queues nothing.
    assert monitoring_plan._plan(root, "news", complete, replace=False) == {"plan": saved, "task_id": None}
    assert len(prompts) == 2 and len(queued) == 1
    # Asking for a new plan writes and queues one.
    monitoring_plan._plan(root, "news", complete, replace=True)
    assert len(prompts) == 3 and len(queued) == 2


def test_plan_that_stays_invalid_is_reported_not_saved(home):
    with pytest.raises(WorkspaceError, match="valid monitoring plan"):
        monitoring_plan._plan(home / "oma", "news", lambda system, message: "{}", replace=False)
    assert monitoring.read_plan(home, "news") is None
    assert monitoring_plan.read_campaign_plan(home / "oma", "news") == {"plan": None, "planning": False}
    with pytest.raises(WorkspaceError) as missing:
        monitoring_plan.read_campaign_plan(home / "oma", "other")
    assert missing.value.status == 404


def test_analyst_task_names_each_measure_and_how_to_save_it(home):
    plan = monitoring.save_plan(home, "news", monitoring.validate(PLAN, monitoring.context(home, "news")), "abc")
    body = monitoring._task_body(plan, "news")
    assert "**Open rate** (headline)" in body and "metric `open_rate` in `ratio`" in body
    assert "hermes --run-module hermes_cli.oma_campaigns analytics-collector-save news" in body
    assert "LinkedIn followers from the issue: LinkedIn isn't connected." in body
    assert "analytics-plan news" in body


def test_automatic_monitoring_cards_store_user_facing_summaries(home, monkeypatch):
    board = "campaign-news"
    monkeypatch.setattr(monitoring, "_analyst_board", lambda home, campaign_id: ("news__analyst", board))
    plan = monitoring.save_plan(home, "news", monitoring.validate(PLAN, monitoring.context(home, "news")), "abc")
    with bind_profile_scope(home, hydrate_secrets=False):
        kb.create_board(board)
        write = monitoring.queue_task(home, "news", plan)
        assert monitoring.queue_task(home, "news", plan) == write
        repair = monitoring.queue_repair(home, "news", [{"measure": "open-rate", "error": "No collector"}])
        with connect_closing(board=board) as conn:
            tasks = {task.id: task for task in kb.list_tasks(conn)}
            test_ids = kb.child_ids(conn, write)
            assert set(tasks) == {write, repair, *test_ids}
            [test] = test_ids
            assert tasks[write].user_summary == "Set up automatic data collection for the campaign's planned metrics."
            assert tasks[test].user_summary == "Check the collected numbers against their sources and save the first results."
            assert tasks[repair].user_summary == "Fix the missing or failing data collectors so campaign metrics update again."


def test_recurring_collection_follows_the_plan_and_keeps_older_jobs_managed(tmp_path, monkeypatch):
    assert "analytics-plan" in PROMPT and "analytics-plan" not in _PREVIOUS_PROMPT
    monkeypatch.setattr("hermes_cli.oma_campaigns.analytics_cron.analyst_profile", lambda path: True)
    job = {"id": "oma-campaign-analytics", "no_agent": False, "deliver": "local"}
    profile = tmp_path / "profiles/news__analyst"
    assert is_managed_job(profile, {**job, "prompt": PROMPT})
    assert is_managed_job(profile, {**job, "prompt": _PREVIOUS_PROMPT})
    assert not is_managed_job(profile, {**job, "prompt": "Do something else."})


def test_dashboard_request_carries_the_plan_for_the_owner(home, monkeypatch):
    from hermes_cli.oma_workspace import server

    monitoring.save_plan(home, "news", monitoring.validate(PLAN, monitoring.context(home, "news")), "abc")
    sent = {}
    monkeypatch.setattr(server, "default_agent_completion",
                        lambda root, system, message, **kwargs: sent.update(message=message) or "root = Dashboard([])")
    context = {"campaign_id": "news", "observations": [], "measurement_fields": []}
    server.generate_analytics(home / "oma", {"scope": "campaigns", "targetId": "news", "campaignIds": ["news"],
                                             "prompt": "Design it.", "observationContext": context})
    assert "Monitoring plan: what this campaign's owner needs" in sent["message"]
    brief = json.loads(sent["message"].split("\n\n")[-2])
    assert brief["measures"][0] == {key: PLAN["measures"][0][key] for key in
                                    ("label", "question", "source", "metric", "unit", "window", "headline")}


def test_starting_a_campaign_plans_its_monitoring(home, monkeypatch):
    from hermes_cli.oma_workspace import server

    started = []
    monkeypatch.setattr(server, "run_campaign_command",
                        lambda root, command, env, stdout, returncodes: stdout.write(b'{"id": "news", "state": "resumed"}'))
    monkeypatch.setattr(server, "plan_in_background", lambda root, campaign_id, complete: started.append(campaign_id))
    assert server.change_campaign_lifecycle(home / "oma", "news", {"state": "resumed"})["state"] == "resumed"
    assert started == ["news"]
    monkeypatch.setattr(server, "run_campaign_command",
                        lambda root, command, env, stdout, returncodes: stdout.write(b'{"id": "news", "state": "paused"}'))
    server.change_campaign_lifecycle(home / "oma", "news", {"state": "paused"})
    assert started == ["news"]


def test_a_plan_written_before_the_analyst_exists_reaches_it_on_start(home, monkeypatch):
    """Deploy plans at once so the dashboard is ready; the analyst's cards follow once it can take them."""
    installed, queued = [], []

    def queue(home, campaign_id, plan):
        if not installed:
            raise monitoring.MonitoringError("Install the campaign's analyst before queuing its monitoring work.")
        queued.append(plan)
        return "task-1"

    monkeypatch.setattr(monitoring, "queue_task", queue)
    def complete(system, message):
        return json.dumps(PLAN)

    root = home / "oma"
    first = monitoring_plan._plan(root, "news", complete, replace=False)
    assert first["task_id"] is None and "task_id" not in first["plan"]
    installed.append(True)
    started = monitoring_plan._plan(root, "news", complete, replace=False)
    assert started["task_id"] == "task-1" and started["plan"]["created_at"] == first["plan"]["created_at"]
    assert monitoring_plan._plan(root, "news", complete, replace=False)["task_id"] is None and len(queued) == 1


def test_deploying_a_campaign_plans_its_monitoring(home, monkeypatch):
    from hashlib import sha256

    from hermes_cli.oma_workspace import server

    record = home / "oma/campaigns/news/config.yaml"
    record.write_text(safe_dump({**CONFIG, "lifecycle_state": "paused"}), encoding="utf-8")
    started = []
    monkeypatch.setattr(server, "ensure_bundled_campaign_routing", lambda *args, **kwargs: True)
    monkeypatch.setattr(server, "run_campaign_command", lambda *args, **kwargs: None)
    monkeypatch.setattr(server, "plan_in_background", lambda root, campaign_id, complete: started.append(campaign_id))
    request = {"revision": sha256(record.read_bytes()).hexdigest(), "env": {}}
    server.sync_campaign_configuration(home / "oma", "news", request)
    assert started == []
    server.sync_campaign_configuration(home / "oma", "news", request, deploy=True)
    assert started == ["news"]
