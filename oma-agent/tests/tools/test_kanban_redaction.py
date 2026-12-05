"""Tests: redact_sensitive_text is applied in kanban tool handlers.

Verifies that secrets embedded in kanban_comment body, kanban_complete
summary/result/metadata, and kanban_block reason are masked before the
values reach the DB.  Uses the same worker_env fixture pattern as
test_kanban_tools.py.
"""
from __future__ import annotations

import json

import pytest


# ---------------------------------------------------------------------------
# Shared fixture — mirrors test_kanban_tools.py
# ---------------------------------------------------------------------------

@pytest.fixture
def worker_env(monkeypatch, tmp_path):
    """Isolated HERMES_HOME with a running task; returns the task id."""
    home = tmp_path / ".hermes"
    home.mkdir()
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.setenv("HERMES_PROFILE", "test-worker")
    monkeypatch.delenv("HERMES_SESSION_ID", raising=False)
    from pathlib import Path as _Path
    monkeypatch.setattr(_Path, "home", lambda: tmp_path)

    from hermes_cli import kanban_db as kb
    from hermes_cli import kanban_db_connect as kbc
    kb._INITIALIZED_PATHS.clear()
    kb.init_db()
    conn = kbc.connect()
    try:
        tid = kb.create_task(conn, title="worker-test", assignee="test-worker")
        kb.claim_task(conn, tid)
        run_id = kb._current_run_id(conn, tid)
    finally:
        conn.close()
    monkeypatch.setenv("HERMES_KANBAN_TASK", tid)
    monkeypatch.setenv("HERMES_KANBAN_RUN_ID", str(run_id))
    return tid


# ---------------------------------------------------------------------------
# Positive tests — secrets are masked
# ---------------------------------------------------------------------------

def test_kanban_comment_body_scrubbed_github_pat(worker_env):
    """ghp_ PAT in comment body must be masked before DB write."""
    from tools import kanban_tools as kt
    from hermes_cli import kanban_db as kb
    from hermes_cli import kanban_db_connect as kbc
    secret = "ghp_" + "A" * 40
    kt._handle_comment({"task_id": worker_env, "body": f"token: {secret}", "user_summary": "Found a token."})
    conn = kbc.connect()
    try:
        comments = kb.list_comments(conn, worker_env)
    finally:
        conn.close()
    assert comments, "expected at least one comment"
    stored = comments[-1].body
    assert secret not in stored
    assert stored  # something was stored


def test_kanban_block_reason_scrubbed_jwt(worker_env):
    """JWT in block reason must be masked before DB write."""
    from tools import kanban_tools as kt
    from hermes_cli import kanban_db as kb
    from hermes_cli import kanban_db_connect as kbc
    # Minimal valid-ish JWT (header.payload.sig)
    jwt = (
        "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9"
        ".eyJzdWIiOiIxMjM0NTY3ODkwIn0"
        ".dozjgNryP4J3jVmNHl0w5N_5NjP1-iXkpHgcth826Iw"
    )
    kt._handle_block({"reason": f"Bearer {jwt}", "user_summary": "Credentials need attention."})
    conn = kbc.connect()
    try:
        run = kb.latest_run(conn, worker_env)
    finally:
        conn.close()
    # block_task stores reason as run.summary
    assert run is not None
    assert run.outcome == "blocked"
    stored = run.summary or ""
    assert jwt not in stored


# ---------------------------------------------------------------------------
# Negative test — plain text passes through unchanged
# ---------------------------------------------------------------------------

def test_kanban_comment_no_secret_passthrough(worker_env):
    """Plain text without credential patterns must pass through unchanged."""
    from tools import kanban_tools as kt
    from hermes_cli import kanban_db as kb
    from hermes_cli import kanban_db_connect as kbc
    plain = "hello from the pipeline — no secrets here"
    kt._handle_comment({"task_id": worker_env, "body": plain, "user_summary": plain})
    conn = kbc.connect()
    try:
        comments = kb.list_comments(conn, worker_env)
    finally:
        conn.close()
    stored = comments[-1].body
    assert stored == plain


# ---------------------------------------------------------------------------
# Negative test — force=True bypasses HERMES_REDACT_SECRETS=false
# ---------------------------------------------------------------------------

