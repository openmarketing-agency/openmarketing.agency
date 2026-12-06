"""Exercise completion handoffs through the campaign's real Kanban store."""

import pytest

from hermes_cli import kanban_db as kb
from hermes_cli.config import atomic_config_write
from hermes_cli.kanban_db_connect import connect_closing
from hermes_cli.kanban_db_dispatch import dispatch_once
from hermes_cli.kanban_db_notify import add_notify_sub, list_notify_subs
from hermes_cli.oma_campaigns.source import read_mapping
from tests import oma_campaign_fixtures

bundle = oma_campaign_fixtures.bundle
BOARD = "campaign-demo"
ORCHESTRATOR, WORKER, _ = oma_campaign_fixtures.DEMO_AGENTS


@pytest.fixture
def campaign(bundle):
    _, source, main = bundle
    config = source / "campaigns/demo/config.yaml"
    atomic_config_write(config, {**read_mapping(config), "model": "provider/test-model"})
    assert main(["install", "demo"]) == 0
    return main


def test_worker_completion_queues_orchestrator_review(campaign):
    assert campaign(["lifecycle", "demo", "resumed"]) == 0
    with connect_closing(board=BOARD) as conn:
        task_id = kb.create_task(conn, title="Check indexing", assignee=WORKER, created_by=ORCHESTRATOR)
        add_notify_sub(conn, task_id=task_id, platform="telegram", chat_id="chat", delivery_mode="notify+wake")
        claim = kb.claim_task(conn, task_id, expect_assignee=WORKER)
        assert claim is not None
        assert kb.complete_task(conn, task_id, summary="The sitemap is indexed.", expected_run_id=claim.current_run_id)
        assert not kb.complete_task(conn, task_id, summary="Replay.", expected_run_id=claim.current_run_id)

    with connect_closing(board=BOARD) as conn:
        review, = [task for task in kb.list_tasks(conn) if task.id != task_id]
        assert review.assignee == ORCHESTRATOR and review.status == "ready"
        assert list_notify_subs(conn, review.id) == []
        assert len(list_notify_subs(conn, task_id)) == 1
        turns = []

        def spawn(task, _workspace):
            turns.append((task, kb.build_worker_context(conn, task.id)))

        dispatch_once(conn, board=BOARD, spawn_fn=spawn)
        (claimed, context), = turns
        assert (claimed.id, claimed.assignee) == (review.id, ORCHESTRATOR)
        assert task_id in context and "The sitemap is indexed." in context
        assert kb.complete_task(conn, review.id, summary="Evidence checked.", expected_run_id=claimed.current_run_id)
        assert {task.id for task in kb.list_tasks(conn)} == {task_id, review.id}


@pytest.mark.parametrize(("board", "assignee"), [("default", WORKER), (BOARD, ORCHESTRATOR), (BOARD, "outsider")])
def test_unrelated_completions_do_not_queue_reviews(campaign, board, assignee):
    with connect_closing(board=board) as conn:
        task_id = kb.create_task(conn, title="Unrelated task", assignee=assignee)
        assert kb.complete_task(conn, task_id, summary="Done.")
        assert [task.id for task in kb.list_tasks(conn)] == [task_id]


def test_completion_while_paused_queues_review_without_starting_it(campaign):
    with connect_closing(board=BOARD) as conn:
        task_id = kb.create_task(conn, title="Check indexing", assignee=WORKER)
        assert kb.complete_task(conn, task_id, summary="Manually confirmed.")
        review, = [task for task in kb.list_tasks(conn) if task.id != task_id]
        assert kb.claim_task(conn, review.id) is None
    assert campaign(["lifecycle", "demo", "resumed"]) == 0
    with connect_closing(board=BOARD) as conn:
        assert kb.claim_task(conn, review.id, expect_assignee=ORCHESTRATOR) is not None


def test_control_mode_does_not_dispatch_the_automatic_review(campaign):
    assert campaign(["mode", "demo", "control"]) == 0
    assert campaign(["lifecycle", "demo", "resumed"]) == 0
    with connect_closing(board=BOARD) as conn:
        task_id = kb.create_task(conn, title="Check indexing", assignee=WORKER)
        assert kb.complete_task(conn, task_id, summary="Manually confirmed.")
        review, = [task for task in kb.list_tasks(conn) if task.id != task_id]
        assert kb.claim_task(conn, review.id) is None
        turns = []
        result = dispatch_once(conn, board=BOARD, spawn_fn=lambda task, _: turns.append(task.id))
        assert not turns and not result.spawned
