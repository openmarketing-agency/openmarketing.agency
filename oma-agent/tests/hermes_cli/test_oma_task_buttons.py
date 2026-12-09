"""The Console's Stop, Mark done and Archive buttons go through the board's own transitions."""

from pathlib import Path

import pytest

from hermes_cli import kanban_db as kb
from hermes_cli.kanban_db_boards import create_board
from hermes_cli.kanban_db_connect import connect_closing
from hermes_cli.oma_workspace.server import WorkspaceError, update_workspace_task


@pytest.fixture
def board(tmp_path, monkeypatch):
    home = tmp_path / ".hermes"
    home.mkdir()
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    create_board("campaign-x")
    return "campaign-x"


def _task(board, **kwargs):
    with connect_closing(board=board) as conn:
        return kb.create_task(conn, title="Render previews", assignee="x__designer", **kwargs)


def _status(board, task_id):
    with connect_closing(board=board) as conn:
        return kb.get_task(conn, task_id).status


def test_stop_parks_a_ready_task_until_answered(board):
    task = _task(board)
    assert update_workspace_task(board, task, {"action": "stop", "author": "me@x.com"}) == {"status": "blocked"}
    with connect_closing(board=board) as conn:
        event = kb.latest_block_event(conn, task)["id"]
    resumed = update_workspace_task(board, task, {
        "action": "answer", "author": "me@x.com", "body": "Carry on.", "blockEvent": event})
    assert resumed["status"] == "ready"


def test_a_blocked_task_never_continues_without_an_answer(board):
    task = _task(board)
    update_workspace_task(board, task, {"action": "stop", "author": "me@x.com"})
    with pytest.raises(WorkspaceError) as refused:
        update_workspace_task(board, task, {"action": "unblock"})
    assert refused.value.status == 422 and _status(board, task) == "blocked"


def test_mark_done_and_archive(board):
    done, gone = _task(board), _task(board)
    assert update_workspace_task(board, done, {"action": "complete", "author": "me@x.com"}) == {"status": "done"}
    with connect_closing(board=board) as conn:
        assert "me@x.com" in (kb.get_task(conn, done).result or "")
    assert update_workspace_task(board, gone, {"action": "archive", "author": "me@x.com"}) == {"status": "archived"}
    with pytest.raises(WorkspaceError) as missing:
        update_workspace_task(board, gone, {"action": "stop", "author": "me@x.com"})
    assert missing.value.status == 404


def test_a_task_waiting_on_others_is_not_marked_done(board):
    parent = _task(board)
    child = _task(board, parents=[parent])
    with pytest.raises(WorkspaceError) as waiting:
        update_workspace_task(board, child, {"action": "complete", "author": "me@x.com"})
    assert waiting.value.status == 409 and _status(board, child) == "todo"


def test_unknown_actions_are_refused(board):
    task = _task(board)
    for request in ({"action": "delete", "author": "me"}, {"action": "stop"}, {"action": "stop", "author": ""}):
        with pytest.raises(WorkspaceError) as refused:
            update_workspace_task(board, task, request)
        assert refused.value.status == 422
