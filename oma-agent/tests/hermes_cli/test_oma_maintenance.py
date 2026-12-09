"""Native host publisher against the real Kanban board and database."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import select
import sqlite3
import subprocess
import sys
from threading import Barrier, Thread
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

import pytest

from hermes_cli import kanban_db as kb
from hermes_cli.kanban_db_connect import connect_closing
from tests.tools._child_env_fixtures import observe_terminal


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
        assert "`kanban_complete`" in (task.body or "")
        assert "`user_summary`" in (task.body or "")
        assert "hermes_cli.oma_maintenance recover" not in (task.body or "")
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


@pytest.mark.parametrize("follow_up", [False, True])
def test_persistent_catalog_exit_card_refreshes_legacy_guidance_in_place(installation, follow_up):
    from hermes_cli.oma_maintenance import ensure, publish

    ensure()
    record = incident(evidence={"reason": "exited", "services": [{"service": "app", "state": "exited", "exit_code": 0}]})
    task_id = publish(record)["task_id"]
    legacy = "This snapshot alone does not authorize remediation. Do not copy raw logs."
    fix_id = None
    with connect_closing(board="maintenance") as conn:
        assert kb.complete_task(conn, task_id, result="Diagnosed the outage; no fix applied.")
        conn.execute("UPDATE oma_incidents SET body = ? WHERE incident_id = ?", (legacy, record["id"]))
        conn.execute("UPDATE tasks SET body = ? WHERE id = ?", (legacy + "\n\nOperator note in the body.", task_id))
        conn.commit()
        kb.add_comment(conn, task_id, "operator", "Operator comment in the activity log.")
        if follow_up:
            fix_id = kb.create_task(conn, title="Fix WordPress", assignee="maintenance", created_by="oma-incident-monitor-v1",
                                    idempotency_key=f"{record['id']}:fix:{record['last_seen']}")
    delivered = {**record, "task_id": task_id, "delivery": "delivered"}
    assert publish(delivered) == {"board": "maintenance", "task_id": task_id}
    command = f"hermes --run-module hermes_cli.oma_maintenance recover {record['id']}"
    with connect_closing(board="maintenance") as conn:
        task = kb.get_task(conn, task_id)
        [comment] = kb.list_comments(conn, task_id)
        assert task and task.status == ("done" if follow_up else "ready")
        assert task.result == "Diagnosed the outage; no fix applied."
        if fix_id:
            fix = kb.get_task(conn, fix_id)
            assert fix and fix.status == "ready"
        else:
            assert task.completed_at is None
            assert kb.complete_task(conn, task_id, result="Fresh assessment complete.")
    assert task.id == task_id and comment.body == "Operator comment in the activity log."
    assert task and (body := task.body)
    assert legacy not in body and "Operator note in the body." in body
    assert command in body
    assert "without per-incident approval" in body
    assert "persistent exits, including exit code 0" in body
    assert "`started`" in body and "run the same command again" in body
    assert "`healthy`" in body and "current Docker probe" in body
    assert "intended to be stopped" in body
    assert "`kanban_complete`" in body and "`kanban_block`" in body and "`user_summary`" in body
    publish(delivered)
    with connect_closing(board="maintenance") as conn:
        settled = kb.get_task(conn, task_id)
        assert settled and settled.status == "done"


@pytest.mark.parametrize("overrides", [{"source": "core"}, {"source": "infrastructure"},
                                      {"app_id": None}, {"instance_id": None}, {"deployment_id": None}])
def test_cards_without_catalog_deployment_identity_have_no_recover_command(installation, overrides):
    from hermes_cli.oma_maintenance import ensure, publish

    ensure()
    task_id = publish(incident(**overrides))["task_id"]
    with connect_closing(board="maintenance") as conn:
        task = kb.get_task(conn, task_id)
    assert task and task.body and "hermes_cli.oma_maintenance recover" not in task.body


def test_tunnel_incident_card_hands_the_connector_restart_to_the_operator(installation):
    from hermes_cli.oma_maintenance import ensure, publish

    ensure()
    task_id = publish(incident(source="infrastructure", target="tunnel", app_id=None, instance_id=None,
                               deployment_id=None, evidence={"reason": "tunnel_unreachable"}))["task_id"]
    with connect_closing(board="maintenance") as conn:
        task = kb.get_task(conn, task_id)
    assert task and task.body
    assert "reason: `tunnel_unreachable`" in task.body
    assert "`oma tunnel start`" in task.body and "hermes_cli.oma_maintenance recover" not in task.body


def test_alert_feed_reports_only_open_blocked_host_incidents(installation):
    from hermes_cli.oma_maintenance import IncidentAlert, ensure, publish, read_open_incident_alerts, request_fix

    assert read_open_incident_alerts() == ()
    assert not kb.board_exists("maintenance")
    ensure()
    assert read_open_incident_alerts() == ()
    record = incident()
    receipt = publish(record)
    task_id = receipt["task_id"]
    assert read_open_incident_alerts() == ()  # Queued work is not an escalation.
    with connect_closing(board="maintenance") as conn:
        assert kb.claim_task(conn, task_id)
        conn.execute("UPDATE tasks SET body = ? WHERE id = ?", ("Operator's private diagnostic notes", task_id))
        conn.commit()
        assert read_open_incident_alerts() == ()  # Nor is running work.
        assert kb.block_task(conn, task_id, reason="Host access is unavailable.")
        block_event = kb.latest_block_event(conn, task_id)
        assert block_event
        block_id = block_event["id"]
    assert read_open_incident_alerts() == (IncidentAlert(record["id"], "wordpress-demo", "unhealthy", block_id),)

    publish({**record, "occurrences": 3, "last_seen": 1700000060000, "evidence": {"reason": "restarting"}})
    assert read_open_incident_alerts() == (IncidentAlert(record["id"], "wordpress-demo", "restarting", block_id),)
    assert request_fix(record["id"], "Ana", expected_block_event_id=block_id) == "queued"
    assert read_open_incident_alerts() == ()
    with connect_closing(board="maintenance") as conn:
        assert kb.block_task(conn, task_id, reason="Host access is still unavailable.")
    publish({**record, "state": "recovered", "last_seen": 1700000090000})
    publish(record)  # An old outbox retry must not revive the recovered episode.
    assert read_open_incident_alerts() == ()


def test_alert_feed_requires_a_matching_managed_incident_card(installation):
    from hermes_cli.oma_maintenance import ensure, publish, read_open_incident_alerts

    ensure()
    record = incident()
    receipt = publish(record)
    with connect_closing(board="maintenance") as conn:
        assert kb.block_task(conn, receipt["task_id"], reason="Needs operator input.")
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


def test_fix_request_records_the_retry_without_authorizing_disruptive_changes(installation):
    from hermes_cli.oma_maintenance import MaintenanceError, ensure, publish, request_fix

    ensure()
    record = incident()
    task_id = publish(record)["task_id"]
    with pytest.raises(MaintenanceError, match="no longer on the Maintenance board"):
        request_fix(str(uuid4()), "Ana (telegram)", expected_block_event_id=1)

    with connect_closing(board="maintenance") as conn:
        assert kb.block_task(conn, task_id, reason="Needs host diagnostics for wordpress-demo.")
        block_event = kb.latest_block_event(conn, task_id)
        assert block_event
        block_id = block_event["id"]
    assert request_fix(record["id"], "Ana (telegram)", expected_block_event_id=block_id) == "queued"
    with connect_closing(board="maintenance") as conn:
        [comment] = kb.list_comments(conn, task_id)
        assert comment.author == "Ana (telegram)" and "smallest fix" in comment.body
        assert comment.user_summary == "Ana (telegram) asked Maintenance to try the smallest safe fix for this incident."
        assert "does not authorize destructive" in comment.body
        assert "restarting healthy or unknown services" in comment.body
        task = kb.get_task(conn, task_id)
        assert task and task.status == "ready"

    publish({**record, "state": "recovered", "last_seen": record["last_seen"] + 1})
    assert request_fix(record["id"], "Ana (telegram)", expected_block_event_id=block_id) == "recovered"


def _pin_card_worker(env, task, workspace):
    env.update(HERMES_KANBAN_TASK=task.id, HERMES_KANBAN_RUN_ID=str(task.current_run_id),
               HERMES_KANBAN_CLAIM_LOCK=task.claim_lock, HERMES_KANBAN_BOARD="maintenance",
               HERMES_KANBAN_DB=str(kb.kanban_db_path("maintenance")), HERMES_KANBAN_WORKSPACE=str(workspace))


@pytest.fixture
def running_case(installation):
    from hermes_cli.kanban_db_workspace import resolve_workspace, set_workspace_path
    from hermes_cli.oma_maintenance import ensure, publish

    ensure()
    record = incident(evidence={"reason": "exited", "services": [{"service": "app", "state": "exited", "exit_code": 0}]})
    task_id = publish(record)["task_id"]
    with connect_closing(board="maintenance") as conn:
        task = kb.claim_task(conn, task_id)
        assert task is not None
        workspace = resolve_workspace(task, board="maintenance")
        set_workspace_path(conn, task.id, workspace)
    return record, task, workspace


@pytest.mark.platforms("posix")
def test_host_gate_holds_the_exact_live_kanban_run_until_dispatch(running_case, monkeypatch):
    from agent.delegation_context import RECOVERY_TICKET_ENV
    from gateway import session_kanban
    from hermes_cli.kanban_db_dispatch import _set_worker_pid
    from hermes_cli.oma_maintenance import MaintenanceError, recovery_gate

    record, task, workspace = running_case
    path = kb.kanban_db_path("maintenance")
    monkeypatch.setattr(session_kanban, "_watch_submitter", lambda *_: None)

    def bind(current):
        with connect_closing(board="maintenance") as conn:
            _set_worker_pid(conn, current.id, os.getpid(), run_id=current.current_run_id, claim_lock=current.claim_lock)
        context = {"task_id": current.id, "board": "maintenance", "db": str(path), "run_id": current.current_run_id,
                   "claim_lock": current.claim_lock, "workspace": str(workspace), "workspaces_root": str(workspace.parent),
                   "profile": "maintenance", "branch": None, "tenant": None, "goal_mode": False,
                   "max_runtime_seconds": None, "maintenance_slot": True, "oma_monitor_incident": True}
        with monkeypatch.context() as cwd, patch.dict(os.environ):
            cwd.chdir(workspace)
            slot = session_kanban.bind_worker_context({"policy": {"source": "kanban", "kanban_json": json.dumps(context)}})
            assert slot is not None
            with slot:
                return os.environ[RECOVERY_TICKET_ENV]

    def proof(ticket):
        return {"incident_id": record["id"], "task_id": task.id, "ticket": ticket}

    old_ticket = bind(task)
    command = [sys.executable, "-m", "hermes_cli.oma_maintenance", "gate-recovery"]
    with subprocess.Popen(command, text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as broker:
        assert broker.stdin and broker.stdout
        try:
            broker.stdin.write(json.dumps(proof(old_ticket)) + "\n")
            broker.stdin.flush()
            assert select.select([broker.stdout], [], [], 5)[0], "broker did not respond"
            assert broker.stdout.readline() == "ready\n"
            with closing(sqlite3.connect(path, timeout=0)) as contender:
                with pytest.raises(sqlite3.OperationalError, match="locked"):
                    contender.execute("BEGIN IMMEDIATE")
            broker.stdin.close()
            assert broker.wait(timeout=5) == 0
        finally:
            if broker.poll() is None:
                broker.kill()
    with connect_closing(board="maintenance") as conn:
        assert kb.block_task(conn, task.id, kind="needs_input", reason="The prior run stopped.")
    with pytest.raises(MaintenanceError, match="active managed Maintenance card"):
        with recovery_gate(proof(old_ticket)):
            pytest.fail("a stopped run must not be admitted")
    with connect_closing(board="maintenance") as conn:
        assert kb.unblock_task(conn, task.id)
        current = kb.claim_task(conn, task.id)
        assert current and current.current_run_id != task.current_run_id
    new_ticket = bind(current)
    assert old_ticket != new_ticket
    with pytest.raises(MaintenanceError, match="active managed Maintenance card"):
        with recovery_gate(proof(old_ticket)):
            pytest.fail("a previous run's ticket must not follow the card")
    with recovery_gate(proof(new_ticket)):
        pass


@pytest.fixture
def recovery_terminal(installation, running_case, monkeypatch):
    from agent.delegation_context import RECOVERY_TICKET_ENV
    from gateway.session_managed_worker import _worker_env
    from tools.environments import local

    profile = installation / "profiles" / "maintenance"
    monkeypatch.setenv("HOME", str(installation))
    monkeypatch.setenv("OMA_APP_MANAGER_URL", "http://127.0.0.1:8644")
    monkeypatch.setenv("OMA_APP_MANAGER_RECOVERY_KEY_FILE", str(installation / "fixture.key"))
    worker_env = _worker_env(SimpleNamespace(profile_id=str(profile)))
    assert worker_env is not None
    _, task, workspace = running_case
    _pin_card_worker(worker_env, task, workspace)
    worker_env[RECOVERY_TICKET_ENV] = "ef" * 32
    for name in os.environ.keys() - worker_env.keys():
        monkeypatch.delenv(name)
    for name, value in worker_env.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setattr(local, "_read_terminal_shell_init_config", lambda: ([], False))
    terminal = local.LocalEnvironment(cwd=str(workspace), timeout=45)
    try:
        yield terminal
    finally:
        terminal.cleanup()


def test_routed_worker_recovery_env_survives_the_real_local_terminal(installation, running_case, recovery_terminal):
    from agent.delegation_context import RECOVERY_TICKET_ENV
    from agent.redact import redact_terminal_output

    _, _, workspace = running_case
    ticket = "ef" * 32
    expected = {"OMA_APP_MANAGER_URL": "http://127.0.0.1:8644",
                "OMA_APP_MANAGER_RECOVERY_KEY_FILE": str(installation / "fixture.key"),
                "HERMES_HOME": str(installation / "profiles" / "maintenance"),
                "HERMES_KANBAN_BOARD": "maintenance", "HERMES_KANBAN_DB": str(kb.kanban_db_path("maintenance")),
                "HERMES_KANBAN_WORKSPACE": str(workspace), "HERMES_KANBAN_TASK": None,
                "HERMES_KANBAN_RUN_ID": None, "HERMES_KANBAN_CLAIM_LOCK": None,
                RECOVERY_TICKET_ENV: ticket}
    assert observe_terminal(recovery_terminal, expected) == expected
    assert ticket not in redact_terminal_output(f"{RECOVERY_TICKET_ENV}={ticket}", "env", force=True)


@pytest.fixture
def recovery_shell(installation, running_case, monkeypatch):
    from agent.delegation_context import RECOVERY_TICKET_ENV, delegated_child_subprocess_env

    record, task, workspace = running_case
    worker_env = dict(os.environ, HERMES_HOME=str(installation / "profiles" / "maintenance"))
    _pin_card_worker(worker_env, task, workspace)
    shell_env = delegated_child_subprocess_env(worker_env)
    for name, value in shell_env.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setenv(RECOVERY_TICKET_ENV, "ef" * 32)
    return record, task


def test_recover_post_returns_started_then_healthy_even_after_recovered_publication(
        installation, recovery_shell, monkeypatch, capsys):
    from agent.delegation_context import DELEGATED_CHILD_ENV_MARKER
    from hermes_cli.oma_maintenance import main, publish

    record, task = recovery_shell
    key = "ab" * 32
    key_file = installation / "recovery.key"
    key_file.write_text(key)
    key_file.chmod(0o600)
    monkeypatch.setenv("OMA_APP_MANAGER_RECOVERY_KEY_FILE", str(key_file))
    statuses = iter(("started", "healthy"))
    requests = []

    class Bridge(BaseHTTPRequestHandler):
        def do_POST(self):
            payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            requests.append((self.path, self.headers.get("Authorization"), payload))
            self.send_response(200)
            self.end_headers()
            self.wfile.write(json.dumps({"status": next(statuses)}).encode())

        def log_message(self, format, *args):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Bridge) as bridge:
        monkeypatch.setenv("OMA_APP_MANAGER_URL", f"http://127.0.0.1:{bridge.server_port}")
        serving = Thread(target=bridge.serve_forever)
        serving.start()
        try:
            for status in ("started", "healthy"):
                assert main(["recover", record["id"]]) == 0
                output = capsys.readouterr()
                assert not output.err and json.loads(output.out) == {"status": status}
                if status == "started":
                    with monkeypatch.context() as publisher:
                        publisher.delenv(DELEGATED_CHILD_ENV_MARKER)
                        publish({**record, "state": "recovered", "last_seen": record["last_seen"] + 1})
        finally:
            bridge.shutdown()
            serving.join(timeout=5)
    assert requests == [(f"/incidents/{record['id']}/recover", f"Bearer {key}", {"ticket": "ef" * 32})] * 2
    with connect_closing(board="maintenance") as conn:
        stored = kb.get_task(conn, task.id)
    assert stored and stored.status == "running"  # The agent, not the helper, settles the card.


@pytest.mark.parametrize("args", [[], ["extra"]])
def test_recover_requires_exactly_one_incident_id(args):
    from hermes_cli.oma_maintenance import main

    if args:
        args = [str(uuid4()), *args]
    with pytest.raises(SystemExit, match="2"):
        main(["recover", *args])


@pytest.mark.parametrize("case,diagnostic", [("bad-id", "UUID"), ("off-board", "Maintenance card"),
                                            ("outside-worker", "Maintenance card"), ("wrong-task", "Maintenance card"),
                                            ("blocked", "Maintenance card"), ("unmanaged", "not managed")])
def test_recover_refuses_outside_its_managed_running_card(recovery_shell, monkeypatch, capsys, case, diagnostic):
    from hermes_cli.oma_maintenance import main
    from hermes_cli.oma_workspace import integration_bindings

    record, task = recovery_shell
    if case == "off-board":
        monkeypatch.setenv("HERMES_KANBAN_BOARD", "default")
    if case == "outside-worker":
        monkeypatch.delenv("HERMES_KANBAN_WORKSPACE")
    if case == "wrong-task":
        monkeypatch.setenv("HERMES_KANBAN_WORKSPACE", str(kb.workspaces_root("maintenance") / "t_unrelated"))
    if case == "blocked":
        from agent.delegation_context import DELEGATED_CHILD_ENV_MARKER
        with monkeypatch.context() as unpinned:
            unpinned.delenv(DELEGATED_CHILD_ENV_MARKER)
            with connect_closing(board="maintenance") as conn:
                assert kb.block_task(conn, task.id, reason="Blocked on host access.")
    if case == "unmanaged":
        kb.board_metadata_path("maintenance").write_text("{}")

    def unexpected(*_args, **_kwargs):
        pytest.fail("refused input must not call the recovery bridge")

    monkeypatch.setattr(integration_bindings, "_bridge_json", unexpected)
    assert main(["recover", "not/a-uuid" if case == "bad-id" else record["id"]]) == 1
    output = capsys.readouterr()
    assert not output.out and diagnostic in output.err


@pytest.mark.parametrize("response", ["inactive", "busy", "unsafe", "stale", "refused", "attempted", "failed",
                                      "untrusted secret", TimeoutError("untrusted secret"), PermissionError("untrusted secret")])
def test_recover_discloses_only_bounded_status_or_actionable_error(recovery_shell, monkeypatch, capsys, response):
    from hermes_cli.oma_maintenance import main
    from hermes_cli.oma_workspace import integration_bindings

    record, _ = recovery_shell

    def bridge(method, path, key_env, *, limit, timeout, provision, body):
        assert (method, path, key_env) == ("POST", f"/incidents/{record['id']}/recover", "OMA_APP_MANAGER_RECOVERY_KEY_FILE")
        assert 0 < limit <= 4096 and 30 <= timeout <= 40 and provision
        assert json.loads(body) == {"ticket": "ef" * 32}
        if isinstance(response, Exception):
            raise response
        return {"status": response, "extra": "untrusted secret"}

    monkeypatch.setattr(integration_bindings, "_bridge_json", bridge)
    code = main(["recover", record["id"]])
    output = capsys.readouterr()
    assert "untrusted secret" not in output.out + output.err
    if response in ("inactive", "busy", "unsafe", "stale", "refused", "attempted", "failed"):
        assert code == 0 and json.loads(output.out) == {"status": response}
    else:
        assert code == 1 and not output.out and "operator" in output.err