def test_scrub_respects_force_flag_regardless_of_config(worker_env, monkeypatch):
    """force=True must fire even when HERMES_REDACT_SECRETS=false is set."""
    monkeypatch.setenv("HERMES_REDACT_SECRETS", "false")
    from tools import kanban_tools as kt
    from hermes_cli import kanban_db as kb
    from hermes_cli import kanban_db_connect as kbc
    secret = "ghp_" + "C" * 40
    kt._handle_comment({"task_id": worker_env, "body": f"token: {secret}", "user_summary": "Found a token."})
    conn = kbc.connect()
    try:
        comments = kb.list_comments(conn, worker_env)
    finally:
        conn.close()
    stored = comments[-1].body
    assert secret not in stored


# ---------------------------------------------------------------------------
# Negative test — legacy result field is also scrubbed
# ---------------------------------------------------------------------------

def test_kanban_complete_result_field_scrubbed(worker_env):
    """Legacy result field must be scrubbed just like summary."""
    from tools import kanban_tools as kt
    from hermes_cli import kanban_db as kb
    from hermes_cli import kanban_db_connect as kbc
    secret = "sk-" + "D" * 48
    kt._handle_complete({"result": f"finished with key={secret}"})
    conn = kbc.connect()
    try:
        run = kb.latest_run(conn, worker_env)
    finally:
        conn.close()
    assert run is not None
    assert run.outcome == "completed"
    stored = run.summary or ""
    assert secret not in stored


def test_kanban_create_body_scrubbed_api_key(worker_env):
    """sk- key in a kanban_create body must be masked before the DB write.

    _handle_create was the only one of the five kanban write paths that
    persisted free text verbatim (#92354) — every other path already
    called redact_sensitive_text(force=True)."""
    from tools import kanban_tools as kt
    from hermes_cli import kanban_db as kb
    from hermes_cli import kanban_db_connect as kbc
    secret = "sk-" + "a" * 30
    out = json.loads(kt._handle_create({
        "title": f"rotate {secret} now",
        "user_summary": "Rotate the exposed credential.",
        "assignee": "test-worker",
        "body": f"complete using {secret}",
    }))
    assert out["ok"] is True
    conn = kbc.connect()
    try:
        task = kb.get_task(conn, out["task_id"])
    finally:
        conn.close()
    assert task is not None
    assert secret not in (task.body or "")
    # Head/tail mask survives for debuggability (same rule as other paths).
    assert "sk-" in (task.body or "")
    # Titles are free text too and masked under the same contract —
    # a key pasted into a title would otherwise survive in board listings
    # and dispatcher logs (review follow-up on #92354).
    assert secret not in (task.title or "")
    assert "sk-" in (task.title or "")


def test_kanban_create_secret_free_body_passthrough(worker_env):
    """A secret-free body must pass through byte-for-byte."""
    from tools import kanban_tools as kt
    from hermes_cli import kanban_db as kb
    from hermes_cli import kanban_db_connect as kbc
    body = "Investigate the flaky e2e suite and report findings."
    out = json.loads(kt._handle_create({
        "title": "plain task",
        "user_summary": "Handle the task.",
        "assignee": "test-worker",
        "body": body,
    }))
    assert out["ok"] is True
    conn = kbc.connect()
    try:
        task = kb.get_task(conn, out["task_id"])
    finally:
        conn.close()
    assert task is not None
    assert task.body == body


