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
        assert "wordpress-demo" in (tasks[0].body or "")
        assert "app.frontend" in (tasks[0].body or "")
        assert kb.archive_task(conn, task_id)
    assert publish({**record, "state": "recovered", "last_seen": 1700000060000}) == receipts[0]
    assert publish(record) == receipts[0]  # older retry cannot undo recovery
    with connect_closing(board="maintenance") as conn:
        task = kb.get_task(conn, task_id)
        assert task and task.status == "archived"
        assert "recovered" in (task.body or "")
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
