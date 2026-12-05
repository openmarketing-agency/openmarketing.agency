"""Native host publisher against the real Kanban board and database."""

from concurrent.futures import ThreadPoolExecutor
import argparse
from threading import Barrier
from uuid import uuid4

import pytest

from hermes_cli import kanban_db as kb
from hermes_cli.kanban_db_connect import connect_closing


@pytest.fixture
def installation(tmp_path, monkeypatch):
    home = tmp_path / "agent"
    profile = home / "profiles" / "maintenance"
    profile.mkdir(parents=True)
    (profile / "config.yaml").write_text("{}\n")
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.delenv("HERMES_KANBAN_DB", raising=False)
    monkeypatch.delenv("HERMES_KANBAN_BOARD", raising=False)
    return home


def incident(**overrides):
    return {
        "id": str(uuid4()), "source": "catalog", "target": "wordpress-demo",
        "app_id": "wordpress", "instance_id": "demo", "deployment_id": str(uuid4()),
        "first_seen": 1700000000000, "last_seen": 1700000030000, "occurrences": 2,
        "state": "open", "evidence": {"reason": "unhealthy"},
        "delivery": "pending", "task_id": None, **overrides,
    }


def test_racing_replay_updates_an_archived_card_without_reopening_it(installation):
    from hermes_cli.oma_maintenance import ensure, publish

    kb.create_board("campaign")
    kb.set_current_board("campaign")
    assert ensure() == ensure() == {"board": "maintenance"}
    assert kb.get_current_board() == "campaign"
    record = incident(evidence={"reason": "unhealthy", "services": [{"service": "app.frontend", "state": "running", "health": "unhealthy"}]})
    gate = Barrier(6)

    def send(_):
        gate.wait(timeout=10)
        return publish(record)

    with ThreadPoolExecutor(max_workers=6) as threads:
        receipts = list(threads.map(send, range(6)))
    task_id = receipts[0]["task_id"]
    assert receipts == [{"board": "maintenance", "task_id": task_id}] * 6
    with connect_closing(board="maintenance") as conn:
        tasks = kb.list_tasks(conn)
        assert [(t.id, t.status, t.assignee) for t in tasks] == [(task_id, "ready", "maintenance")]
        assert not tasks[0].skills
        assert "wordpress-demo" in (tasks[0].body or "")
        assert "app.frontend" in (tasks[0].body or "")
        assert tasks[0].user_summary == "Check the health of wordpress-demo and report what still needs attention."
        assert kb.archive_task(conn, task_id)
    assert publish({**record, "state": "recovered", "last_seen": 1700000060000}) == receipts[0]
    assert publish(record) == receipts[0]  # older retry cannot undo recovery
    with connect_closing(board="maintenance") as conn:
        task = kb.get_task(conn, task_id)
        assert task and task.status == "archived"
        assert "recovered" in (task.body or "")
        assert "recovery and no operator action is needed, complete the card" in (task.body or "")
        assert "the specific request in `user_summary`" in (task.body or "")
        assert conn.execute("SELECT COUNT(*) FROM tasks").fetchone()[0] == 1


def test_ensure_refuses_unmanaged_board_or_archived_managed_board(installation):
    from hermes_cli.oma_maintenance import MaintenanceError, ensure, publish

    kb.create_board("maintenance", name="Someone's own board")
    with pytest.raises(MaintenanceError, match="not managed"):
        ensure()
    with pytest.raises(MaintenanceError, match="not managed"):
        publish(incident())
    assert kb.read_board_metadata("maintenance")["name"] == "Someone's own board"
    kb.remove_board("maintenance", archive=False)
    ensure()
    kb.remove_board("maintenance")
    with pytest.raises(MaintenanceError, match="archived"):
        ensure()


def test_publisher_refuses_raw_evidence_and_foreign_card_key(installation):
    from hermes_cli.oma_maintenance import MaintenanceError, ensure, publish

    ensure()
    record = incident()
    with connect_closing(board="maintenance") as conn:
        foreign = kb.create_task(conn, title="Do not touch", idempotency_key=record["id"])
        with pytest.raises(MaintenanceError, match="card"):
            publish(record)
        with pytest.raises(MaintenanceError, match="evidence"):
            publish(incident(evidence={"reason": "unhealthy", "logs": "private"}))
        task = kb.get_task(conn, foreign)
        assert task and task.title == "Do not touch"
        assert conn.execute("SELECT COUNT(*) FROM tasks").fetchone()[0] == 1


def test_recovery_without_a_card_skips_catalog_but_queues_core_diagnostics(installation):
    from hermes_cli.oma_maintenance import ensure, publish

    ensure()
    assert publish(incident(state="recovered")) == {"board": "maintenance", "task_id": None}
    receipt = publish(incident(state="recovered", source="core", target="gateway", app_id=None,
                               deployment_id=None, evidence={"reason": "restart_limit"}))
    with connect_closing(board="maintenance") as conn:
        assert [(t.id, t.status) for t in kb.list_tasks(conn)] == [(receipt["task_id"], "ready")]


