"""The team lead learns from what happens and revises the campaign's goals and plan itself, with no schedule.

Covers ``plan-save`` revising goals with a stated reason and keeping what it replaced, the learnings it reads back,
the workspace projection the Console shows, and the "Learn from new results" card new measurements queue.
"""

import io
import json
import os

import pytest

from hermes_cli import kanban_db
from hermes_cli.config import atomic_config_write
from hermes_cli.kanban_db_connect import connect_closing
from hermes_cli.oma_campaigns.analytics import save_observations
from hermes_cli.oma_campaigns.block_triage import queue_block_triage
from hermes_cli.oma_campaigns.learning import LEARN_STEP, RESULTS_AUTHOR
from hermes_cli.oma_campaigns.source import read_mapping
from hermes_cli.oma_workspace import server
from tests import oma_campaign_fixtures

bundle = oma_campaign_fixtures.bundle


@pytest.fixture
def campaign(bundle, capsys):
    home, source, main = bundle
    path = source / "campaigns/demo/config.yaml"
    atomic_config_write(path, {**read_mapping(path), "model": "provider/test-model"})
    assert main(["install", "demo"]) == 0
    capsys.readouterr()
    return home, path, main


def run(main, capsys, *argv, stdin=None, monkeypatch=None):
    if stdin is not None:
        monkeypatch.setattr("sys.stdin", io.StringIO(stdin))
    code = main(list(argv))
    captured = capsys.readouterr()
    return code, (json.loads(captured.out) if code == 0 else captured.err)


def orchestrator_cards(author=None):
    with connect_closing(board="campaign-demo") as conn:
        return [task for task in kanban_db.list_tasks(conn, assignee="demo__orchestrator")
                if author is None or task.created_by == author]


def observation(day: str, source: str = "search_console", value: int = 10) -> dict:
    return {"source": source, "account": "example.com", "metric": "clicks", "period_start": day,
            "period_end": f"{day[:8]}{int(day[8:]) + 1:02d}", "dimensions": {}, "value": value, "unit": "count"}


def test_the_team_lead_revises_goals_with_a_reason_and_keeps_what_they_replaced(campaign, capsys, monkeypatch):
    home, path, main = campaign
    code, read = run(main, capsys, "plan-tools", "demo")
    assert code == 0 and read["learnings"] == "" and read["recent_changes"] == []
    args = ("plan-save", "demo", "--reviewed", read["tools_digest"], "--revision", read["plans_revision"])
    revised = json.dumps({"goals": ["Reach 40 trial sign-ups a month from search"], "plans": ["Write comparison pages"]})

    code, error = run(main, capsys, *args, stdin=revised, monkeypatch=monkeypatch)
    assert code == 1 and "--reason" in error and read_mapping(path)["goals"] == ["Measure demand"]

    # A person's goal edit after plan-tools is never overwritten.
    atomic_config_write(path, {**read_mapping(path), "goals": ["Edited in the Console"]})
    code, error = run(main, capsys, *args, "--reason", "r", stdin=revised, monkeypatch=monkeypatch)
    assert code == 1 and "plan changed" in error
    atomic_config_write(path, {**read_mapping(path), "goals": ["Measure demand"]})

    reason = "Comparison pages bring 3 of 4 trial sign-ups (GA4, last 30 days)."
    code, saved = run(main, capsys, *args, "--reason", reason, stdin=revised, monkeypatch=monkeypatch)
    assert code == 0 and saved["goals_saved"] and saved["plans_saved"] and saved["flow_cleared"]
    record = read_mapping(path)
    assert record["goals"] == ["Reach 40 trial sign-ups a month from search"]
    assert record["plans"] == ["Write comparison pages"] and "flow" not in record

    code, read = run(main, capsys, "plan-tools", "demo")
    assert [change["reason"] for change in read["recent_changes"]] == [reason]
    (path.parent / "learnings.md").write_text("- 2026-12-11 · Comparison pages convert best.\n", encoding="utf-8")
    code, read = run(main, capsys, "plan-tools", "demo")
    assert "Comparison pages convert best" in read["learnings"] and read["learnings_path"].endswith("learnings.md")

    # The Console sees the reason and what the revision replaced, to restore it on request.
    directory = os.open(path.parent, os.O_RDONLY)
    try:
        projected = server.project("campaigns", path.read_bytes(), directory, "demo", home=home)
    finally:
        os.close(directory)
    [change] = projected["planChanges"]
    assert change["reason"] == reason
    assert change["goals"] == ["Measure demand"] and change["plans"] == ["Review evidence"]
    assert "Comparison pages convert best" in projected["learnings"]


