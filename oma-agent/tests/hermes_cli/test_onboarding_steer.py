"""Guidance sent from the plan chat reaches the running onboarding plan revision as a steer."""

import pytest

from hermes_cli import kanban_db
from hermes_cli.kanban_db_connect import connect_closing
from hermes_cli.oma_workspace.errors import WorkspaceError
from hermes_cli.oma_workspace.onboarding import BOARD, steer_plan_revision
from tools import kanban_tools


class Worker:
    def __init__(self):
        self.steers = []

    def steer(self, text):
        self.steers.append(text)
        return True


def card(conn, key, status):
    task = kanban_db.create_task(conn, title=key, created_by=BOARD, idempotency_key=f"onboarding:{key}")
    conn.execute("UPDATE tasks SET status = ? WHERE id = ?", (status, task))
    return task


def poll(worker):
    kanban_tools._comment_poll_last_attempt = 0.0
    return kanban_tools.inject_new_comments_from_env(worker)


@pytest.fixture(autouse=True)
def board():
    kanban_db.create_board(BOARD)
    kanban_tools._comment_watermark.clear()


def test_guidance_steers_the_open_revision(monkeypatch):
    with connect_closing(board=BOARD) as conn:
        card(conn, "playbook", "done")
        card(conn, "plan-revision-1", "done")
        running = card(conn, "plan-revision-2", "running")
    monkeypatch.setenv("HERMES_KANBAN_BOARD", BOARD)
    monkeypatch.setenv("HERMES_KANBAN_TASK", running)
    monkeypatch.setenv("HERMES_PROFILE", "worker-bot")
    worker = Worker()
    assert poll(worker) is False  # The worker seeds its watermark as it starts.

    assert steer_plan_revision("the console user", "  Keep the newsletter, drop TikTok.  ") == {"steered": True}

    assert poll(worker) is True
    assert "the console user: Keep the newsletter, drop TikTok." in worker.steers[0]


def test_guidance_without_an_open_revision_is_refused():
    with pytest.raises(WorkspaceError) as missing:
        steer_plan_revision("the console user", "Drop TikTok.")
    assert missing.value.status == 409
    with connect_closing(board=BOARD) as conn:
        card(conn, "playbook", "running")
        done = card(conn, "plan-revision-1", "done")
    with pytest.raises(WorkspaceError) as finished:
        steer_plan_revision("the console user", "Drop TikTok.")
    assert finished.value.status == 409
    with pytest.raises(WorkspaceError) as empty:
        steer_plan_revision("the console user", "   ")
    assert empty.value.status == 400
    with connect_closing(board=BOARD) as conn:
        assert kanban_db.list_comments(conn, done) == []
