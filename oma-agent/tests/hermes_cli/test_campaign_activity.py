"""Campaign history reads the live WAL without leaving the verified profile."""

from contextlib import closing
import json
import os
import sqlite3
import subprocess
import sys

import pytest

from hermes_cli.oma_workspace.campaign_activity import database, directory, read_activity


_CHAT_PREFIX = "oma_" + "a" * 32 + "_"
_SESSION = _CHAT_PREFIX + "fixture"
_SCOPE = {"chatPrefix": _CHAT_PREFIX, "legacySessions": []}

# Use a separate process so the reader must find the WAL and SHM via its own
# filename, not through SQLite's in-process inode/SHM cache for the writer.
_WAL_WRITER = """
from contextlib import closing
import sqlite3
import sys

with closing(sqlite3.connect(sys.argv[1])) as db:
    assert db.execute('PRAGMA journal_mode=WAL').fetchone() == ('wal',)
    db.execute('PRAGMA wal_autocheckpoint=0')
    db.executescript('''
        CREATE TABLE sessions (id TEXT, source TEXT, started_at REAL, parent_session_id TEXT);
        CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, timestamp REAL);
    ''')
    assert db.execute('PRAGMA wal_checkpoint(TRUNCATE)').fetchone() == (0, 0, 0)
    db.execute('INSERT INTO sessions VALUES (?, ?, ?, NULL)', (sys.argv[2], 'api_server', 1))
    db.execute('INSERT INTO messages VALUES (1, ?, ?, ?, 2)', (sys.argv[2], 'assistant', 'Committed in WAL'))
    db.commit()
    print('ready', flush=True)
    sys.stdin.read()
"""


@pytest.fixture
def wal_profile(tmp_path):
    profile = tmp_path / "runtime #%?"
    profile.mkdir()
    path = profile / "state.db"
    with subprocess.Popen(
        [sys.executable, "-I", "-c", _WAL_WRITER, str(path), _SESSION],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
    ) as writer:
        assert writer.stdout is not None and writer.stdin is not None
        try:
            assert writer.stdout.readline() == "ready\n"
            assert path.with_name("state.db-wal").stat().st_size > 0
            yield profile
        finally:
            writer.stdin.close()
            try:
                assert writer.wait(timeout=5) == 0
            except subprocess.TimeoutExpired:
                writer.kill()
                raise


@pytest.mark.platforms("linux", "macos")
@pytest.mark.parametrize("view", ["list", "detail", "run"])
def test_campaign_history_reads_committed_wal_rows(wal_profile, view):
    if view == "list":
        listing = read_activity(wal_profile, "fixture", ["default"], None, _SCOPE)
        assert not listing["partial"]
        assert [entry["ref"] for entry in listing["entries"]] == [_SESSION]
    elif view == "run":
        run = read_activity(wal_profile, "fixture", ["default"], None, {
            **_SCOPE, "kind": "session", "profile": "default", "ref": _SESSION, "view": "run",
        })
        assert run["result"] == "Committed in WAL" and run["items"] == [] and run["task"] is None
    else:
        transcript = read_activity(wal_profile, "fixture", ["default"], None, {
            **_SCOPE, "kind": "session", "profile": "default", "ref": _SESSION,
        })
        assert [message["text"] for message in transcript["messages"]] == ["Committed in WAL"]


@pytest.mark.platforms("linux", "macos")
def test_database_stays_in_open_directory_after_rename(wal_profile):
    with directory(wal_profile) as folder:
        wal_profile.rename(wal_profile.with_name("renamed"))
        wal_profile.mkdir()
        with closing(sqlite3.connect(wal_profile / "state.db")) as replacement:
            replacement.execute("CREATE TABLE sessions (id TEXT)")
            replacement.execute("INSERT INTO sessions VALUES ('replacement')")
            replacement.commit()
        with database(folder) as db:
            assert db.execute("SELECT id FROM sessions").fetchone()[0] == _SESSION
            with pytest.raises(sqlite3.OperationalError, match="readonly"):
                db.execute("PRAGMA query_only=OFF")
                db.execute("DELETE FROM sessions")


