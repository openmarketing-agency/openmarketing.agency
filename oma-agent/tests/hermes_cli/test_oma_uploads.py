"""Files the Console user uploads (attached to a chat message, or given at onboarding) are saved where the default
profile's agent can read them; onboarding files are listed and served back for the Assets page. A chat file can also
come in chunks, which carry videos up to 1 GB and other files up to 100 MB."""

from base64 import b64decode, b64encode
from io import BytesIO
import json
import os
from pathlib import Path
import shutil
from threading import Event, Thread
import time
from types import SimpleNamespace
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pytest

from hermes_cli.oma_workspace import uploads
from hermes_cli.oma_workspace.errors import WorkspaceError
from hermes_cli.oma_workspace.server import WorkspaceHTTPServer

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 16
GONE = "This upload is no longer available. Attach the file again."


def _upload(home: Path, name: str, content: bytes, kind: str = "text/plain", area: str = "chat") -> dict:
    return uploads.save(home, {"name": name, "type": kind, "content": b64encode(content).decode()}, area)


def _start(home: Path, size: int, name: str = "notes.txt", kind: str = "text/plain") -> str:
    started = uploads.start(home, {"name": name, "type": kind, "size": size})
    assert started == {"id": started["id"], "received": 0} and uploads.UPLOAD_ID.fullmatch(started["id"])
    return started["id"]


def _send(home: Path, upload_id: str, offset: int, chunk: bytes) -> dict:
    return uploads.append(home, upload_id, offset, BytesIO(chunk), len(chunk))


def _refused(call, *args) -> tuple[int, str]:
    with pytest.raises(WorkspaceError) as error:
        call(*args)
    return error.value.status, str(error.value)


@pytest.fixture
def roomy_disk(monkeypatch):
    """A disk with room for any upload, so that a 1 GB start doesn't depend on this machine's free space."""
    monkeypatch.setattr(uploads.shutil, "disk_usage", lambda path: SimpleNamespace(free=1 << 50))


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


def test_a_file_sent_in_chunks_is_saved_like_the_same_file_sent_whole(tmp_path):
    content = bytes(range(256)) * 3
    upload_id = _start(tmp_path, len(content), "../Launch clip (final).MOV", "video/quicktime")
    assert _send(tmp_path, upload_id, 0, content[:300]) == {"id": upload_id, "received": 300}
    assert _send(tmp_path, upload_id, 300, content[300:600]) == {"id": upload_id, "received": 600}
    finished = _send(tmp_path, upload_id, 600, content[600:])
    path = tmp_path / "oma" / "uploads" / "chat" / upload_id / "Launch clip (final).MOV"
    assert finished == {"id": upload_id, "path": str(path), "name": path.name, "size": len(content),
                        "type": "video/quicktime", "received": len(content)}
    assert path.read_bytes() == content
    assert os.listdir(path.parent) == [path.name], "the folder holds only the file"
    whole = _upload(tmp_path, "../Launch clip (final).MOV", content, "video/quicktime")
    assert {**finished, "id": whole["id"], "path": whole["path"]} == {**whole, "received": len(content)}
    assert Path(whole["path"]).parent.parent == path.parent.parent


@pytest.mark.parametrize("name, kind", [
    ("demo.mp4", "video/mp4"), ("SCREEN RECORDING.MKV", ""), ("clip.webm", "application/octet-stream"),
    ("clip", "video/x-new"),
])
def test_a_video_may_be_up_to_1_gb(tmp_path, roomy_disk, name, kind):
    _start(tmp_path, uploads.VIDEO_MAX, name, kind)
    assert _refused(uploads.start, tmp_path, {"name": name, "type": kind, "size": uploads.VIDEO_MAX + 1}) == (
        413, "Attach videos up to 1 GB.")


@pytest.mark.parametrize("name, kind", [
    ("deck.pdf", "application/pdf"), ("clip.mp4.zip", "application/zip"), ("notes", ""),
])
def test_any_other_file_may_be_up_to_100_mb(tmp_path, roomy_disk, name, kind):
    _start(tmp_path, uploads.FILE_MAX, name, kind)
    assert _refused(uploads.start, tmp_path, {"name": name, "type": kind, "size": uploads.FILE_MAX + 1}) == (
        413, "Attach files up to 100 MB, or videos up to 1 GB.")


