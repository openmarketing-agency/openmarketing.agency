"""Native Maintenance admission over the real named HTTP routes and Kanban DB."""
import asyncio
from pathlib import Path
import os
import subprocess
import sys
from types import SimpleNamespace
import threading

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
import pytest

from gateway.config import PlatformConfig
from gateway.platforms.api_server import APIServerAdapter
from hermes_cli import kanban_db as kb
from hermes_cli.kanban_db_connect import connect_closing
from hermes_cli.kanban_db_dispatch import dispatch_once
from tests.waiting import async_wait_until

pytestmark = pytest.mark.platforms("linux", "macos")


@pytest.fixture
def native(tmp_path, monkeypatch):
    from hermes_cli.oma_maintenance import ensure

    home = tmp_path / "agent"
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setenv("HERMES_KANBAN_HOME", str(home))
    monkeypatch.setenv("OMA_MAINTENANCE_QUEUE", "1")
    profile = home / "profiles" / "maintenance"
    profile.mkdir(parents=True)
    (profile / "config.yaml").write_text("{}\n")
    ensure()
    return home


def tick(conn, board, spawned):
    return dispatch_once(conn, board=board, spawn_fn=lambda task, cwd: spawned.append(task.id))


def test_off_board_assignment_stays_ready_and_has_a_migration_event(native):
    with connect_closing(board="default") as conn:
        task = kb.create_task(conn, title="Move this card", assignee="maintenance")
        spawned = []
        tick(conn, "default", spawned)
        assert not spawned
        assert kb.get_task(conn, task).status == "ready"
        tick(conn, "default", spawned)
        events = conn.execute("SELECT kind FROM task_events WHERE task_id=?", (task,)).fetchall()
        assert [e[0] for e in events].count("maintenance_off_board") == 1


def test_slot_survives_dispatcher_close_and_reclaims_killed_process(native):
    from hermes_cli.oma_maintenance_slot import try_admission

    reservation = try_admission()
    assert reservation is not None
    stack, fd = reservation
    with stack, subprocess.Popen([sys.executable, "-c", "import sys; sys.stdin.buffer.read()"],
                                 pass_fds=(fd,), stdin=subprocess.PIPE, env=dict(os.environ)) as submitter:
        stack.close()
        try:
            assert try_admission(chat=True) is None
        finally:
            submitter.kill()
            submitter.wait(timeout=5)
    admission = try_admission(chat=True)
    assert admission is not None
    admission[0].close()


@pytest.mark.asyncio
async def test_named_chat_and_real_dispatcher_share_slot_until_execution_returns(native, monkeypatch):
    from hermes_cli.oma_maintenance_slot import try_execution
    from tools.hosted_tool_policy import hosted_tool_refusal, host_feature_enabled

    adapter = APIServerAdapter(PlatformConfig(enabled=True, extra={"key": "test-gateway-key"}))
    adapter.gateway_runner = SimpleNamespace(config=SimpleNamespace(multiplex_profiles=True), session_authority=None)
    entered, finish, interrupt, tool_checks = threading.Event(), threading.Event(), threading.Event(), []

    class Agent:
        session_id = "oma_incident_chat"

        def run_conversation(self, **kwargs):
            tool_checks.extend([hosted_tool_refusal("terminal"), hosted_tool_refusal("write_file"),
                                not host_feature_enabled("skill_inline_shell")])
            entered.set()
            assert finish.wait(10)
            return {"final_response": "diagnosis"}

        def interrupt(self, *_args, **_kwargs):
            interrupt.set()

    def create_agent(**kwargs):
        return Agent()

    monkeypatch.setattr(adapter, "_create_agent", create_agent)
    monkeypatch.setattr(adapter._memory_sessions, "checkin", lambda agent: None)
    app = web.Application(middlewares=[adapter._make_profile_prefix_middleware()])
    for method, path, handler in adapter._http_route_table():
        app.router.add_route(method, f"/p/{{profile}}{path}", handler)
    prefix = "/p/maintenance/v1"
    headers = {"Authorization": "Bearer test-gateway-key"}
    draft = {"input": "Discuss the evidence", "session_id": "oma_incident_chat"}
    async with TestClient(TestServer(app), headers=headers) as client:
        # Represents the actual managed worker, independently of the Kanban card's status.
        worker = try_execution()
        assert worker is not None
        with worker:
            busy = await client.post(prefix + "/runs", json=draft)
            assert busy.status == 409
            assert (await busy.json())["error"]["code"] == "maintenance_busy"
        forbidden = await client.post(prefix + "/chat/completions", json={"messages": [{"role": "user", "content": "hello"}]})
        assert forbidden.status == 403
        # The prefix resolver intentionally returns None for standalone owner aliases;
        # the named native route must never turn into an unprotected generic API route.
        with monkeypatch.context() as alternate:
            alternate.setattr(adapter, "_resolve_request_profile", lambda request: None)
            assert (await client.post(prefix + "/runs", json=draft)).status == 404
        response = await client.post(prefix + "/runs", json=draft)
        assert response.status == 202, await response.text()
        run_id = (await response.json())["run_id"]
        response.close()
        try:
            assert await asyncio.to_thread(entered.wait, 5)
            assert all(tool_checks) and len(tool_checks) == 3
            with connect_closing(board="maintenance") as conn:
                task = kb.create_task(conn, title="Investigate", assignee="maintenance")
                spawned = []
                tick(conn, "maintenance", spawned)
                assert not spawned and kb.get_task(conn, task).status == "ready"
                await client.post(f"{prefix}/runs/{run_id}/stop", json={})
                assert await asyncio.to_thread(interrupt.wait, 5)
                assert try_execution() is None
                finish.set()

                async def exited():
                    gate = try_execution()
                    if gate is not None:
                        gate.close()
                        return True
                    return False

                await async_wait_until(exited, timeout=5)
                tick(conn, "maintenance", spawned)
                assert spawned == [task]
        finally:
            finish.set()