@pytest.mark.platforms("linux", "macos")
@pytest.mark.parametrize("name", ["state.db", "state.db-wal", "state.db-shm", "state.db-journal"])
@pytest.mark.parametrize("kind", ["symlink", "hardlink", "directory"])
def test_database_refuses_unverified_files(tmp_path, name, kind):
    path = tmp_path / "state.db"
    if name != path.name:
        sqlite3.connect(path).close()
    target = tmp_path / "other.db"
    sqlite3.connect(target).close()
    entry = tmp_path / name
    if kind == "symlink":
        entry.symlink_to(target)
    elif kind == "hardlink":
        os.link(target, entry)
    else:
        entry.mkdir()
    with directory(tmp_path) as folder, pytest.raises(OSError):
        with database(folder):
            pytest.fail("opened an unverified runtime file")


def test_tool_results_and_arguments_read_as_text_not_escaped_json():
    from hermes_cli.oma_workspace.campaign_activity import arguments_text, readable

    assert readable(json.dumps({"content": "1|id: newsletter\n2|name: Weekly digest", "total_lines": 2, "truncated": False})) == (
        "total_lines: 2\n\n1|id: newsletter\n2|name: Weekly digest")
    assert readable(json.dumps({"output": "", "exit_code": 1, "error": "BLOCKED"})) == "exit_code: 1\n\nBLOCKED"
    assert readable(json.dumps({"results": [{"q": "x"}]})) == '{\n  "results": [\n    {\n      "q": "x"\n    }\n  ]\n}'
    for text in ("plain words", "{not json", '"a string"', "<untrusted_tool_result>x</untrusted_tool_result>"):
        assert readable(text) == text
    assert arguments_text('{"path": "a.md", "limit": 5}') == '{\n  "path": "a.md",\n  "limit": 5\n}'
    assert arguments_text("not json") == "not json"


@pytest.mark.platforms("linux", "macos")
def test_profile_runtime_log_reads_as_a_summary_unless_raw_is_asked_for(tmp_path):
    logs = tmp_path / "profiles" / "demo__analyst" / "logs"
    logs.mkdir(parents=True)
    raw = ("2026-12-02 12:03:52,320 INFO hermes_cli.plugins: Plugin 'fal' registered image_gen provider\n"
           "2026-12-02 12:03:57,204 INFO agent.conversation_loop: API call #1: model=m provider=p in=8479 out=244 "
           "total=8723 latency=2.8s id=g\n")
    (logs / "agent.log").write_text(raw)
    request = {**_SCOPE, "kind": "profile-log", "profile": "demo__analyst", "ref": "agent.log"}
    readable = read_activity(tmp_path, "demo", ["default", "demo__analyst"], None, request)["text"]
    assert readable.startswith("Summary\n") and "Model call #1 · 2.8s · 8.5k in · 244 out" in readable
    assert "Plugin" not in readable
    assert read_activity(tmp_path, "demo", ["default", "demo__analyst"], None, {**request, "format": "raw"})["text"] == raw
    with pytest.raises(ValueError):
        read_activity(tmp_path, "demo", ["default", "demo__analyst"], None, {**request, "format": "html"})


@pytest.mark.platforms("linux", "macos")
def test_activity_feed_can_leave_out_log_files(wal_profile):
    logs = wal_profile / "profiles" / "fixture__writer" / "logs"
    logs.mkdir(parents=True)
    for name in ("agent.log", "errors.log"):
        (logs / name).write_text("2026-12-02 12:03:52,320 INFO agent: started\n")
    profiles = ["default", "fixture__writer"]
    everything = read_activity(wal_profile, "fixture", profiles, None, _SCOPE)["entries"]
    assert {entry["kind"] for entry in everything} == {"session", "profile-log"}
    work = read_activity(wal_profile, "fixture", profiles, None, {**_SCOPE, "sessions": True})["entries"]
    assert [entry["ref"] for entry in work] == [_SESSION]
    with pytest.raises(ValueError):
        read_activity(wal_profile, "fixture", profiles, None, {**_SCOPE, "sessions": "yes"})
