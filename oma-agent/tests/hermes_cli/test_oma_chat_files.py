"""Files attached to a Console chat message are saved where the default profile's agent can read them."""

from base64 import b64encode
import json
import os
from pathlib import Path
from threading import Thread
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pytest

from hermes_cli.oma_workspace import chat_files
from hermes_cli.oma_workspace.errors import WorkspaceError
from hermes_cli.oma_workspace.server import WorkspaceHTTPServer


def _upload(home: Path, name: str, content: bytes, kind: str = "text/plain") -> dict:
    return chat_files.save(home, {"name": name, "type": kind, "content": b64encode(content).decode()})


def test_an_attached_file_is_saved_under_its_own_name_in_the_agent_workspace(tmp_path):
    saved = _upload(tmp_path, "Q3 report (final).pdf", b"%PDF-1.7 ...", "application/pdf")
    path = Path(saved["path"])
    assert path.read_bytes() == b"%PDF-1.7 ..."
    assert path.parent.parent == tmp_path / "oma" / "uploads" / "chat"
    assert saved == {"path": str(path), "name": "Q3 report (final).pdf", "size": len(b"%PDF-1.7 ..."), "type": "application/pdf"}
    again = _upload(tmp_path, "Q3 report (final).pdf", b"second")
    assert again["path"] != saved["path"] and path.read_bytes() == b"%PDF-1.7 ...", "the same name never overwrites"


@pytest.mark.parametrize("name, kept", [
    ("../../etc/passwd", "passwd"), ("C:\\Users\\me\\photo.png", "photo.png"), ("...", "file"), ("bad\x00name.txt", "bad-name.txt"),
])
def test_a_file_name_stays_one_safe_segment(tmp_path, name, kept):
    path = Path(_upload(tmp_path, name, b"x")["path"])
    assert path.name == kept and path.parent.parent == tmp_path / "oma" / "uploads" / "chat"


def test_empty_oversized_or_malformed_uploads_are_refused(tmp_path, monkeypatch):
    with pytest.raises(WorkspaceError, match="empty"):
        _upload(tmp_path, "a.txt", b"")
    with pytest.raises(WorkspaceError, match="could not be read"):
        chat_files.save(tmp_path, {"name": "a.txt", "type": "", "content": "not base64!"})
    with pytest.raises(WorkspaceError, match="name, type and content"):
        chat_files.save(tmp_path, {"name": "a.txt", "content": "eA=="})
    monkeypatch.setattr(chat_files, "MAX_BYTES", 4)
    with pytest.raises(WorkspaceError, match="up to") as error:
        _upload(tmp_path, "a.txt", b"12345")
    assert error.value.status == 413


def test_uploads_older_than_a_month_are_removed_on_the_next_upload(tmp_path):
    old = Path(_upload(tmp_path, "old.txt", b"old")["path"]).parent
    month_ago = time.time() - (chat_files.KEEP_DAYS + 1) * 86_400
    os.utime(old, (month_ago, month_ago))
    recent = Path(_upload(tmp_path, "new.txt", b"new")["path"])
    assert not old.exists() and recent.exists()


def test_the_console_uploads_through_the_workspace_server(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    key = "a" * 64
    with WorkspaceHTTPServer(("127.0.0.1", 0), tmp_path / "oma", key) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            def post(body, authorized=True):
                headers = {"Content-Type": "application/json", **({"Authorization": f"Bearer {key}"} if authorized else {})}
                request = Request(f"http://127.0.0.1:{server.server_port}{chat_files.PATH}",
                                  data=json.dumps(body).encode(), headers=headers)
                try:
                    with urlopen(request, timeout=10) as reply:
                        return reply.status, json.load(reply)
                except HTTPError as error:
                    with error:
                        return error.code, json.load(error)

            body = {"name": "notes.md", "type": "text/markdown", "content": b64encode(b"# Notes").decode()}
            assert post(body, authorized=False)[0] == 401
            status, saved = post(body)
            assert status == 200 and Path(saved["path"]).read_bytes() == b"# Notes"
            assert post({**body, "content": ""})[0] == 422
        finally:
            server.shutdown()
            thread.join()
