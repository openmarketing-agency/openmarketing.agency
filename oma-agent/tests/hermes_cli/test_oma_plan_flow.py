"""A campaign's plan flow: saved with the plan, checked against the format, dropped once the plan outgrows it."""

from hashlib import sha256
import copy
import io
import json

import pytest

from hermes_cli.config import atomic_config_write
from hermes_cli.oma_campaigns.source import read_mapping
from hermes_cli.oma_workspace import server
from tests import oma_campaign_fixtures

bundle = oma_campaign_fixtures.bundle

FLOW = {
    "scope": "Demand research for Demo. You make the call.",
    "phases": [
        {"name": "Research", "when": "Weeks 0–2", "steps": [
            {"title": "Evidence", "text": "Collects dated evidence of demand.", "agent": "worker", "glyph": "baseline",
             "handoff": "Evidence", "from": [1]},
            {"title": "Gmail", "text": "Sends the approved summary.", "agent": "publisher", "tool": "gmail",
             "repeat": "Every week"},
        ]},
        {"name": "Decide", "steps": [
            {"title": "Go or no-go", "text": "You decide from the summary.", "agent": "you", "glyph": "go-no-go"},
        ]},
    ],
    "goal": {"text": "Know whether people want Demo.", "measures": ["Sign-ups"]},
}


@pytest.fixture
def campaign(bundle, capsys):
    home, source, main = bundle
    path = source / "campaigns/demo/config.yaml"
    atomic_config_write(path, {**read_mapping(path), "model": "provider/test-model", "integrations": ["gmail"]})
    assert main(["install", "demo"]) == 0
    capsys.readouterr()
    return home, source, path, main


def save(main, capsys, monkeypatch, payload):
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
    (lambda flow: flow["phases"].extend({"name": name, "steps": [flow["phases"][0]["steps"][0]] * 6} for name in ("More", "Most")),
     "more than 12 steps"),
])
def test_plan_save_refuses_a_flow_that_would_not_read_at_a_glance(campaign, capsys, monkeypatch, change, field):
    _, _, path, main = campaign
    flow = copy.deepcopy(FLOW)
    change(flow)
    code, error = save(main, capsys, monkeypatch, {"flow": flow})
    assert code == 1 and "invalid OMA campaign flow" in error and field in error
    assert "flow" not in read_mapping(path)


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
