"""Files the Console user uploads (attached to a chat message, or given at onboarding) are saved where the default
profile's agent can read them; onboarding files are listed and served back for the Assets page."""

from base64 import b64decode, b64encode
import json
import os
from pathlib import Path
from threading import Thread
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pytest

from hermes_cli.oma_workspace import uploads
from hermes_cli.oma_workspace.errors import WorkspaceError
from hermes_cli.oma_workspace.server import WorkspaceHTTPServer

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 16


def _upload(home: Path, name: str, content: bytes, kind: str = "text/plain", area: str = "chat") -> dict:
    return uploads.save(home, {"name": name, "type": kind, "content": b64encode(content).decode()}, area)


def test_an_attached_file_is_saved_under_its_own_name_in_the_agent_workspace(tmp_path):
    saved = _upload(tmp_path, "Q3 report (final).pdf", b"%PDF-1.7 ...", "application/pdf")
    path = Path(saved["path"])
    assert path.read_bytes() == b"%PDF-1.7 ..."
    assert path.parent.parent == tmp_path / "oma" / "uploads" / "chat"
    assert saved == {"id": path.parent.name, "path": str(path), "name": "Q3 report (final).pdf",
                     "size": len(b"%PDF-1.7 ..."), "type": "application/pdf"}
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
        uploads.save(tmp_path, {"name": "a.txt", "type": "", "content": "not base64!"})
    with pytest.raises(WorkspaceError, match="name, type and content"):
        uploads.save(tmp_path, {"name": "a.txt", "content": "eA=="})
    monkeypatch.setattr(uploads, "MAX_BYTES", 4)
    with pytest.raises(WorkspaceError, match="up to") as error:
        _upload(tmp_path, "a.txt", b"12345")
    assert error.value.status == 413


def test_chat_uploads_older_than_a_month_are_removed_on_the_next_upload_but_onboarding_files_stay(tmp_path):
    month_ago = time.time() - (uploads.KEEP_DAYS + 1) * 86_400
    old = Path(_upload(tmp_path, "old.txt", b"old")["path"]).parent
    kept = Path(_upload(tmp_path, "deck.pdf", b"%PDF-", area="onboarding")["path"]).parent
    for folder in (old, kept):
        os.utime(folder, (month_ago, month_ago))
    recent = Path(_upload(tmp_path, "new.txt", b"new")["path"])
    _upload(tmp_path, "later.txt", b"later", area="onboarding")
    assert not old.exists() and recent.exists() and kept.exists()


def test_onboarding_files_are_listed_newest_first_and_served_inline_only_when_they_are_what_they_say(tmp_path):
    logo = _upload(tmp_path, "logo.png", PNG, "image/png", "onboarding")
    fake = _upload(tmp_path, "fake.png", b"<script>alert(1)</script>", "image/png", "onboarding")
    _upload(tmp_path, "chat.txt", b"not listed")
    old = time.time() - 60
    os.utime(Path(logo["path"]), (old, old))
    listed = uploads.list_uploads(tmp_path)["uploads"]
    assert [item["name"] for item in listed] == ["fake.png", "logo.png"], "chat attachments aren't onboarding files"
    assert listed[1] == {"id": logo["id"], "name": "logo.png", "size": len(PNG), "type": "image/png",
                         "createdAt": listed[1]["createdAt"]}
    served = uploads.read_upload(tmp_path, logo["id"])
    assert served["mediaType"] == "image/png" and b64decode(served["content"]) == PNG
    assert uploads.read_upload(tmp_path, fake["id"])["mediaType"] == "application/octet-stream"
    for missing in ("0" * 16, "../../etc"):
        with pytest.raises(WorkspaceError) as error:
            uploads.read_upload(tmp_path, missing)
        assert error.value.status == 404
    assert uploads.onboarding_file(tmp_path, logo["id"]) == Path(logo["path"])
    with pytest.raises(WorkspaceError, match="no longer available"):
        uploads.onboarding_file(tmp_path, Path(_upload(tmp_path, "c.txt", b"c")["path"]).parent.name)


def test_the_console_uploads_and_reads_files_through_the_workspace_server(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    key = "a" * 64
    with WorkspaceHTTPServer(("127.0.0.1", 0), tmp_path / "oma", key) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            def call(path, body=None, authorized=True):
                headers = {"Content-Type": "application/json", **({"Authorization": f"Bearer {key}"} if authorized else {})}
                request = Request(f"http://127.0.0.1:{server.server_port}{path}",
                                  data=None if body is None else json.dumps(body).encode(), headers=headers)
                try:
                    with urlopen(request, timeout=10) as reply:
                        return reply.status, json.load(reply)
                except HTTPError as error:
                    with error:
                        return error.code, json.load(error)

            body = {"name": "notes.md", "type": "text/markdown", "content": b64encode(b"# Notes").decode()}
            assert call(uploads.CHAT_PATH, body, authorized=False)[0] == 401
            status, saved = call(uploads.CHAT_PATH, body)
            assert status == 200 and Path(saved["path"]).read_bytes() == b"# Notes"
            assert call(uploads.CHAT_PATH, {**body, "content": ""})[0] == 422
            status, deck = call(uploads.ONBOARDING_PATH, {**body, "name": "logo.png", "content": b64encode(PNG).decode()})
            assert status == 200 and Path(deck["path"]).parent.parent.name == "onboarding"
            assert call(uploads.LIST_PATH)[1]["uploads"][0]["id"] == deck["id"]
            status, served = call(f"{uploads.LIST_PATH}/{deck['id']}")
            assert status == 200 and served["mediaType"] == "image/png" and served["filename"] == "logo.png"
            assert call(f"{uploads.LIST_PATH}/{saved['id']}")[0] == 404, "chat attachments aren't served"
        finally:
            server.shutdown()
            thread.join()
