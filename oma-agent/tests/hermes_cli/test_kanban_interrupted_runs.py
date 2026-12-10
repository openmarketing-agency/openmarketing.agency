"""A run stopped from outside is not the task's failure, and a task OMA stops says why in plain words.

Stopping or restarting the stack ends every running worker with exit 130 (SIGINT) or 143
(SIGTERM). Counting those against the failure breaker blocked cards that never failed,
and one stop hitting several workers at once read as a "systemic" crash. Only a long
interrupt-only streak blocks a card now. Whenever OMA does stop retrying, the ``gave_up``
event carries a sentence for the person, which the dashboard and chat alerts show.
"""

from __future__ import annotations

import time
from pathlib import Path

import pytest

from hermes_cli import kanban_db as kb
from hermes_cli import kanban_db_connect as kbc
from hermes_cli import kanban_db_dispatch as kbd
from hermes_cli.oma_workspace import attention
from hermes_cli.quiet_single_query import KANBAN_WORKER_EXIT_TRAILER
from plugins.kanban.dashboard.plugin_api import _compact_task_detail


@pytest.fixture
def kanban_home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    home = tmp_path / ".hermes"
    home.mkdir()
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setenv("HERMES_KANBAN_CRASH_GRACE_SECONDS", "0")
    monkeypatch.setattr(kb, "_pid_alive", lambda _pid: False)
    kbd._recent_worker_exits.clear()
    kb.init_db()
    return home


def _worker_exits(conn, tid: str, pid: int, rc: int) -> None:
    """Claim ``tid`` for a worker that already exited ``rc`` and left its exit trailer in the log."""
    host = kb._claimer_id().split(":", 1)[0]
    assert kb.claim_task(conn, tid, claimer=f"{host}:w{pid}")
    conn.execute("UPDATE tasks SET worker_pid=?, worker_started_at=NULL, started_at=? WHERE id=?",
                 (pid, int(time.time()) - 120, tid))
    conn.commit()
    log = kb.worker_log_path(tid)
    log.parent.mkdir(parents=True, exist_ok=True)
    with open(log, "a", encoding="utf-8") as f:
        f.write(f"Operation interrupted: waiting for model response\n{KANBAN_WORKER_EXIT_TRAILER}{rc}\n")


def _gave_up(conn, tid: str) -> dict:
    row = conn.execute("SELECT payload FROM task_events WHERE task_id=? AND kind='gave_up' ORDER BY id DESC LIMIT 1",
                       (tid,)).fetchone()
    return kb._json_dict(row["payload"]) if row else {}


@pytest.mark.parametrize("rc", [130, 143])
def test_an_interrupted_run_is_requeued_without_counting_a_failure(kanban_home, rc):
    with kbc.connect() as conn:
        tid = kb.create_task(conn, title="Repair the collectors", assignee="analyst")
        for attempt in range(kbd.DEFAULT_FAILURE_LIMIT + 1):
            _worker_exits(conn, tid, 71000 + attempt, rc)
            kbd.detect_crashed_workers(conn)
        task = kb.get_task(conn, tid)
        run = conn.execute("SELECT metadata FROM task_runs WHERE task_id=? ORDER BY id DESC LIMIT 1", (tid,)).fetchone()
        assert task.status == "ready", "more interrupts than the failure limit still leave the card runnable"
        assert task.consecutive_failures == 0
        assert kb._json_dict(run["metadata"]).get("interrupted") is True
        assert kbd._interrupt_streak(conn, tid) == 3


def test_a_stack_stop_that_interrupts_every_worker_is_not_a_systemic_crash(kanban_home):
    with kbc.connect() as conn:
        tids = [kb.create_task(conn, title=f"t{n}", assignee="a") for n in range(4)]
        for n, tid in enumerate(tids):
            _worker_exits(conn, tid, 72000 + n, 130)
        kbd.detect_crashed_workers(conn)
        assert [kb.get_task(conn, tid).status for tid in tids] == ["ready"] * 4
        assert not any(_gave_up(conn, tid) for tid in tids)


def test_a_task_that_keeps_being_interrupted_stops_with_a_plain_reason(kanban_home):
    with kbc.connect() as conn:
        tid = kb.create_task(conn, title="Repair the collectors", assignee="analyst")
        for attempt in range(kbd._INTERRUPT_LIMIT):
            _worker_exits(conn, tid, 73000 + attempt, 130)
            kbd.detect_crashed_workers(conn)
        assert kb.get_task(conn, tid).status == "blocked"
        payload = _gave_up(conn, tid)
        assert payload["interrupted"] == kbd._INTERRUPT_LIMIT
        assert payload["summary"] == ("The run was stopped before it finished 5 times in a row, "
                                      "for example by a restart, so OMA paused the task.")


def test_a_failing_task_says_why_it_stopped_on_the_board_and_in_alerts(kanban_home):
    with kbc.connect() as conn:
        tid = kb.create_task(conn, title="Repair the collectors", assignee="analyst")
        for attempt in range(kbd.DEFAULT_FAILURE_LIMIT):
            _worker_exits(conn, tid, 74000 + attempt, 1)
            kbd.detect_crashed_workers(conn)
        task = kb.get_task(conn, tid)
        assert task.status == "blocked"
        summary = "The run failed twice in a row, so OMA paused the task."
        assert _gave_up(conn, tid)["summary"] == summary
        assert _compact_task_detail(conn, task)["stop_summary"] == summary
        item = attention._task_item(conn, {"slug": "default", "name": "Default"}, task)
        assert item.list_reason == summary, "the chat alert leads with the plain reason, not the exit code"

        other = kb.create_task(conn, title="Still running", assignee="analyst")
        assert _compact_task_detail(conn, kb.get_task(conn, other))["stop_summary"] is None


@pytest.mark.parametrize("outcome, extra, words", [
    ("crashed", {"terminal_provider": True}, "The AI provider refused this agent's key or model"),
    ("crashed", {"protocol_violations": 3}, "without reporting a result 3 times in a row"),
    ("crashed", {"systemic": True, "sticky": True}, "The same error stopped several tasks at once"),
    ("timed_out", {}, "The run ran out of time twice in a row"),
    ("spawn_failed", {}, "OMA couldn't start the agent twice in a row"),
])
def test_each_stop_reason_has_its_own_words(outcome, extra, words):
    summary = kbd._stopped_summary(outcome, 2, extra)
    assert words in summary
    assert not any(token in summary for token in ("pid", "exit", "t_", "code"))