@pytest.mark.parametrize("value", ["We found the issue.", "secret", "", " \t ", 7, {}, False, None])
def test_user_summary_tool_roundtrip(worker_env, monkeypatch, value):
    from tools import kanban_tools  # register the real handlers
    from tools.registry import registry
    from hermes_cli import kanban_db as kb
    from hermes_cli.kanban_db_connect import connect_closing

    for schema in (kanban_tools.KANBAN_CREATE_SCHEMA, kanban_tools.KANBAN_COMMENT_SCHEMA,
                   kanban_tools.KANBAN_BLOCK_SCHEMA):
        params = schema["parameters"]
        assert "user_summary" in params["required"]
        assert params["properties"]["user_summary"]["type"] == "string"

    monkeypatch.setenv("HERMES_REDACT_SECRETS", "false")
    secret = "ghp_" + "A" * 40
    if value == "secret":
        value = f"We found the issue. token: {secret}"
    body = "Full work log:\n- Verify the input file."
    create_args = {"title": "Summary test", "assignee": "test-worker", "body": body}

    def dispatch(name, args):
        result = registry.dispatch(name, args)
        assert isinstance(result, str)
        return json.loads(result)

    create = dispatch("kanban_create", {**create_args, "user_summary": value})
    if not isinstance(value, str) or not value.strip():
        comment = dispatch("kanban_comment", {"task_id": worker_env, "body": body, "user_summary": value})
        assert "user_summary" in create["error"]
        assert "user_summary" in comment["error"]
        with connect_closing() as conn:
            assert [task.id for task in kb.list_tasks(conn)] == [worker_env]
            assert kb.list_comments(conn, worker_env) == []
        return

    assert create.get("ok"), create
    task_id = create["task_id"]
    comment = dispatch("kanban_comment", {"task_id": task_id, "body": body, "user_summary": value})
    assert comment.get("ok"), comment
    assert "user_summary" in dispatch("kanban_comment", {"task_id": task_id, "body": "Missing summary"})["error"]
    shown = dispatch("kanban_show", {"task_id": task_id})
    with connect_closing() as conn:
        task = kb.get_task(conn, task_id)
        assert task is not None
        saved_comment, = kb.list_comments_after(conn, task_id)
        assert task.body == saved_comment.body == body
        assert task.user_summary == saved_comment.user_summary
        if secret in value:
            assert task.user_summary and task.user_summary.startswith("We found the issue.")
            assert secret not in task.user_summary
        else:
            assert task.user_summary == (value.strip() or None)
    assert shown["task"]["body"] == shown["comments"][0]["body"] == body
    assert shown["task"]["user_summary"] == shown["comments"][0]["user_summary"] == task.user_summary
    assert body in shown["worker_context"]
    assert "We found the issue." not in shown["worker_context"]


@pytest.mark.parametrize("authored", [False, True])
def test_board_summary_stores_redacted_url_credentials(worker_env, monkeypatch, authored):
    from hermes_cli import kanban_db as kb
    from hermes_cli.kanban_db_connect import connect_closing

    monkeypatch.setenv("HERMES_REDACT_SECRETS", "false")
    secret = "fixture-only"
    text = f"Review https://example.invalid/item?token={secret}&view=compact"
    expected = "Review https://example.invalid/item?token=***&view=compact"
    with connect_closing() as conn:
        task_id = kb.create_task(
            conn, title="Review item" if authored else text, user_summary=text if authored else None,
        )
        comment_id = kb.add_comment(
            conn, worker_env, "operator", "Review item" if authored else text + "\nDetails follow.",
            user_summary=text if authored else None,
        )
        stored_task = conn.execute("SELECT user_summary FROM tasks WHERE id = ?", (task_id,)).fetchone()[0]
        stored_comment = conn.execute(
            "SELECT user_summary FROM task_comments WHERE id = ?", (comment_id,),
        ).fetchone()[0]
        assert stored_task == (expected if authored else None)
        assert stored_comment == expected
        assert kb.get_task(conn, task_id).user_summary == expected
        assert kb.list_comments(conn, worker_env)[0].user_summary == expected


@pytest.mark.parametrize("authored", [False, True])
def test_board_summary_scrubs_opaque_bearer_before_storage_and_readback(worker_env, monkeypatch, authored):
    from hermes_cli import kanban_db as kb
    from hermes_cli.kanban_db_connect import connect_closing

    monkeypatch.setenv("HERMES_REDACT_SECRETS", "false")
    text = "Check bearer fixtureOnlyOpaqueValue2026"
    expected = "Check Bearer [redacted]"
    with connect_closing() as conn:
        task_id = kb.create_task(conn, title="Check access" if authored else text,
                                 user_summary=text if authored else None)
        comment_id = kb.add_comment(conn, task_id, "operator", "Check access" if authored else text,
                                    user_summary=text if authored else None)
        assert conn.execute("SELECT user_summary FROM tasks WHERE id = ?", (task_id,)).fetchone()[0] == (
            expected if authored else None
        )
        assert conn.execute("SELECT user_summary FROM task_comments WHERE id = ?", (comment_id,)).fetchone()[0] == expected
        task = kb.get_task(conn, task_id)
        assert task is not None and task.user_summary == expected
        # A comment saved before the summary column existed still needs safe readback.
        with kb.write_txn(conn):
            conn.execute("UPDATE task_comments SET body = ?, user_summary = NULL WHERE id = ?", (text, comment_id))
        assert kb.list_comments(conn, task_id)[0].user_summary == expected


