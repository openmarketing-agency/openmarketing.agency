"""A teammate's block queues one orchestrator triage, which alone may unblock the cards it covers."""

import json

import pytest

from hermes_cli import kanban_db as kb
from hermes_cli.config import atomic_config_write
from hermes_cli.kanban_db_connect import connect_closing
from hermes_cli.kanban_db_dispatch import dispatch_once
from hermes_cli.oma_campaigns.block_triage import QUEUED_EVENT, TRIAGE_AUTHOR, triage_covers
from hermes_cli.oma_campaigns.source import read_mapping
from tests import oma_campaign_fixtures

bundle = oma_campaign_fixtures.bundle
BOARD = "campaign-demo"
ORCHESTRATOR, WORKER, PUBLISHER = oma_campaign_fixtures.DEMO_AGENTS


@pytest.fixture
def campaign(bundle):
    _, source, main = bundle
    config = source / "campaigns/demo/config.yaml"
    atomic_config_write(config, {**read_mapping(config), "model": "provider/test-model"})
    assert main(["install", "demo"]) == 0
    assert main(["lifecycle", "demo", "resumed"]) == 0
    return main


def _worker_blocks(conn, title, assignee=WORKER, kind="needs_input", reason="Needs the brand's press kit."):
    task_id = kb.create_task(conn, title=title, assignee=assignee)
    claim = kb.claim_task(conn, task_id, expect_assignee=assignee)
    assert claim is not None
    assert kb.block_task(conn, task_id, kind=kind, reason=reason, expected_run_id=claim.current_run_id)
    return task_id


def _triage_cards(conn):
    return [task for task in kb.list_tasks(conn) if task.created_by == TRIAGE_AUTHOR]


def _unblock_as(monkeypatch, triage_id, task_id):
    from tools import kanban_tools as kt

    monkeypatch.setenv("HERMES_KANBAN_BOARD", BOARD)
    monkeypatch.setenv("HERMES_KANBAN_TASK", triage_id)
    return json.loads(kt._handle_unblock({"task_id": task_id}))


def test_a_teammate_block_queues_one_triage_that_later_blocks_join(campaign):
    with connect_closing(board=BOARD) as conn:
        first = _worker_blocks(conn, "Write the launch post")
        second = _worker_blocks(conn, "Submit to directories", assignee=PUBLISHER)

        triage, = _triage_cards(conn)
        assert (triage.assignee, triage.status) == (ORCHESTRATOR, "ready")
        assert first in triage.title and first in (triage.body or "")
        assert any(second in comment.body for comment in kb.list_comments(conn, triage.id))
        assert kb.parent_ids(conn, first) == [] and kb.parent_ids(conn, second) == []
        for task_id in (first, second):
            assert kb.get_task(conn, task_id).status == "blocked"
            queued = [event for event in kb.list_events(conn, task_id) if event.kind == QUEUED_EVENT]
            assert [event.payload for event in queued] == [{"triage": triage.id}]

        spawned = []
        dispatch_once(conn, board=BOARD, spawn_fn=lambda task, _: spawned.append(task.id))
        assert spawned == [triage.id]
        third = _worker_blocks(conn, "Draft the newsletter")
        newer = [task for task in _triage_cards(conn) if task.id != triage.id]
        assert len(newer) == 1 and third in newer[0].title


@pytest.mark.parametrize("who", ["person", "orchestrator", "dependency"])
def test_blocks_that_need_no_triage_queue_none(campaign, who):
    with connect_closing(board=BOARD) as conn:
        if who == "person":
            task_id = kb.create_task(conn, title="Hold this", assignee=WORKER)
            assert kb.block_task(conn, task_id, kind="needs_input", reason="I'll decide later.")
        elif who == "orchestrator":
            _worker_blocks(conn, "Plan the quarter", assignee=ORCHESTRATOR)
        else:
            parent = kb.create_task(conn, title="Research", assignee=WORKER)
            child = kb.create_task(conn, title="Write", assignee=WORKER)
            claim = kb.claim_task(conn, child, expect_assignee=WORKER)
            kb.link_tasks(conn, parent, child, expected_child_run_id=claim.current_run_id)
            assert kb.block_task(conn, child, kind="dependency", reason="Wait for research.",
                                 expected_run_id=claim.current_run_id)
        assert _triage_cards(conn) == []


def test_other_boards_never_queue_triage(campaign):
    with connect_closing(board="default") as conn:
        _worker_blocks(conn, "Unrelated work")
        assert _triage_cards(conn) == []


def test_the_triage_run_unblocks_only_the_cards_it_covers(campaign, monkeypatch):
    with connect_closing(board=BOARD) as conn:
        covered = _worker_blocks(conn, "Write the launch post")
        triage, = _triage_cards(conn)
        unrelated = kb.create_task(conn, title="Person's hold", assignee=WORKER)
        assert kb.block_task(conn, unrelated, kind="needs_input", reason="Waiting on legal.")
        assert kb.claim_task(conn, triage.id, expect_assignee=ORCHESTRATOR) is not None

    refused = _unblock_as(monkeypatch, triage.id, unrelated)
    assert refused.get("ok") is not True
    assert _unblock_as(monkeypatch, triage.id, covered)["ok"] is True
    with connect_closing(board=BOARD) as conn:
        assert kb.get_task(conn, covered).status == "ready"
        assert kb.get_task(conn, unrelated).status == "blocked"


def test_an_ordinary_worker_still_cannot_unblock(campaign, monkeypatch):
    with connect_closing(board=BOARD) as conn:
        blocked = _worker_blocks(conn, "Write the launch post")
        other = kb.create_task(conn, title="Write another post", assignee=WORKER)
        assert kb.claim_task(conn, other, expect_assignee=WORKER) is not None

    assert _unblock_as(monkeypatch, other, blocked).get("ok") is not True
    with connect_closing(board=BOARD) as conn:
        assert kb.get_task(conn, blocked).status == "blocked"


def test_a_checked_card_is_not_checked_again_when_the_same_blocker_returns(campaign):
    with connect_closing(board=BOARD) as conn:
        task_id = _worker_blocks(conn, "Write the launch post")
        triage, = _triage_cards(conn)
        assert kb.claim_task(conn, triage.id, expect_assignee=ORCHESTRATOR) is not None
        assert triage_covers(conn, triage.id, task_id)
        assert kb.unblock_task(conn, task_id)

        claim = kb.claim_task(conn, task_id, expect_assignee=WORKER)
        assert kb.block_task(conn, task_id, kind="needs_input", reason="Still no press kit.",
                             expected_run_id=claim.current_run_id)
        assert [task.id for task in _triage_cards(conn)] == [triage.id]
        assert not triage_covers(conn, triage.id, task_id)