def test_alert_feed_reports_one_entry_per_open_host_incident(installation):
    from hermes_cli.oma_maintenance import IncidentAlert, ensure, publish, read_open_incident_alerts

    assert read_open_incident_alerts() == ()
    assert not kb.board_exists("maintenance")
    ensure()
    assert read_open_incident_alerts() == ()
    record = incident()
    receipt = publish(record)
    with connect_closing(board="maintenance") as conn:
        conn.execute("UPDATE tasks SET body = ? WHERE id = ?", ("Operator's private diagnostic notes", receipt["task_id"]))
        conn.commit()
    assert read_open_incident_alerts() == (IncidentAlert(record["id"], "wordpress-demo", "unhealthy"),)

    publish({**record, "occurrences": 3, "last_seen": 1700000060000, "evidence": {"reason": "restarting"}})
    assert read_open_incident_alerts() == (IncidentAlert(record["id"], "wordpress-demo", "restarting"),)
    publish({**record, "state": "recovered", "last_seen": 1700000090000})
    publish(record)  # An old outbox retry must not revive the recovered episode.
    assert read_open_incident_alerts() == ()


def test_alert_feed_requires_a_matching_managed_incident_card(installation):
    from hermes_cli.oma_maintenance import ensure, publish, read_open_incident_alerts

    ensure()
    record = incident()
    receipt = publish(record)
    with connect_closing(board="maintenance") as conn:
        conn.execute("UPDATE tasks SET created_by = ? WHERE id = ?", ("other-agent", receipt["task_id"]))
        conn.commit()
    assert read_open_incident_alerts() == ()


def test_parked_profile_does_not_accept_publications(installation):
    from hermes_cli.oma_maintenance import MaintenanceError, ensure, publish

    ensure()
    (installation / "profiles" / "maintenance" / "gateway.parked").touch()
    with pytest.raises(MaintenanceError, match="profile"):
        publish(incident())
    with connect_closing(board="maintenance") as conn:
        assert not kb.list_tasks(conn)


def test_native_operator_can_broker_legacy_default_board_maintenance_request(installation, monkeypatch):
    from hermes_cli.kanban import kanban_command
    from hermes_cli.oma_maintenance import ensure

    ensure()
    monkeypatch.setenv("OMA_MAINTENANCE_QUEUE", "1")
    args = argparse.Namespace(kanban_action="create", title="Manual review", board="default", assignee="maintenance",
                              body=None, workspace=None, created_by=None, tenant=None, priority=0, parent=[], json=True)
    assert kanban_command(args) == 0
    with connect_closing(board="maintenance") as conn:
        assert [t.title for t in kb.list_tasks(conn)] == ["Manual review"]
    with connect_closing(board="default") as conn:
        assert not kb.list_tasks(conn)


def test_fix_request_authorizes_and_requeues_the_incident_card(installation):
    from hermes_cli.oma_maintenance import MaintenanceError, ensure, publish, request_fix

    ensure()
    record = incident()
    task_id = publish(record)["task_id"]
    with pytest.raises(MaintenanceError, match="no longer on the Maintenance board"):
        request_fix(str(uuid4()), "Ana (telegram)")

    # Still queued or running: the authorization goes on the card for the current run.
    assert request_fix(record["id"], "Ana (telegram)") == "working"
    with connect_closing(board="maintenance") as conn:
        [comment] = kb.list_comments(conn, task_id)
        assert comment.author == "Ana (telegram)" and "smallest fix" in comment.body
        assert comment.user_summary == "Ana (telegram) authorized Maintenance to apply the smallest fix for this incident."
        assert "does not authorize destructive" in comment.body
        assert kb.block_task(conn, task_id, reason="Needs approval to restart wordpress-demo.")

    # Blocked for approval: the request unblocks it.
    assert request_fix(record["id"], "Ana (telegram)") == "queued"
    with connect_closing(board="maintenance") as conn:
        assert kb.get_task(conn, task_id).status != "blocked"
        conn.execute("UPDATE tasks SET status = 'done' WHERE id = ?", (task_id,))
        conn.commit()

    # Assessed and closed while still open: one fix card carries the authorization, once per episode.
    assert request_fix(record["id"], "Ana (telegram)") == "queued"
    assert request_fix(record["id"], "Ana (telegram)") == "queued"
    with connect_closing(board="maintenance") as conn:
        fixes = [task for task in kb.list_tasks(conn) if task.idempotency_key == f"{record['id']}:fix:{record['last_seen']}"]
        assert len(fixes) == 1 and fixes[0].assignee == "maintenance" and "smallest fix" in fixes[0].body
        assert fixes[0].user_summary == "Investigate the reported incident and apply the smallest authorized fix."
        assert not fixes[0].skills

    publish({**record, "state": "recovered", "last_seen": record["last_seen"] + 1})
    assert request_fix(record["id"], "Ana (telegram)") == "recovered"
