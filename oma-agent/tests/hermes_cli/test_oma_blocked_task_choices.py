"""A blocked task can offer answers; a person's pick resumes it with that answer in the worker's context."""

import json
from pathlib import Path

import pytest

from hermes_cli import kanban_db as kb
from hermes_cli import kanban_db_connect as kbc
from hermes_cli.oma_workspace.blocked_tasks import blocker
from hermes_cli.oma_workspace.server import WorkspaceError, update_workspace_task
from plugins.kanban.dashboard.plugin_api import _compact_task_detail
import tools.kanban_tools  # registers the kanban tools
from tools.registry import registry

BOARD = "default"
CHOICES = ["Use the blue logo", "Use the green logo"]


@pytest.fixture
def worker(monkeypatch, tmp_path):
    home = tmp_path / ".hermes"
    home.mkdir()
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.setenv("HERMES_PROFILE", "test-worker")
    monkeypatch.delenv("HERMES_SESSION_ID", raising=False)
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    kb._INITIALIZED_PATHS.clear()
    kb.init_db()
    with kbc.connect_closing() as conn:
        task_id = kb.create_task(conn, title="Pick a logo", assignee="test-worker")
        kb.claim_task(conn, task_id)
        run_id = kb._current_run_id(conn, task_id)
    monkeypatch.setenv("HERMES_KANBAN_TASK", task_id)
    monkeypatch.setenv("HERMES_KANBAN_RUN_ID", str(run_id))
    return task_id


def _block(**extra):
    return json.loads(registry.dispatch("kanban_block", {
        "reason": "Which logo should the launch post use?", "user_summary": "Needs a logo choice.", **extra}))


def _detail(task_id):
    with kbc.connect_closing() as conn:
        result = _compact_task_detail(conn, kb.get_task(conn, task_id))
    return result, blocker(result["task"], result)


def test_a_picked_answer_resumes_the_task_and_reaches_the_worker(worker):
    assert "error" not in _block(kind="needs_input", options=CHOICES)
    _, shown = _detail(worker)
    assert shown["block"]["options"] == CHOICES and shown["blockReason"]
    assert type(shown["block"]["at"]) is int and shown["block"]["at"] > 0, "when the task started waiting"

    picked = update_workspace_task(BOARD, worker, {
        "action": "choose", "author": "me@x.com", "option": 1, "blockEvent": shown["block"]["event"]})
    assert picked == {"status": "ready", "answer": f'Chose: "{CHOICES[1]}"'}
    with kbc.connect_closing() as conn:
        assert f'Chose: "{CHOICES[1]}"' in kb.build_worker_context(conn, worker)
    assert _detail(worker)[1]["block"] is None, "a resumed task offers no answers"


def test_own_instructions_continue_a_task_without_options(worker):
    assert "error" not in _block(kind="needs_input")
    event = _detail(worker)[1]["block"]["event"]
    instructions = "Skip the logo for now and post the text only."
    answered = update_workspace_task(BOARD, worker, {
        "action": "answer", "author": "me@x.com", "body": instructions, "blockEvent": event})
    assert answered["status"] == "ready"
    with kbc.connect_closing() as conn:
        assert instructions in kb.build_worker_context(conn, worker)


def test_a_stale_or_unknown_pick_changes_nothing(worker):
    _block(kind="needs_input", options=CHOICES)
    event = _detail(worker)[1]["block"]["event"]
    for request, status in (({"option": 0, "blockEvent": event + 1}, 409), ({"option": 2, "blockEvent": event}, 422),
                            ({"option": "0", "blockEvent": event}, 422)):
        with pytest.raises(WorkspaceError) as refused:
            update_workspace_task(BOARD, worker, {"action": "choose", "author": "me@x.com", **request})
        assert refused.value.status == status
    with pytest.raises(WorkspaceError) as empty:
        update_workspace_task(BOARD, worker, {"action": "answer", "author": "me@x.com", "body": "  ", "blockEvent": event})
    assert empty.value.status == 422
    with kbc.connect_closing() as conn:
        assert kb.get_task(conn, worker).status == "blocked"
        assert not any(comment.body.startswith("Chose:") for comment in kb.list_comments(conn, worker))


def test_a_single_complete_answer_can_be_offered(worker):
    assert "error" not in _block(kind="needs_input", options=["Keep the brand byline"])
    assert _detail(worker)[1]["block"]["options"] == ["Keep the brand byline"]


@pytest.mark.parametrize("extra", [
    {"kind": "dependency", "options": CHOICES},
    {"kind": "needs_input", "options": []},
    {"kind": "needs_input", "options": [f"Choice {n}" for n in range(6)]},
    {"kind": "needs_input", "options": ["Same", "same"]},
    {"kind": "needs_input", "options": ["x" * 81, "y"]},
])
def test_options_are_refused_unless_they_are_a_short_needs_input_list(worker, extra):
    assert "error" in _block(**extra)
    with kbc.connect_closing() as conn:
        assert kb.get_task(conn, worker).status == "running"
