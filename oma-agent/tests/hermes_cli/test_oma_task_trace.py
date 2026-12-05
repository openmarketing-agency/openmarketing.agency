"""A task's thinking trace: each run is matched to its worker session, and its reasoning and tool calls come back."""

import json
import sqlite3

from hermes_cli.oma_workspace.task_trace import task_trace


def _board(path, runs):
    conn = sqlite3.connect(path)
    conn.execute("CREATE TABLE task_runs (id INTEGER PRIMARY KEY, task_id TEXT, profile TEXT, status TEXT, "
                 "outcome TEXT, started_at INTEGER, ended_at INTEGER)")
    conn.executemany("INSERT INTO task_runs VALUES (?,?,?,?,?,?,?)", runs)
    conn.commit()
    conn.close()


def _profile(home, name, sessions):
    (home / "profiles" / name).mkdir(parents=True)
    conn = sqlite3.connect(home / "profiles" / name / "state.db")
    conn.execute("CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, started_at REAL)")
    conn.execute("CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content TEXT, "
                 "tool_calls TEXT, tool_name TEXT, reasoning TEXT, reasoning_content TEXT, timestamp REAL, active INTEGER)")
    for session_id, source, started, messages in sessions:
        conn.execute("INSERT INTO sessions VALUES (?,?,?)", (session_id, source, started))
        for role, content, tool_calls, tool_name, reasoning in messages:
            conn.execute("INSERT INTO messages (session_id, role, content, tool_calls, tool_name, reasoning, "
                         "reasoning_content, timestamp, active) VALUES (?,?,?,?,?,?,NULL,?,1)",
                         (session_id, role, content, tool_calls, tool_name, reasoning, started))
    conn.commit()
    conn.close()


def test_each_run_shows_its_own_session_thinking_and_tools(tmp_path):
    board = tmp_path / "kanban.db"
    _board(board, [(1, "t_abc", "news__designer", "done", "completed", 1000, 1100),
                   (2, "t_abc", "news__designer", "running", None, 2000, None)])
    call = json.dumps([{"function": {"name": "read_file", "arguments": json.dumps({"path": f"{tmp_path.resolve()}/oma/brand/config.yaml"})}}])
    _profile(tmp_path, "news__designer", [
        ("s-other", "kanban", 1001, [("user", "Work on kanban task t_zzz", None, None, None)]),
        ("s-run1", "kanban", 1002, [("user", "Work on kanban task t_abc", None, None, None),
                                    ("assistant", "Reading the brand.", call, None, "I need the palette first."),
                                    ("tool", "palette: {primary: '#6938EF'}", None, "read_file", None)]),
        ("s-chat", "cli", 2001, [("user", "about t_abc", None, None, None)]),
    ])
    listed = task_trace(tmp_path, board, "t_abc")["runs"]
    assert [run["id"] for run in listed] == [2, 1], "newest run first"
    assert all(run["steps"] == [] for run in listed), "the list carries no steps"
    [second] = task_trace(tmp_path, board, "t_abc", 2)["runs"]
    assert second["found"] is False and second["steps"] == [], "a chat that mentions the task is not its run"
    [first] = task_trace(tmp_path, board, "t_abc", 1)["runs"]
    assert first["found"] and [step["kind"] for step in first["steps"]] == ["thinking", "message", "tool", "result"]
    assert first["steps"][0]["text"] == "I need the palette first."
    assert first["steps"][2] == {"kind": "tool", "name": "read_file", "text": "oma/brand/config.yaml", "at": 1002}
    assert "#6938EF" in first["steps"][3]["text"]


def test_unknown_tasks_and_profiles_return_nothing(tmp_path):
    board = tmp_path / "kanban.db"
    _board(board, [(1, "t_abc", "../escape", "done", "completed", 1000, 1100)])
    assert task_trace(tmp_path, board, "t_abc", 1)["runs"][0]["found"] is False
    assert task_trace(tmp_path, board, "t_abc", 99) == {"runs": []}
    assert task_trace(tmp_path, board, "../x") == {"runs": []}
    assert task_trace(tmp_path, tmp_path / "missing.db", "t_abc") == {"runs": []}
