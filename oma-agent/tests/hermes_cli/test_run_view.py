import json
import sqlite3
import time

from hermes_cli.oma_workspace.run_view import prompt, run_view

PREAMBLE = ("[IMPORTANT: You are running as a scheduled cron job. Respond with exactly \"[SILENT]\" if nothing is new.]\n\n"
            "[CURRENT RUN TIME: Thursday, 2026-12-03 04:36 +0545]\n\n")


def _call(call_id, name, arguments):
    return {"id": call_id, "type": "function", "function": {"name": name, "arguments": json.dumps(arguments)}}


def _rows(messages):
    db = sqlite3.connect(":memory:")
    db.row_factory = sqlite3.Row
    db.execute("CREATE TABLE messages (id INTEGER PRIMARY KEY, role TEXT, content TEXT, timestamp REAL, "
               "tool_calls TEXT, tool_name TEXT, tool_call_id TEXT)")
    for index, (role, content, calls, tool, call_id) in enumerate(messages, 1):
        db.execute("INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?)",
                   (index, role, content, 1_800_000_000 + index * 10, json.dumps(calls) if calls else None, tool, call_id))
    return db.execute("SELECT * FROM messages ORDER BY id").fetchall()


def _log(seconds_after_start, line):
    stamp = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(1_800_000_000 + seconds_after_start))
    return f"{stamp},000 {line}\n"


def test_a_run_reads_as_task_steps_and_result():
    rows = _rows([
        ("user", PREAMBLE + "Refresh analytics for your own campaign.", None, None, None),
        ("assistant", "I'll load the skill and read the config.", [
            _call("a", "skill_view", {"name": "analytics-dataset"}),
            _call("b", "read_file", {"path": "/Users/x/.oma/agent/oma/campaigns/newsletter/config.yaml"}),
            _call("c", "tool_call", {"calls": json.dumps([{"name": "terminal", "arguments": {
                "command": "cd /Users/x/.oma/agent/tmp && hermes --run-module hermes_cli.oma_campaigns analytics-save newsletter < rows.json"}}])}),
            _call("d", "terminal", {"command": "python3 -c 'print(1)'"}),
            _call("e", "write_file", {"path": "/Users/x/.oma/agent/agents/a/tmp/gen.py", "content": "x"}),
            _call("f", "listmonk_api", {"method": "PUT", "path": "/api/campaigns/4/status"}),
            _call("g", "mcp__composio__COMPOSIO_MULTI_EXECUTE_TOOL", {"tools": [
                {"tool_slug": "GOOGLE_ANALYTICS_RUN_REPORT"}, {"tool_slug": "GOOGLE_ANALYTICS_RUN_REPORT"}]}),
        ], None, None),
        ("tool", json.dumps({"success": True, "name": "analytics-dataset"}), None, "skill_view", "a"),
        ("tool", json.dumps({"content": "1|id: newsletter", "total_lines": 51}), None, "read_file", "b"),
        ("tool", json.dumps({"output": '{\n  "campaign_id": "newsletter",\n  "saved": 89\n}', "exit_code": 0}), None, "terminal", "c"),
        ("tool", json.dumps({"output": "", "exit_code": -1, "error": "BLOCKED: Command flagged as dangerous"}), None, "terminal", "d"),
        ("tool", json.dumps({"bytes_written": 1}), None, "write_file", "e"),
        ("assistant", "Saved 89 rows; Search Console is not connected.", None, None, None),
    ])
    log = (_log(25, "WARNING [s] agent.conversation_loop: API call failed (attempt 1/3) error_type=APIConnectionError thread=Pool-1:42")
           + _log(26, "INFO [s] agent.conversation_loop: API call #1: model=m provider=p in=24576 out=300 total=1 latency=2.0s")
           + _log(27, "WARNING [s] agent.tool_executor: Tool terminal returned error (0.01s): {\"error\": \"BLOCKED\"}"))
    view = run_view(rows, "cron", log, lambda text: text)

    assert view["task"]["title"] == "Scheduled run"
    assert view["task"]["task"] == "Refresh analytics for your own campaign."
    assert view["task"]["preamble"].startswith("[IMPORTANT:") and "[CURRENT RUN TIME:" in view["task"]["preamble"]
    assert view["result"] == "Saved 89 rows; Search Console is not connected."
    steps = [item for item in view["items"] if item["type"] == "step"]
    assert [(s["label"], s["target"], s["effect"], s["status"], s["outcome"]) for s in steps] == [
        ("Loaded skill", "analytics-dataset", "read", "ok", ""),
        ("Read", "campaigns/newsletter/config.yaml", "read", "ok", "51 lines"),
        ("Campaign command", "analytics-save newsletter < rows.json", "change", "ok", "campaign_id: newsletter · saved: 89"),
        ("Ran", "python3 -c 'print(1)'", "run", "error", "BLOCKED: Command flagged as dangerous"),
        ("Wrote", "agents/a/tmp/gen.py", "run", "ok", ""),
        ("Listmonk API", "PUT /api/campaigns/4/status", "change", "pending", ""),
        ("Composio", "GOOGLE_ANALYTICS_RUN_REPORT ×2", "read", "pending", ""),
    ]
    assert view["header"] | {"started": None, "ended": None} == {
        "started": None, "ended": None, "steps": 7, "failed": 1, "changes": 2, "modelCalls": 1,
        "peakContext": 24576, "outputTokens": 300, "warnings": 1, "errors": 0}
    problems = [item for item in view["items"] if item["type"] == "problem"]
    assert [p["text"] for p in problems] == [
        "conversation_loop: API call failed (attempt 1/3) error_type=APIConnectionError"]  # tool failures are steps
    # Logged at +25s: after the note (+20s), before the first result (+30s).
    assert [item["type"] for item in view["items"]][:3] == ["note", "problem", "step"]


def test_the_first_message_keeps_a_kanban_title_and_plain_requests():
    assert prompt("# Kanban task t_1: Send the digest\n\nAssignee: x", "worker")["title"] == "Kanban task: Send the digest"
    assert prompt("[not a runtime note] hello", "chat") == {"title": "Request", "task": "[not a runtime note] hello", "preamble": ""}


def test_a_run_without_a_final_message_has_no_result():
    rows = _rows([("user", "go", None, None, None),
                  ("assistant", "Working on it.", [_call("a", "todo", {})], None, None)])
    view = run_view(rows, "agent", "", lambda text: text)
    assert view["result"] is None and view["items"][0] == {**view["items"][0], "type": "note", "text": "Working on it."}