def test_workspace_reads_model_written_summaries(worker_env, monkeypatch):
    from pathlib import Path
    from urllib.parse import parse_qs, urlsplit

    from hermes_cli.oma_workspace import server as workspace
    from plugins.kanban.dashboard import plugin_api
    from tools import kanban_tools  # register the real handlers
    from tools.registry import registry

    body = "Draft v2 needs a final review."
    create = registry.dispatch("kanban_create", {
        "title": "Review draft", "assignee": "test-worker", "body": body,
        "user_summary": "Please review the updated draft.",
    })
    assert isinstance(create, str)
    task_id = json.loads(create)["task_id"]
    reply = registry.dispatch("kanban_comment", {"task_id": task_id, "body": "The links were checked.",
                                                 "user_summary": "All links work."})
    assert isinstance(reply, str) and json.loads(reply)["ok"]
    from hermes_cli import kanban_db as kb
    from hermes_cli.kanban_db_connect import connect_closing
    with connect_closing() as conn:
        generated_comment_id = kb.add_comment(conn, task_id, "operator", "Ready.\nDetails follow.")
        assert conn.execute("SELECT user_summary FROM task_comments WHERE id = ?", (generated_comment_id,)).fetchone()[0] == "Ready."
    plugin_api.add_comment(task_id, plugin_api.CommentBody(body="Dashboard details.", user_summary="Dashboard update."),
                           board="default")

    def dashboard(_home, route):
        parsed = urlsplit(route)
        assert parsed.path == f"/tasks/{task_id}"
        query = parse_qs(parsed.query)
        board, = query["board"]
        assert query["compact"] == ["true"]
        return 200, plugin_api.get_task(task_id, board, None, None, compact=True)

    # Only the dashboard transport is substituted; the endpoint serializer reads the actual board.
    monkeypatch.setattr(workspace, "read_kanban_dashboard", dashboard)
    home = Path.home()
    detail = workspace.workspace_task_detail(home, "default", task_id)
    assert detail["body"] == body
    assert detail["userSummary"] == "Please review the updated draft."
    assert {item["body"]: item["userSummary"] for item in detail["comments"]} == {
        "The links were checked.": "All links work.", "Ready.\nDetails follow.": "Ready.",
        "Dashboard details.": "Dashboard update.",
    }
    monkeypatch.setattr(workspace, "read_saved_campaign", lambda *_: {"kanban_board": "default"})
    activity = workspace.campaign_task_activity(home, "example", task_id)
    assert activity["body"] == body
    assert activity["userSummary"] == detail["userSummary"]


def test_dashboard_board_caps_summary_bytes_but_detail_preserves_full_summary(worker_env):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from hermes_cli import kanban_db as kb
    from hermes_cli.kanban_db_connect import connect_closing
    from plugins.kanban.dashboard import plugin_api

    long_summary = ("Review the draft. " * 3500).strip()
    fallback_title = "Check the links. " * 15 + "Save the results."
    with connect_closing() as conn:
        authored_ids = {
            kb.create_task(conn, title=f"Review draft {i}", user_summary=long_summary)
            for i in range(40)
        }
        fallback_id = kb.create_task(conn, title=fallback_title)

    budget = 2 * 1024 * 1024  # Workspace's dashboard response limit.
    assert len(authored_ids) * len(long_summary.encode("utf-8")) > budget
    app = FastAPI()
    app.include_router(plugin_api.router)
    with TestClient(app) as client:
        board = client.get("/board", params={"board": "default"})
        assert board.status_code == 200
        assert len(board.content) <= budget
        tasks = {task["id"]: task for column in board.json()["columns"] for task in column["tasks"]}
        for task_id in authored_ids:
            assert tasks[task_id]["user_summary"] == long_summary[:200]
        assert tasks[fallback_id]["user_summary"] == fallback_title[:200]

        detail = client.get(f"/tasks/{min(authored_ids)}", params={"board": "default"})
        assert detail.status_code == 200
        assert detail.json()["task"]["user_summary"] == long_summary