@pytest.mark.parametrize("incident", [False, True])
def test_maintenance_worker_uses_the_assignee_profile(monkeypatch, tmp_path, incident):
    from contextlib import nullcontext
    import json
    import hermes_scope
    from agent import managed_worker, runtime_session_store
    from gateway import session_kanban, session_policy, session_worker_construct
    from tools.hosted_tool_policy import hosted_tool_refusal

    class CapturedAgentConstruction(Exception):
        pass

    profile_toolsets = ["kanban", "terminal", "skills", "web"]
    policy = SimpleNamespace(toolsets=profile_toolsets, source="kanban", platform="cli", model="m",
                             provider="p", base_url="", max_turns=10, reasoning_config=None,
                             skills_prompt="", ignore_rules=False, pass_session_id=False, config=dict)
    initialized = []
    closed = []
    monkeypatch.setattr(hermes_scope, "push_state", lambda **kwargs: None)
    monkeypatch.setattr(managed_worker, "bind_worker_policy", lambda frame: None)
    monkeypatch.setattr(managed_worker, "outbox_dir", lambda *args: tmp_path)
    monkeypatch.setattr(runtime_session_store, "WorkerRPC", lambda home: lambda *a, **k: {"owner_epoch": 1})
    monkeypatch.setattr(runtime_session_store, "RuntimeSessionStore", lambda *args: SimpleNamespace(close=lambda: None))
    monkeypatch.setattr(session_kanban, "bind_worker_context", lambda frame: SimpleNamespace(close=lambda: closed.append(True)))
    monkeypatch.setattr(session_policy, "restore_policy", lambda frame_policy: policy)
    monkeypatch.setattr(session_policy, "policy_scope", lambda *args, **kwargs: nullcontext())
    monkeypatch.setattr(session_policy, "register_worker_hooks", lambda p: initialized.append(("hooks", p)))
    monkeypatch.setattr(managed_worker, "discover_profile_mcp", lambda p: initialized.append(("mcp", p)))
    monkeypatch.setattr(managed_worker, "WorkerControls", lambda *args: SimpleNamespace(approval=None, clarify=None))
    for name in ("construct_kwargs", "checkpoint_agent_kwargs", "routing_agent_kwargs"):
        monkeypatch.setattr(session_worker_construct, name, lambda *args: {})

    def construct(frame, factory, restored_policy, **kwargs):
        assert not hosted_tool_refusal("terminal")
        assert not hosted_tool_refusal("tool_search")
        assert kwargs["enabled_toolsets"] == profile_toolsets
        assert kwargs["load_soul_identity"] and not kwargs["skip_context_files"] and not kwargs["skip_memory"]
        raise CapturedAgentConstruction

    monkeypatch.setattr(managed_worker, "_construct_agent", construct)
    frame = {"scope": {"session_id": "s", "execution_id": "e", "epoch": 1, "generation": 1},
             "home": str(tmp_path), "route": "test-maintenance", "api_key": None, "user_id": None, "chat_id": None,
             "policy": {"kanban_json": json.dumps({"oma_monitor_incident": incident})}}
    with pytest.raises(CapturedAgentConstruction):
        managed_worker.execute(frame, SimpleNamespace(send=lambda *args, **kwargs: None))
    assert initialized == [("hooks", policy), ("mcp", policy)]
    assert closed == [True]


def test_restricted_runs_keep_allowed_tools_direct_when_tool_search_is_denied(monkeypatch):
    from model_tools import get_tool_definitions
    from tools.hosted_tool_policy import restricted_tool_scope
    from tools.tool_search import BRIDGE_TOOL_NAMES, ToolSearchConfig

    config = ToolSearchConfig.from_raw({"enabled": "on", "eager_toolsets": ["file", "skills", "memory"],
                                       "listing": "off"})
    monkeypatch.setattr("tools.tool_search.load_config", lambda: config)

    def offered():
        return {tool["function"]["name"] for tool in get_tool_definitions(enabled_toolsets=["kanban"], quiet_mode=True)}

    # Ordinary workers keep Tool Search, even when they share the cached tool selection.
    assert offered() == BRIDGE_TOOL_NAMES
    with restricted_tool_scope(frozenset({"kanban_show", "kanban_block", "kanban_complete", "kanban_heartbeat"})):
        assert offered() == {"kanban_show", "kanban_block", "kanban_complete", "kanban_heartbeat"}
        with restricted_tool_scope():
            assert not offered()
    assert offered() == BRIDGE_TOOL_NAMES


def test_monitor_worker_reaches_triage_with_legacy_skill_attachment(monkeypatch):
    from gateway.session_kanban import _run_task_turns

    def preload(*args, **kwargs):
        pytest.fail("incident skill should be loaded on demand, not attached by the monitor")

    monkeypatch.setattr("agent.skill_commands.build_preloaded_skills_prompt", preload)

    class Agent:
        session_id = "incident-attempt"

        def run_conversation(self, prompt, **kwargs):
            assert "WordPress exited" in prompt
            return {"final_response": "Triaged"}

    context = {"skills": ["oma-operations"], "context": "WordPress exited", "task_id": "t_incident",
               "goal_mode": False, "oma_monitor_incident": True}
    result = _run_task_turns(Agent(), {"text": "Assess this incident"}, [], context)
    assert result["final_response"] == "Triaged"