def test_a_flow_only_save_needs_no_reason_and_logs_nothing(campaign, capsys, monkeypatch):
    _, path, main = campaign
    code, read = run(main, capsys, "plan-tools", "demo")
    flow = {"flow": read["flow"]}
    code, saved = run(main, capsys, "plan-save", "demo", "--reviewed", read["tools_digest"], "--revision",
                      read["plans_revision"], stdin=json.dumps(flow), monkeypatch=monkeypatch)
    assert code == 0 and saved["flow_saved"] and not saved["goals_saved"]
    assert not (path.parent / "plan_changes.json").exists()


@pytest.mark.parametrize("damage", [b'[{"at": "2026-12', b"\xff\xfe not text"])
def test_an_unreadable_history_or_learnings_file_does_not_stop_the_team_lead(campaign, capsys, monkeypatch, damage):
    _, path, main = campaign
    (path.parent / "plan_changes.json").write_bytes(damage)
    (path.parent / "learnings.md").write_bytes(b"- 2026-12-11 \xff Reels beat stills.\n")
    code, read = run(main, capsys, "plan-tools", "demo")
    assert code == 0 and read["recent_changes"] == [] and "Reels beat stills." in read["learnings"]

    reason = "Reels bring twice the saves of stills (Instagram, last 30 days)."
    code, saved = run(main, capsys, "plan-save", "demo", "--reviewed", read["tools_digest"], "--revision",
                      read["plans_revision"], "--reason", reason,
                      stdin=json.dumps({"plans": ["Post two Reels a week"]}), monkeypatch=monkeypatch)
    assert code == 0 and saved["plans_saved"]
    code, read = run(main, capsys, "plan-tools", "demo")
    assert read["plans"] == ["Post two Reels a week"] and [c["reason"] for c in read["recent_changes"]] == [reason]


def test_new_results_wake_the_team_lead_once_per_newer_day(campaign, capsys):
    home, path, main = campaign
    save_observations(home, "demo", [observation("2026-12-01")])
    assert orchestrator_cards(RESULTS_AUTHOR) == []  # a paused campaign isn't woken

    assert main(["lifecycle", "demo", "resumed"]) == 0
    save_observations(home, "demo", [observation("2026-12-01", value=12)])
    [card] = orchestrator_cards(RESULTS_AUTHOR)
    assert card.title == "Learn from new results" and "2026-12-02" in card.body and LEARN_STEP in card.body

    # The same day again, or only OMA's own publication counts, is nothing new.
    save_observations(home, "demo", [observation("2026-12-01", value=13)])
    save_observations(home, "demo", [observation("2026-12-05", source="oma-publications")])
    assert len(orchestrator_cards(RESULTS_AUTHOR)) == 1

    # A newer day joins the card that hasn't started instead of queuing another.
    save_observations(home, "demo", [observation("2026-12-02")])
    [card] = orchestrator_cards(RESULTS_AUTHOR)
    with connect_closing(board="campaign-demo") as conn:
        assert any("2026-12-03" in comment.body for comment in kanban_db.list_comments(conn, card.id))
        kanban_db.complete_task(conn, card.id, result="Learned nothing new.")

    save_observations(home, "demo", [observation("2026-12-03")])
    assert len(orchestrator_cards(RESULTS_AUTHOR)) == 2


def test_every_card_oma_queues_for_the_team_lead_asks_it_to_learn(campaign, capsys):
    _, _, main = campaign
    assert main(["lifecycle", "demo", "resumed"]) == 0
    with connect_closing(board="campaign-demo") as conn:
        done = kanban_db.create_task(conn, title="Draft", assignee="demo__worker", created_by="test")
        blocked = kanban_db.create_task(conn, title="Post", assignee="demo__worker", created_by="test")
        kanban_db.complete_task(conn, done, result="Drafted.")  # queues the completion follow-up
        conn.execute("UPDATE tasks SET status = 'blocked' WHERE id = ?", (blocked,))
        queue_block_triage(conn, blocked)
    cards = orchestrator_cards()
    assert {card.created_by for card in cards} >= {"oma-completion-follow-up", "oma-block-triage"}
    assert all(LEARN_STEP in card.body for card in cards if card.created_by.startswith(("oma-completion", "oma-block")))
