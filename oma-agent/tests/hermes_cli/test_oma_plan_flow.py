"""A campaign's plan flow: saved with the plan, checked against the format, dropped once the plan outgrows it,
and asked of the team lead whenever the plan has none."""

from hashlib import sha256
import copy
import io
import json

import pytest

from hermes_cli import kanban_db
from hermes_cli.config import atomic_config_replace, atomic_config_write
from hermes_cli.kanban_db_connect import connect_closing
from hermes_cli.oma_campaigns.plan_flow_card import AUTHOR
from hermes_cli.oma_campaigns.source import read_mapping
from hermes_cli.oma_workspace import server
from tests import oma_campaign_fixtures

bundle = oma_campaign_fixtures.bundle

FLOW = {
    "phases": [
        {"name": "Research", "when": "Weeks 0–2", "steps": [
            {"title": "Evidence", "agent": "worker", "glyph": "baseline", "from": [1]},
            {"title": "Gmail", "agent": "publisher", "tool": "gmail"},
        ]},
        {"name": "Decide", "steps": [{"title": "Go or no-go", "agent": "you", "glyph": "go-no-go"}]},
    ],
    "goal": "Know whether people want Demo.",
}


@pytest.fixture
def campaign(bundle, capsys):
    home, source, main = bundle
    path = source / "campaigns/demo/config.yaml"
    # Start from a plan without a flow, as campaigns made before plan flows are.
    config = {key: value for key, value in read_mapping(path).items() if key != "flow"}
    atomic_config_replace(path, {**config, "model": "provider/test-model", "integrations": ["gmail"]})
    assert main(["install", "demo"]) == 0
    capsys.readouterr()
    return home, source, path, main


def save(main, capsys, monkeypatch, payload):
    capsys.readouterr()
    assert main(["plan-tools", "demo"]) == 0
    read = json.loads(capsys.readouterr().out)
    monkeypatch.setattr("sys.stdin", io.StringIO(json.dumps(payload)))
    code = main(["plan-save", "demo", "--reviewed", read["tools_digest"], "--revision", read["plans_revision"]])
    captured = capsys.readouterr()
    return code, (json.loads(captured.out) if code == 0 else captured.err)


def console_record(home, path):
    return server.project("campaigns", path.read_bytes(), None, "demo", home=home)


def test_the_flow_saves_with_the_plan_and_reaches_the_console(campaign, capsys, monkeypatch):
    home, _, path, main = campaign
    assert "flow" not in console_record(home, path)
    code, saved = save(main, capsys, monkeypatch, {"plans": ["Review evidence", "Decide"], "flow": FLOW})
    assert code == 0 and saved["plans_saved"] and saved["flow_saved"]
    assert read_mapping(path)["flow"] == FLOW
    assert console_record(home, path)["flow"] == FLOW
    assert main(["plan-tools", "demo"]) == 0
    assert json.loads(capsys.readouterr().out)["flow"] == FLOW


@pytest.mark.parametrize(("change", "field"), [
    (lambda flow: flow["phases"][0]["steps"][0].update(title="A title far too long to read at a glance"), "title"),
    (lambda flow: flow["phases"][0]["steps"][0].pop("glyph"), "phases.0.steps.0"),
    (lambda flow: flow["phases"][0]["steps"][0].update(glyph="sparkles"), "glyph"),
    (lambda flow: flow["phases"][0]["steps"][0].update(colour="red"), "phases.0.steps.0"),
    # A card has no description; the plan text holds the details.
    (lambda flow: flow["phases"][0]["steps"][0].update(text="Collects dated evidence."), "phases.0.steps.0"),
])
def test_plan_save_refuses_a_flow_that_would_not_read_at_a_glance(campaign, capsys, monkeypatch, change, field):
    _, _, path, main = campaign
    flow = copy.deepcopy(FLOW)
    change(flow)
    code, error = save(main, capsys, monkeypatch, {"flow": flow})
    assert code == 1 and "invalid OMA campaign flow" in error and field in error
    assert "flow" not in read_mapping(path)


def test_a_flow_has_as_many_phases_and_cards_as_the_plan_needs(campaign, capsys, monkeypatch):
    _, _, path, main = campaign
    step = FLOW["phases"][0]["steps"][0]
    flow = {**FLOW, "phases": [{"name": f"Phase {n}", "steps": [step] * 10} for n in range(1, 7)]}
    code, saved = save(main, capsys, monkeypatch, {"flow": flow})
    assert code == 0 and saved["flow_saved"]
    assert sum(len(phase["steps"]) for phase in read_mapping(path)["flow"]["phases"]) == 60


def test_new_steps_without_a_new_flow_drop_the_old_one(campaign, capsys, monkeypatch):
    _, _, path, main = campaign
    assert save(main, capsys, monkeypatch, {"flow": FLOW})[1]["flow_saved"]
    assert read_mapping(path)["plans"] == ["Review evidence"]
    # A review that keeps the plan keeps its flow.
    code, kept = save(main, capsys, monkeypatch, {})
    assert code == 0 and not kept["flow_cleared"] and read_mapping(path)["flow"] == FLOW
    code, same = save(main, capsys, monkeypatch, {"plans": ["Review evidence"]})
    assert code == 0 and not same["flow_cleared"] and read_mapping(path)["flow"] == FLOW
    code, changed = save(main, capsys, monkeypatch, {"plans": ["Review evidence", "Post in Slack"]})
    assert code == 0 and changed["flow_cleared"]
    assert "flow" not in read_mapping(path)


