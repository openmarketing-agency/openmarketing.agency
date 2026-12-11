"""A resume after the campaign's tools change asks its orchestrator to review the plan, once."""

import io
import json

import pytest

from hermes_cli import kanban_db
from hermes_cli.config import atomic_config_replace, atomic_config_write
from hermes_cli.kanban_db_connect import connect_closing
from hermes_cli.oma_campaigns.plan_review import AUTHOR
from hermes_cli.oma_campaigns.source import read_mapping
from tests import oma_campaign_fixtures

bundle = oma_campaign_fixtures.bundle


@pytest.fixture
def campaign(bundle, capsys):
    home, source, main = bundle
    path = source / "campaigns/demo/config.yaml"
    atomic_config_write(path, {**read_mapping(path), "model": "provider/test-model", "integrations": ["gmail"]})
    assert main(["install", "demo"]) == 0
    capsys.readouterr()
    return home, path, main


def run(main, capsys, *argv, stdin=None, monkeypatch=None):
    if stdin is not None:
        monkeypatch.setattr("sys.stdin", io.StringIO(stdin))
    code = main(list(argv))
    captured = capsys.readouterr()
    return code, (json.loads(captured.out) if code == 0 else captured.err)


def review_cards():
    with connect_closing(board="campaign-demo") as conn:
        return [task for task in kanban_db.list_tasks(conn, assignee="demo__orchestrator") if task.created_by == AUTHOR]


def set_tools(path, tools):
    atomic_config_write(path, {**read_mapping(path), "integrations": tools})


def restart(main):
    assert main(["lifecycle", "demo", "paused"]) == 0
    assert main(["lifecycle", "demo", "resumed"]) == 0


def test_install_records_the_tools_the_plan_was_written_for(campaign, capsys):
    _, path, main = campaign
    assert read_mapping(path)["plan_tools_reviewed"] == {"gmail": None}
    assert main(["lifecycle", "demo", "resumed"]) == 0
    restart(main)
    assert review_cards() == []


def test_changed_tools_queue_one_review_card_for_the_orchestrator(campaign, capsys):
    _, path, main = campaign
    set_tools(path, ["slack"])
    assert main(["lifecycle", "demo", "resumed"]) == 0
    [card] = review_cards()
    assert card.assignee == "demo__orchestrator"
    assert "Added: Slack" in card.body and "Removed: Gmail" in card.body and "plan-save" in card.body

    # More edits and resumes while the card is open reuse it; it reads the current tools when it runs.
    set_tools(path, ["slack", "reddit"])
    restart(main)
    restart(main)
    assert len(review_cards()) == 1


def test_tools_changed_and_changed_back_need_no_review(campaign, capsys):
    _, path, main = campaign
    set_tools(path, ["gmail", "slack"])
    set_tools(path, ["gmail"])
    assert main(["lifecycle", "demo", "resumed"]) == 0
    assert review_cards() == []


def test_a_campaign_without_a_review_record_is_baselined_without_a_card(campaign, capsys):
    _, path, main = campaign
    record = read_mapping(path)
    del record["plan_tools_reviewed"], record["plan_tools_reviewed_at"]
    atomic_config_replace(path, {**record, "integrations": ["slack"]})
    assert main(["lifecycle", "demo", "resumed"]) == 0
    assert review_cards() == []
    assert read_mapping(path)["plan_tools_reviewed"] == {"slack": None}


def test_plan_save_marks_the_review_and_refuses_stale_reads(campaign, capsys, monkeypatch):
    _, path, main = campaign
    set_tools(path, ["slack"])
    code, read = run(main, capsys, "plan-tools", "demo")
    assert code == 0
    assert read["changes"] == {"added": ["slack"], "removed": ["gmail"], "source_changed": []}
    assert read["plans"] == ["Review evidence"]
    args = ("plan-save", "demo", "--reviewed", read["tools_digest"], "--revision", read["plans_revision"])

    set_tools(path, ["slack", "reddit"])
    code, error = run(main, capsys, *args, stdin="{}", monkeypatch=monkeypatch)
    assert code == 1 and "tools changed" in error
    set_tools(path, ["slack"])
    atomic_config_write(path, {**read_mapping(path), "plans": ["Edited in the Console"]})
    code, error = run(main, capsys, *args, stdin="{}", monkeypatch=monkeypatch)
    assert code == 1 and "plan changed" in error
    atomic_config_write(path, {**read_mapping(path), "plans": ["Review evidence"]})
    code, error = run(main, capsys, *args, stdin='{"plans": ["  "]}', monkeypatch=monkeypatch)
    assert code == 1 and "non-empty" in error

    code, saved = run(main, capsys, *args, stdin='{"plans": ["Post updates in Slack"]}', monkeypatch=monkeypatch)
    assert code == 1 and "--reason" in saved
    code, saved = run(main, capsys, *args, "--reason", "Gmail was replaced by Slack.",
                      stdin='{"plans": ["Post updates in Slack"]}', monkeypatch=monkeypatch)
    assert code == 0 and saved["plans_saved"]
    record = read_mapping(path)
    assert record["plans"] == ["Post updates in Slack"] and record["plan_tools_reviewed"] == {"slack": None}
    assert record["goals"] == ["Measure demand"]
    assert main(["lifecycle", "demo", "resumed"]) == 0
    assert review_cards() == []


def test_only_the_orchestrator_profile_reviews_its_plan(campaign, capsys, monkeypatch):
    home, _, main = campaign
    monkeypatch.setenv("HERMES_HOME", str(home / "profiles" / "demo__worker"))
    code, error = run(main, capsys, "plan-tools")
    assert code == 1 and "orchestrator" in error
    monkeypatch.setenv("HERMES_HOME", str(home / "profiles" / "demo__orchestrator"))
    code, read = run(main, capsys, "plan-tools")
    assert code == 0 and read["campaign_id"] == "demo"
    code, error = run(main, capsys, "plan-tools", "other")
    assert code == 1 and "orchestrator" in error
