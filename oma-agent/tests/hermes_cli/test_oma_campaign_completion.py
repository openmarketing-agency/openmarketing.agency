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


def test_installed_orchestrator_can_use_the_connected_destination_without_reconfirmation(bundle):
    home, _, main = bundle
    assert main(["install", "demo"]) == 0
    soul = (home / f"profiles/{ORCHESTRATOR}/SOUL.md").read_text(encoding="utf-8")
    assert "use a suitable campaign-connected destination without asking again" in soul
    assert "do not substitute another destination" in soul


@pytest.fixture
def campaign(bundle):
    _, source, main = bundle
    config = source / "campaigns/demo/config.yaml"
    atomic_config_write(config, {**read_mapping(config), "model": "provider/test-model"})
    assert main(["install", "demo"]) == 0
    return main


def test_worker_completion_dispatches_a_plan_advancing_follow_up(campaign):
    assert campaign(["lifecycle", "demo", "resumed"]) == 0
    with connect_closing(board=BOARD) as conn:
        task_id = kb.create_task(conn, title="Check indexing", assignee=WORKER, created_by=ORCHESTRATOR)
        add_notify_sub(conn, task_id=task_id, platform="telegram", chat_id="chat", delivery_mode="notify+wake")
        claim = kb.claim_task(conn, task_id, expect_assignee=WORKER)
        assert claim is not None
        assert kb.complete_task(conn, task_id, summary="The sitemap is indexed.", expected_run_id=claim.current_run_id)
        assert not kb.complete_task(conn, task_id, summary="Replay.", expected_run_id=claim.current_run_id)

    with connect_closing(board=BOARD) as conn:
        follow_up, = [task for task in kb.list_tasks(conn) if task.id != task_id]
        assert follow_up.title.startswith("Follow up")
        assert follow_up.assignee == ORCHESTRATOR and follow_up.status == "ready"
        assert list_notify_subs(conn, follow_up.id) == []
        assert len(list_notify_subs(conn, task_id)) == 1
        turns = []

        def spawn(task, _workspace):
            turns.append((task, kb.build_worker_context(conn, task.id)))

        dispatch_once(conn, board=BOARD, spawn_fn=spawn)
        (claimed, context), = turns
        assert (claimed.id, claimed.assignee) == (follow_up.id, ORCHESTRATOR)
        assert task_id in context and "The sitemap is indexed." in context
        assert "campaign goals and plan" in context and "Queue the next" in context
        assert "today's local date" in context and "whose amount is met" in context
        assert "Blocked" in context and "human input" in context
        assert "Never ask a person to reconnect" in context and "scope or auth method" in context
        assert "no separate commercial-use approval" in context
        assert "clear CAPTCHAs and bot checks themselves" in context and "CapSolver" not in context
        assert "never a reason to skip a directory or board" in context and "one more round" in context
        assert "humanizer pass" in context and "person step as a to-do" in context
        assert "because its media is AI-made" in context and "never reuse media" in context
        assert "queue Reels" in context and "names only carousels" in context
        assert "preview profile-kit with a kit.json" in context
        assert kb.complete_task(conn, follow_up.id, summary="No work is due.", expected_run_id=claimed.current_run_id)
        assert {task.id for task in kb.list_tasks(conn)} == {task_id, follow_up.id}


@pytest.mark.parametrize("profile", [ORCHESTRATOR, WORKER])
def test_each_profile_runs_one_card_at_a_time(campaign, profile):
    assert campaign(["lifecycle", "demo", "resumed"]) == 0
    other = WORKER if profile == ORCHESTRATOR else ORCHESTRATOR
    with connect_closing(board=BOARD) as conn:
        cards = [kb.create_task(conn, title=f"Batch {n}", assignee=profile) for n in (1, 2, 3)]
        unrelated = kb.create_task(conn, title="Other role's card", assignee=other)
        spawned = []
        dispatch_once(conn, board=BOARD, spawn_fn=lambda task, _: spawned.append(task.id))
        running, = [task_id for task_id in spawned if task_id in cards]
        assert unrelated in spawned
        waiting = [kb.get_task(conn, task_id) for task_id in cards if task_id != running]
        assert [task.status for task in waiting if task] == ["ready", "ready"]
        assert kb.claim_task(conn, waiting[0].id if waiting[0] else "") is None

        current = kb.get_task(conn, running)
        assert current is not None
        assert kb.complete_task(conn, running, summary="Done.", expected_run_id=current.current_run_id)
        spawned.clear()
        dispatch_once(conn, board=BOARD, spawn_fn=lambda task, _: spawned.append(task.id))
        assert len([task_id for task_id in spawned if task_id in cards]) == 1