def test_workspace_and_campaign_lists_keep_card_and_run_summaries_separate(tmp_path, monkeypatch):
    from hermes_cli.oma_workspace import server as workspace

    tasks = [
        {"id": "t_authored", "title": "Review draft", "status": "done",
         "user_summary": "Please review the updated draft.", "latest_summary": "Draft checks passed."},
        {"id": "t_fallback", "title": "Check links", "status": "todo", "user_summary": "Check links"},
    ]

    def dashboard(_home, route):
        if route == "/boards":
            return 200, {"boards": [{"slug": "default", "name": "Default"}]}
        assert route == "/board?board=default"
        return 200, {"columns": [{"tasks": tasks}]}

    monkeypatch.setattr(workspace, "read_kanban_dashboard", dashboard)
    monkeypatch.setattr(workspace, "read_saved_campaign", lambda *_: {"kanban_board": "default"})
    monkeypatch.setattr(workspace, "campaign_schedule", lambda *_: {})
    workspace_list = workspace.workspace_tasks(tmp_path)["boards"][0]["tasks"]
    campaign_list = workspace.campaign_progress(tmp_path / "oma", "example")["board"]["tasks"]

    for rows in (workspace_list, campaign_list):
        assert {row["id"]: (row["userSummary"], row["summary"]) for row in rows} == {
            "t_authored": ("Please review the updated draft.", "Draft checks passed."),
            "t_fallback": ("Check links", ""),
        }


def test_kanban_complete_corrupting_metadata_stays_structured(worker_env):
    from tools import kanban_tools as kt
    from hermes_cli import kanban_db as kb
    from hermes_cli.kanban_db_connect import connect

    secret = "DB_PASSWORD=pw1longer" + "value99"
    response = json.loads(kt._handle_complete({
        "summary": "done",
        "metadata": {"headers": secret, "safe": "keep"},
    }))
    assert response["ok"] is True
    conn = connect()
    try:
        metadata = kb.latest_run(conn, worker_env).metadata
    finally:
        conn.close()
    assert metadata["safe"] == "keep"
    assert secret not in json.dumps(metadata)


def test_kanban_request_review_corrupting_metadata_stays_structured(worker_env, monkeypatch):
    from tools import kanban_tools as kt
    from hermes_cli import kanban_db as kb
    from hermes_cli.kanban_db_connect import connect

    secret = "DB_PASSWORD=pw1longer" + "value99"
    conn = connect()
    try:
        run = kb.latest_run(conn, worker_env)
    finally:
        conn.close()
    assert run is not None
    monkeypatch.setenv("HERMES_KANBAN_RUN_ID", str(run.id))
    response = json.loads(kt._handle_request_review({
        "summary": "ready for review",
        "metadata": {"headers": secret, "safe": "keep"},
    }))
    assert "error" not in response, response
    conn = connect()
    try:
        metadata = kb.latest_run(conn, worker_env).metadata
    finally:
        conn.close()
    assert metadata is not None
    assert metadata["safe"] == "keep"
    assert secret not in json.dumps(metadata)


def test_kanban_complete_list_held_secret_keeps_sibling_fields(worker_env):
    from tools import kanban_tools as kt
    from hermes_cli import kanban_db as kb
    from hermes_cli.kanban_db_connect import connect

    secret = "DB_PASSWORD=pw1longer" + "value99"
    response = json.loads(kt._handle_complete({
        "summary": "done",
        "metadata": {"commands_run": [secret, "ls"], "safe": "keep"},
    }))
    assert response["ok"] is True
    conn = connect()
    try:
        metadata = kb.latest_run(conn, worker_env).metadata
    finally:
        conn.close()
    assert metadata["safe"] == "keep"
    assert metadata["commands_run"][1] == "ls"
    assert secret not in json.dumps(metadata)