@pytest.mark.parametrize("request_", [
    None, [], {"name": "a.txt", "type": "text/plain"},
    {"name": "a.txt", "type": "text/plain", "size": 3, "content": "eA=="},
    {"name": "a.txt", "type": "text/plain", "size": 0}, {"name": "a.txt", "type": "text/plain", "size": -1},
    {"name": "a.txt", "type": "text/plain", "size": 1.5}, {"name": "a.txt", "type": "text/plain", "size": True},
    {"name": "a.txt", "type": "text/plain", "size": "3"}, {"name": None, "type": "text/plain", "size": 3},
    {"name": "a.txt", "type": None, "size": 3},
])
def test_a_malformed_start_is_refused(tmp_path, request_):
    assert _refused(uploads.start, tmp_path, request_)[0] == 422
    assert not (tmp_path / "oma" / "uploads" / "chat").exists()


def test_a_file_the_disk_has_no_room_for_is_refused_before_any_of_it_is_sent(tmp_path, monkeypatch):
    monkeypatch.setattr(uploads.shutil, "disk_usage", lambda path: SimpleNamespace(free=uploads.DISK_MARGIN + 99))
    _start(tmp_path, 99)
    assert _refused(uploads.start, tmp_path, {"name": "a.txt", "type": "text/plain", "size": 100}) == (
        507, "There isn't enough disk space in the agent workspace for this file.")


def test_a_repeated_chunk_changes_nothing_and_a_chunk_out_of_place_is_refused(tmp_path):
    upload_id = _start(tmp_path, 10)
    assert _send(tmp_path, upload_id, 0, b"abcd") == {"id": upload_id, "received": 4}
    assert _send(tmp_path, upload_id, 0, b"abcd") == {"id": upload_id, "received": 4}, "a retried chunk is ignored"
    assert _send(tmp_path, upload_id, 2, b"cd") == {"id": upload_id, "received": 4}
    out_of_order = (409, "The upload is out of order. Attach the file again.")
    assert _refused(_send, tmp_path, upload_id, 6, b"gh") == out_of_order, "a chunk was skipped"
    assert _refused(_send, tmp_path, upload_id, 2, b"cdef") == out_of_order
    assert _refused(_send, tmp_path, upload_id, 4, b"efghijk")[0] == 422, "the chunk passes the declared size"
    finished = _send(tmp_path, upload_id, 4, b"efghij")
    assert Path(finished["path"]).read_bytes() == b"abcdefghij" and finished["received"] == 10
    assert _send(tmp_path, upload_id, 4, b"efghij") == finished, "the last chunk retried gets the finished file again"
    assert _send(tmp_path, upload_id, 0, b"abcd") == finished
    assert _refused(_send, tmp_path, upload_id, 10, b"k")[0] == 422
    assert _refused(_send, tmp_path, upload_id, 8, b"ijk") == out_of_order
    assert Path(finished["path"]).read_bytes() == b"abcdefghij"


def test_a_chunk_for_an_unknown_upload_or_through_a_symlink_is_refused(tmp_path):
    upload_id = _start(tmp_path, 4)
    for unknown in ("0" * 16, "../../etc", upload_id.upper(), ""):
        assert _refused(_send, tmp_path, unknown, 0, b"abcd") == (404, GONE)
    chat = tmp_path / "oma" / "uploads" / "chat"
    elsewhere = tmp_path / "elsewhere"
    shutil.copytree(chat / upload_id, elsewhere / upload_id)
    before = {entry.name: entry.read_bytes() for entry in (elsewhere / upload_id).iterdir()}
    (chat / ("f" * 16)).symlink_to(elsewhere / upload_id, target_is_directory=True)
    assert _refused(_send, tmp_path, "f" * 16, 0, b"abcd") == (404, GONE)
    chat.rename(tmp_path / "moved")
    chat.symlink_to(elsewhere, target_is_directory=True)
    assert _refused(_send, tmp_path, upload_id, 0, b"abcd") == (404, GONE)
    assert {entry.name: entry.read_bytes() for entry in (elsewhere / upload_id).iterdir()} == before


def test_one_upload_takes_one_chunk_at_a_time(tmp_path):
    upload_id = _start(tmp_path, 8)
    arriving, arrived = Event(), Event()

    class SlowChunk:
        def read(self, size):
            arriving.set()
            assert arrived.wait(10)
            return b"abcd"[:size]

    results = {}
    first = Thread(target=lambda: results.update(first=uploads.append(tmp_path, upload_id, 0, SlowChunk(), 4)))
    first.start()
    assert arriving.wait(10)
    second = Thread(target=lambda: results.update(second=_send(tmp_path, upload_id, 0, b"abcd")))
    second.start()
    second.join(1)
    assert second.is_alive(), "the same chunk sent again waits while the first one is still arriving"
    arrived.set()
    first.join(10)
    second.join(10)
    assert results == {"first": {"id": upload_id, "received": 4}, "second": {"id": upload_id, "received": 4}}
    assert Path(_send(tmp_path, upload_id, 4, b"efgh")["path"]).read_bytes() == b"abcdefgh"