def test_completions_before_the_follow_up_starts_join_it(campaign):
    assert campaign(["lifecycle", "demo", "resumed"]) == 0
    with connect_closing(board=BOARD) as conn:
        first = kb.create_task(conn, title="Write Monday's post", assignee=WORKER)
        assert kb.complete_task(conn, first, summary="Monday's post is saved.")
        second = kb.create_task(conn, title="Write Tuesday's post", assignee=WORKER)
        add_notify_sub(conn, task_id=second, platform="telegram", chat_id="chat", delivery_mode="notify+wake")
        assert kb.complete_task(conn, second, summary="Tuesday's post is saved.")

        follow_up, = [task for task in kb.list_tasks(conn) if task.id not in {first, second}]
        assert set(kb.parent_ids(conn, follow_up.id)) == {first, second}
        assert list_notify_subs(conn, follow_up.id) == []
        assert any(second in comment.body for comment in kb.list_comments(conn, follow_up.id))
        context = kb.build_worker_context(conn, follow_up.id)
        assert "Monday's post is saved." in context and "Tuesday's post is saved." in context

        assert kb.claim_task(conn, follow_up.id, expect_assignee=ORCHESTRATOR) is not None
        third = kb.create_task(conn, title="Write Wednesday's post", assignee=WORKER)
        assert kb.complete_task(conn, third, summary="Wednesday's post is saved.")
        newer, = [task for task in kb.list_tasks(conn) if task.id not in {first, second, third, follow_up.id}]
        assert kb.parent_ids(conn, newer.id) == [third]


def test_follow_up_can_wait_for_human_input_without_holding_independent_work(campaign):
    assert campaign(["lifecycle", "demo", "resumed"]) == 0
    with connect_closing(board=BOARD) as conn:
        task_id = kb.create_task(conn, title="Prepare a video draft", assignee=WORKER)
        assert kb.complete_task(conn, task_id, summary="Video ready; no channel is connected.")
        follow_up, = [task for task in kb.list_tasks(conn) if task.id != task_id]
        claim = kb.claim_task(conn, follow_up.id, expect_assignee=ORCHESTRATOR)
        assert claim is not None
        assert kb.block_task(
            conn, follow_up.id, kind="needs_input", reason="Connect the campaign's YouTube channel.",
            expected_run_id=claim.current_run_id,
        )
        independent = kb.create_task(conn, title="Draft the next Instagram post", assignee=WORKER)
        kb.recompute_ready(conn)
        done = kb.get_task(conn, task_id)
        blocked = kb.get_task(conn, follow_up.id)
        assert done is not None and done.status == "done"
        assert blocked is not None and (blocked.status, blocked.block_kind) == ("blocked", "needs_input")
        assert kb.claim_task(conn, follow_up.id) is None
        assert kb.claim_task(conn, independent, expect_assignee=WORKER) is not None


@pytest.mark.parametrize(("board", "assignee", "author"), [
    ("default", WORKER, None), (BOARD, ORCHESTRATOR, None), (BOARD, "outsider", None),
    (BOARD, WORKER, "oma-completion-review"), (BOARD, WORKER, "oma-completion-follow-up"),
])
def test_unrelated_completions_do_not_queue_follow_ups(campaign, board, assignee, author):
    with connect_closing(board=board) as conn:
        task_id = kb.create_task(conn, title="Unrelated task", assignee=assignee, created_by=author)
        assert kb.complete_task(conn, task_id, summary="Done.")
        assert [task.id for task in kb.list_tasks(conn)] == [task_id]


def test_completion_while_paused_queues_follow_up_without_starting_it(campaign):
    with connect_closing(board=BOARD) as conn:
        task_id = kb.create_task(conn, title="Check indexing", assignee=WORKER)
        assert kb.complete_task(conn, task_id, summary="Manually confirmed.")
        follow_up, = [task for task in kb.list_tasks(conn) if task.id != task_id]
        assert kb.claim_task(conn, follow_up.id) is None
    assert campaign(["lifecycle", "demo", "resumed"]) == 0
    with connect_closing(board=BOARD) as conn:
        assert kb.claim_task(conn, follow_up.id, expect_assignee=ORCHESTRATOR) is not None


def test_control_mode_does_not_dispatch_the_automatic_follow_up(campaign):
    assert campaign(["mode", "demo", "control"]) == 0
    assert campaign(["lifecycle", "demo", "resumed"]) == 0
    with connect_closing(board=BOARD) as conn:
        task_id = kb.create_task(conn, title="Check indexing", assignee=WORKER)
        assert kb.complete_task(conn, task_id, summary="Manually confirmed.")
        follow_up, = [task for task in kb.list_tasks(conn) if task.id != task_id]
        assert kb.claim_task(conn, follow_up.id) is None
        turns = []
        result = dispatch_once(conn, board=BOARD, spawn_fn=lambda task, _: turns.append(task.id))
        assert not turns and not result.spawned