def test_rewriting_goals_or_plans_in_the_console_drops_the_flow(campaign, capsys, monkeypatch):
    home, source, path, main = campaign
    save(main, capsys, monkeypatch, {"flow": FLOW})

    def edit(**changes):
        config = read_mapping(path)
        plan = {key: config[key] for key in ("name", "description", "goals", "plans")}
        request = {**plan, **changes, "revision": sha256(path.read_bytes()).hexdigest()}
        return server.update_campaign_plan(source, "demo", request)

    edit(name="Demo research")
    assert read_mapping(path)["flow"] == FLOW
    edit(goals=["Measure demand", "Find the buyers"])
    assert "flow" not in read_mapping(path)
    assert read_mapping(path)["goals"] == ["Measure demand", "Find the buyers"]
    assert "flow" not in console_record(home, path)


def flow_cards():
    with connect_closing(board="campaign-demo") as conn:
        return [task for task in kanban_db.list_tasks(conn) if task.created_by == AUTHOR]


def finish(task_id):
    with connect_closing(board="campaign-demo") as conn:
        kanban_db.complete_task(conn, task_id, summary="Done.")


def test_a_resume_asks_the_team_lead_for_a_missing_flow_once(campaign):
    *_, main = campaign
    assert flow_cards() == []
    assert main(["lifecycle", "demo", "resumed"]) == 0
    card, = flow_cards()
    assert card.assignee == "demo__orchestrator" and card.status == "ready"
    assert card.title == "Write the plan flow for the Plan tab"
    assert "references/plan-flow.md" in card.body and "plan-save" in card.body
    # Never a second card while one is open, nor again for the same plan once it's done.
    assert main(["lifecycle", "demo", "paused"]) == 0 and main(["lifecycle", "demo", "resumed"]) == 0
    assert len(flow_cards()) == 1
    finish(card.id)
    assert main(["lifecycle", "demo", "paused"]) == 0 and main(["lifecycle", "demo", "resumed"]) == 0
    assert [task.id for task in flow_cards()] == [card.id]


def test_a_campaign_with_a_flow_gets_no_card(campaign, capsys, monkeypatch):
    _, _, _, main = campaign
    save(main, capsys, monkeypatch, {"flow": FLOW})
    assert main(["lifecycle", "demo", "resumed"]) == 0
    assert flow_cards() == []


def test_a_running_campaign_is_asked_on_its_next_completed_task(campaign, capsys, monkeypatch):
    _, _, path, main = campaign
    save(main, capsys, monkeypatch, {"flow": FLOW})
    assert main(["lifecycle", "demo", "resumed"]) == 0
    # A campaign already running when this shipped has no flow and won't resume.
    atomic_config_replace(path, {key: value for key, value in read_mapping(path).items() if key != "flow"})
    with connect_closing(board="campaign-demo") as conn:
        task_id = kanban_db.create_task(conn, title="Check indexing", assignee="demo__worker", created_by="demo__orchestrator")
        claim = kanban_db.claim_task(conn, task_id, expect_assignee="demo__worker")
        assert kanban_db.complete_task(conn, task_id, summary="Indexed.", expected_run_id=claim.current_run_id)
    card, = flow_cards()
    assert card.assignee == "demo__orchestrator"


def test_new_plans_without_a_flow_ask_for_one(campaign, capsys, monkeypatch):
    _, source, path, main = campaign
    save(main, capsys, monkeypatch, {"flow": FLOW})
    assert main(["lifecycle", "demo", "resumed"]) == 0
    assert flow_cards() == []
    code, saved = save(main, capsys, monkeypatch, {"plans": ["Review evidence", "Post in Slack"]})
    assert code == 0 and saved["flow_cleared"]
    card, = flow_cards()
    finish(card.id)
    # A person rewriting the plan in the Console asks again, for the new plan.
    save(main, capsys, monkeypatch, {"flow": FLOW})
    config = read_mapping(path)
    server.update_campaign_plan(source, "demo", {
        **{key: config[key] for key in ("name", "description", "goals")}, "plans": ["Interview five buyers"],
        "revision": sha256(path.read_bytes()).hexdigest()})
    assert "flow" not in read_mapping(path)
    assert [task.status for task in flow_cards() if task.id != card.id] == ["ready"]


def test_a_campaign_saved_with_a_flow_in_the_older_format_still_loads_and_asks_for_a_new_flow(campaign, capsys,
                                                                                            monkeypatch):
    from hermes_cli.oma_campaigns.plan_flow_card import needs_flow

    _, _, path, main = campaign
    older = {"scope": "Free listings only.", "goal": {"text": "Know whether people want Demo."},
             "phases": [{"name": "Research", "steps": [
                 {"title": "Evidence", "text": "Collects dated evidence.", "agent": "worker", "glyph": "baseline",
                  "handoff": "Evidence"}]}]}
    atomic_config_replace(path, {**read_mapping(path), "flow": older})
    capsys.readouterr()
    assert main(["plan-tools", "demo"]) == 0
    assert json.loads(capsys.readouterr().out)["flow"] is None
    assert needs_flow(read_mapping(path))
    # Saving a new plan drops the old flow; the team lead is asked for one in the current format.
    code, saved = save(main, capsys, monkeypatch, {"plans": ["Review evidence", "Decide"]})
    assert code == 0 and saved["flow_cleared"] and "flow" not in read_mapping(path)