def test_unfinished_uploads_go_a_day_after_their_last_chunk_and_finished_ones_after_a_month(tmp_path):
    now = time.time()
    chat = tmp_path / "oma" / "uploads" / "chat"

    def age(folder: Path, seconds: float, *, files: bool = True) -> None:
        for path in [*(folder.iterdir() if files else ()), folder]:
            os.utime(path, (now - seconds, now - seconds))

    stalled, active = _start(tmp_path, 8), _start(tmp_path, 8)
    for upload_id in (stalled, active):
        _send(tmp_path, upload_id, 0, b"abcd")
    age(chat / stalled, (uploads.STALE_HOURS + 1) * 3600)
    # Appending doesn't touch the folder, so only its bytes say whether an upload is still arriving.
    age(chat / active, (uploads.STALE_HOURS + 1) * 3600, files=False)
    finished_id, recent_id = _start(tmp_path, 2), _start(tmp_path, 2)
    finished, recent = (Path(_send(tmp_path, upload_id, 0, b"ok")["path"]).parent
                        for upload_id in (finished_id, recent_id))
    age(finished, (uploads.KEEP_DAYS + 1) * 86_400)
    age(recent, (uploads.KEEP_DAYS - 1) * 86_400)
    onboarding = Path(_upload(tmp_path, "deck.pdf", b"%PDF-", area="onboarding")["path"]).parent
    age(onboarding, (uploads.KEEP_DAYS + 1) * 86_400)
    _start(tmp_path, 1)
    assert not (chat / stalled).exists() and not finished.exists()
    assert (chat / active).exists() and recent.exists() and onboarding.exists()
    assert _refused(_send, tmp_path, stalled, 4, b"efgh") == (404, GONE)
    assert _send(tmp_path, active, 4, b"efgh")["received"] == 8


def test_the_console_sends_a_file_in_chunks_through_the_workspace_server(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    key = "a" * 64
    with WorkspaceHTTPServer(("127.0.0.1", 0), tmp_path / "oma", key) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            def call(path, body, method="POST", kind="application/json", authorized=True):
                headers = {"Content-Type": kind, **({"Authorization": f"Bearer {key}"} if authorized else {})}
                data = body if isinstance(body, bytes) else json.dumps(body).encode()
                request = Request(f"http://127.0.0.1:{server.server_port}{path}", data=data, headers=headers,
                                  method=method)
                try:
                    with urlopen(request, timeout=10) as reply:
                        return reply.status, json.load(reply)
                except HTTPError as error:
                    with error:
                        return error.code, json.load(error)

            def put(upload_id, offset, chunk, kind="application/octet-stream"):
                return call(f"{uploads.CHUNKED_PATH}/{upload_id}?offset={offset}", chunk, "PUT", kind)

            content = bytes(range(256)) * 40
            begin = {"name": "launch.mp4", "type": "video/mp4", "size": len(content)}
            assert call(uploads.CHUNKED_PATH, begin, authorized=False)[0] == 401
            assert call(uploads.CHUNKED_PATH, {**begin, "size": uploads.VIDEO_MAX + 1}) == (
                413, {"message": "Attach videos up to 1 GB."})
            assert call(uploads.CHUNKED_PATH, b"{not json")[0] == 422
            status, started = call(uploads.CHUNKED_PATH, begin)
            assert status == 200 and started == {"id": started["id"], "received": 0}
            upload_id = started["id"]
            assert put(upload_id, 0, content[:6000]) == (200, {"id": upload_id, "received": 6000})
            assert put(upload_id, 0, content[:6000]) == (200, {"id": upload_id, "received": 6000})
            assert put(upload_id, 6000, content[6000:], "application/json")[0] == 415
            assert put(upload_id, 6000, b"")[0] == 411
            assert put(upload_id, "six", content[6000:])[0] == 422
            assert put("0" * 16, 0, content[:6000]) == (404, {"message": GONE})
            # A whole chunk the server refuses is still read, so its reply reaches a client still sending it.
            assert put(upload_id, 7000, bytes(uploads.CHUNK_MAX)) == (
                409, {"message": "The upload is out of order. Attach the file again."})
            status, finished = put(upload_id, 6000, content[6000:])
            assert status == 200 and finished == {
                "id": upload_id, "path": str(tmp_path / "oma" / "uploads" / "chat" / upload_id / "launch.mp4"),
                "name": "launch.mp4", "size": len(content), "type": "video/mp4", "received": len(content)}
            assert Path(finished["path"]).read_bytes() == content
            monkeypatch.setattr(uploads, "CHUNK_MAX", 4)
            assert put(upload_id, 0, b"12345")[0] == 413
        finally:
            server.shutdown()
            thread.join()
