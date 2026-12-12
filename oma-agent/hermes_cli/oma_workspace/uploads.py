"""Files the Console user uploads, saved where the default profile's agent can read them.

Two areas: ``chat`` holds files attached to a chat message, which the message names by path, and which are removed
after ``KEEP_DAYS``; ``onboarding`` holds files given at onboarding, which brand research reads and which the Console's
Assets page lists and serves for as long as they are kept. Each upload is ``oma/uploads/<area>/<id>/<name>``.

A file comes in one JSON request (``save``, up to ``MAX_BYTES``) or, in the chat area only, in chunks: ``start`` names
it, ``append`` adds each chunk, and the chunk that completes it finishes it. Chunks carry videos up to ``VIDEO_MAX`` and
other files up to ``FILE_MAX``. Until then the upload's folder holds the bytes so far in ``.partial`` and the name, type
and size in ``.upload.json``; when it finishes, the bytes take their name and the metadata goes, so the folder looks
like the folder of a file sent in one request.
"""

from base64 import b64decode, b64encode
import binascii
from contextlib import contextmanager
from datetime import UTC, datetime
import errno
import json
import mimetypes
import os
from pathlib import Path
import re
import shutil
from secrets import token_hex
import stat
import time

from .errors import WorkspaceError, reply_with
from .paths import managed_path, open_directory, open_relative_file, read_file

CHAT_PATH = "/workspace/chat-files"
CHUNKED_PATH = CHAT_PATH + "/uploads"
ONBOARDING_PATH = "/workspace/onboarding/files"
LIST_PATH = "/workspace/uploads"
FILE_PATH = re.compile(r"/workspace/uploads/([a-f0-9]{16})")
UPLOAD_ID = re.compile(r"[a-f0-9]{16}")
MAX_BYTES = 8 * 1024 * 1024
# The JSON request: the base64 file plus its name and type.
MAX_REQUEST = MAX_BYTES * 4 // 3 + 4096
KEEP_DAYS = 30
VIDEO_MAX = 1024**3
FILE_MAX = 100 * 1024**2
CHUNK_MAX = 8 * 1024**2
VIDEO_SUFFIXES = (".mp4", ".m4v", ".mov", ".webm", ".mkv", ".avi", ".mpeg", ".mpg", ".wmv", ".flv", ".3gp", ".ogv")
# Free space a chunked upload must leave on the disk, for the agent's own work.
DISK_MARGIN = 512 * 1024**2
STALE_HOURS = 24
_PARTIAL = ".partial"
_METADATA = ".upload.json"
_BLOCK = 1024 * 1024
_GONE = "This upload is no longer available. Attach the file again."
_NO_SPACE = "There isn't enough disk space in the agent workspace for this file."
_UNSAFE = re.compile(r"[^\w.\- ()]+")
# Shown in the browser only when the bytes are what the name says; anything else downloads.
_INLINE = {
    "image/png": lambda data: data.startswith(b"\x89PNG\r\n\x1a\n"),
    "image/jpeg": lambda data: data.startswith(b"\xff\xd8\xff"),
    "image/gif": lambda data: data.startswith((b"GIF87a", b"GIF89a")),
    "image/webp": lambda data: data.startswith(b"RIFF") and data[8:12] == b"WEBP",
    "application/pdf": lambda data: data.startswith(b"%PDF-"),
}
DOWNLOAD_TYPE = "application/octet-stream"


def _file_name(value: object) -> str:
    """The upload's own name, reduced to one safe path segment that keeps its extension."""
    name = os.path.basename(value.replace("\\", "/")) if isinstance(value, str) else ""
    name = _UNSAFE.sub("-", name).strip(" .-")[-120:].lstrip(" .-")
    return name or "file"


def _prune(folder: Path, now: float) -> None:
    for upload in folder.iterdir() if folder.is_dir() else ():
        try:
            if upload.is_dir() and not upload.is_symlink() and _expired(upload, now):
                shutil.rmtree(upload)
        except OSError:
            continue


def _expired(upload: Path, now: float) -> bool:
    """A finished upload is kept ``KEEP_DAYS``; an unfinished one until its bytes stop growing for ``STALE_HOURS``."""
    try:
        # Appending to the partial file does not change the folder's mtime.
        return now - (upload / _PARTIAL).lstat().st_mtime > STALE_HOURS * 3600
    except FileNotFoundError:
        return now - upload.stat().st_mtime > KEEP_DAYS * 86_400


def save(home: Path, request: object, area: str = "chat") -> dict:
    """Save one uploaded file and return its id and where the agent finds it."""
    if not isinstance(request, dict) or set(request) != {"name", "type", "content"}:
        raise WorkspaceError(422, "Attach a file with its name, type and content.")
    kind = request["type"] if isinstance(request["type"], str) and len(request["type"]) <= 120 else ""
    try:
        content = b64decode(request["content"], validate=True) if isinstance(request["content"], str) else b""
    except (binascii.Error, ValueError):
        raise WorkspaceError(422, "The attached file could not be read.") from None
    if not content:
        raise WorkspaceError(422, "The attached file is empty.")
    if len(content) > MAX_BYTES:
        raise WorkspaceError(413, f"Attach files up to {MAX_BYTES // (1024 * 1024)} MB.")
    try:
        folder = managed_path(home, "oma", "uploads", area)
        folder.mkdir(parents=True, exist_ok=True)
        if area == "chat":
            _prune(folder, time.time())
        upload_id = token_hex(8)
        upload = folder / upload_id
        upload.mkdir(mode=0o700)
        path = upload / _file_name(request["name"])
        with open(path, "xb") as file:
            file.write(content)
    except (OSError, ValueError):
        raise WorkspaceError(503, "Could not save the attached file in the agent workspace.") from None
    return {"id": upload_id, "path": str(path), "name": path.name, "size": len(content), "type": kind}


def post_routes(handler) -> dict:
    """The upload requests ``handler`` serves by POST path: a whole file to either area, or a chunked upload's start."""
    def save_in(area):
        return lambda: reply_with(handler, lambda: save(
            handler.server.root.parent, handler.read_update(MAX_REQUEST), area))

    return {CHAT_PATH: save_in("chat"), ONBOARDING_PATH: save_in("onboarding"),
            CHUNKED_PATH: lambda: reply_with(handler, lambda: start(handler.server.root.parent, _json(handler)))}


def start(home: Path, request: object) -> dict:
    """Begin a chat upload whose bytes come in chunks through ``append``, when its size fits its kind and the disk."""
    if not (isinstance(request, dict) and set(request) == {"name", "type", "size"} and isinstance(request["name"], str)
            and isinstance(request["type"], str) and type(request["size"]) is int and request["size"] > 0):
        raise WorkspaceError(422, "Attach a file with its name, type and size.")
    name, kind, size = request["name"], request["type"], request["size"]
    video = kind.startswith("video/") or name.lower().endswith(VIDEO_SUFFIXES)
    if size > (VIDEO_MAX if video else FILE_MAX):
        videos = f"videos up to {VIDEO_MAX // 1024**3} GB"
        message = f"Attach {videos}." if video else f"Attach files up to {FILE_MAX // 1024**2} MB, or {videos}."
        raise WorkspaceError(413, message)
    try:
        folder = managed_path(home, "oma", "uploads", "chat")
        folder.mkdir(parents=True, exist_ok=True)
        _prune(folder, time.time())
        if shutil.disk_usage(folder).free < size + DISK_MARGIN:
            raise WorkspaceError(507, _NO_SPACE)
        upload_id = token_hex(8)
        upload = folder / upload_id
        upload.mkdir(mode=0o700)
        (upload / _PARTIAL).touch(exist_ok=False)
        with open(upload / _METADATA, "x", encoding="utf-8") as file:
            json.dump({"name": _file_name(name), "type": kind if len(kind) <= 120 else "", "size": size}, file)
    except (OSError, ValueError):
        raise WorkspaceError(503, "Could not save the attached file in the agent workspace.") from None
    return {"id": upload_id, "received": 0}


def append(home: Path, upload_id: str, offset: int, body, length: int) -> dict:
    """Add the chunk of ``length`` bytes that ``body`` holds at ``offset`` of a chat upload begun with ``start``.

    The chunk that completes the file finishes the upload and returns what ``save`` returns, plus ``received``. A chunk
    that already arrived is left unread and the current state returned, so a client can retry any chunk whose reply it
    lost; a chunk at any other offset is refused.
    """
    with _locked_folder(home, upload_id) as folder:
        names = os.listdir(folder)
        if _PARTIAL not in names:
            finished = _finished(home, upload_id, folder, names)
            # Every byte is in, so the only chunk it takes is one that already arrived.
            _is_new(offset, length, finished["size"], finished["size"])
            return finished
        meta = _metadata(folder)
        with _partial(folder) as partial:
            received = os.fstat(partial).st_size
            if not _is_new(offset, length, received, meta["size"]):
                return {"id": upload_id, "received": received}
            _write(partial, body, length, received)
        received += length
        if received < meta["size"]:
            return {"id": upload_id, "received": received}
        return _finish(home, upload_id, folder, meta)


def serve_chunk(handler) -> None:
    """PUT ``CHUNKED_PATH/<id>?offset=<n>``: one chunk of a chat upload, its bytes as the request body."""
    length = _content_length(handler.headers)
    body = _Body(handler.rfile, length if length <= CHUNK_MAX else 0)
    try:
        if handler.headers.get_content_type() != "application/octet-stream":
            raise WorkspaceError(415, "This part of the file came in the wrong format. Attach the file again.")
        if not length:
            raise WorkspaceError(411, "This part of the file came without its size. Attach the file again.")
        if length > CHUNK_MAX:
            raise WorkspaceError(413, "This part of the file is too large. Attach the file again.")
        upload_id, offset = _chunk_target(handler.path)
        status, result = 200, append(handler.server.root.parent, upload_id, offset, body, length)
    except WorkspaceError as error:
        status, result = error.status, {"message": str(error)}
    except OSError:
        status, result = 503, {"message": "Could not save the attached file in the agent workspace."}
    # A client still sending the chunk could miss a reply sent before the rest of it is read.
    body.drain()
    handler.reply(status, result)


class _Body:
    """A request body of a declared length, read in blocks; what is left can be drained before replying."""

    def __init__(self, stream, length: int):
        self._stream, self._left = stream, length

    def read(self, size: int) -> bytes:
        try:
            block = self._stream.read(min(size, self._left)) if self._left else b""
        except OSError:  # the socket timed out, or the client went away
            block = b""
        self._left = self._left - len(block) if block else 0
        return block

    def drain(self) -> None:
        while self.read(_BLOCK):
            pass


def _content_length(headers) -> int:
    """The body's declared length; 0 when it is missing, malformed or sent in chunked encoding."""
    value = headers.get("Content-Length", "")
    return int(value) if re.fullmatch(r"[0-9]{1,12}", value) and "Transfer-Encoding" not in headers else 0


def _json(handler) -> object:
    """The request's short JSON body, or None, which ``start`` refuses, when it is missing, too long or not JSON."""
    length = _content_length(handler.headers)
    try:
        return json.loads(handler.rfile.read(length)) if 0 < length <= 16 * 1024 else None
    except (ValueError, RecursionError):
        return None


def _chunk_target(path: str) -> tuple[str, int]:
    """The upload id and the offset that a chunk's URL names."""
    route, _, query = path.partition("?")
    offset = re.fullmatch(r"offset=([0-9]{1,12})", query)
    if not offset:
        raise WorkspaceError(422, "This part of the file could not be read. Attach the file again.")
    return route.removeprefix(CHUNKED_PATH + "/"), int(offset[1])


@contextmanager
def _locked_folder(home: Path, upload_id: str):
    """The chat upload's folder, locked so that its chunks are added one at a time."""
    import fcntl  # POSIX only; the module itself still imports on Windows

    folder = _open_folder(home, upload_id)
    try:
        fcntl.flock(folder, fcntl.LOCK_EX)
        yield folder
    finally:
        os.close(folder)


def _open_folder(home: Path, upload_id: str) -> int:
    """The chat upload's folder, opened without following a symlink below ``home``."""
    if UPLOAD_ID.fullmatch(upload_id):
        try:
            with (open_directory(home / "oma") as oma,
                  open_relative_file(oma, ["uploads", "chat", upload_id]) as (chat, name)):
                return os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=chat)
        except (FileNotFoundError, NotADirectoryError):
            pass
        except OSError as error:
            if error.errno != errno.ELOOP:
                raise
    raise WorkspaceError(404, _GONE)


@contextmanager
def _partial(folder: int):
    """The unfinished upload's bytes so far, open for appending."""
    try:
        fd = os.open(_PARTIAL, os.O_WRONLY | os.O_APPEND | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=folder)
    except OSError:  # a symlink, or anything else no upload leaves there
        raise WorkspaceError(404, _GONE) from None
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise WorkspaceError(404, _GONE)
        yield fd
    finally:
        os.close(fd)


def _metadata(folder: int) -> dict:
    """The unfinished upload's name, type and size, as ``start`` saved them."""
    try:
        meta = json.loads(read_file(folder, _METADATA, max_size=8192)[0])
    except (OSError, ValueError, WorkspaceError):
        meta = None
    if not (isinstance(meta, dict) and set(meta) == {"name", "type", "size"} and isinstance(meta["name"], str)
            and meta["name"] == _file_name(meta["name"]) and isinstance(meta["type"], str)
            and type(meta["size"]) is int and meta["size"] > 0):
        raise WorkspaceError(404, _GONE)
    return meta


def _is_new(offset: int, length: int, received: int, size: int) -> bool:
    """Whether a chunk comes next (True) or already arrived (False); a chunk anywhere else is refused."""
    if offset + length <= received:
        return False
    if offset != received:
        raise WorkspaceError(409, "The upload is out of order. Attach the file again.")
    if received + length > size:
        raise WorkspaceError(422, "This part goes past the end of the file. Attach the file again.")
    return True


def _write(partial: int, body, length: int, received: int) -> None:
    """Append the chunk; when it doesn't all arrive or fit, the file goes back to the ``received`` bytes it had."""
    try:
        while length:
            block = body.read(min(length, _BLOCK))
            if not block:
                raise WorkspaceError(408, "The upload was interrupted. Attach the file again.")
            view = memoryview(block)
            while view:
                view = view[os.write(partial, view):]
            length -= len(block)
    except (WorkspaceError, OSError) as error:
        os.ftruncate(partial, received)
        if isinstance(error, OSError) and error.errno in (errno.ENOSPC, errno.EDQUOT):
            raise WorkspaceError(507, _NO_SPACE) from None
        raise


def _finish(home: Path, upload_id: str, folder: int, meta: dict) -> dict:
    """Give the bytes their name and drop the metadata, which leaves the folder as a one-request upload leaves it."""
    os.rename(_PARTIAL, meta["name"], src_dir_fd=folder, dst_dir_fd=folder)
    os.unlink(_METADATA, dir_fd=folder)
    return _record(home, upload_id, meta["name"], meta["size"], meta["type"])


def _finished(home: Path, upload_id: str, folder: int, names: list[str]) -> dict:
    """A finished upload, read from its one file. Its metadata is gone, so the type is guessed from the name."""
    files = [name for name in names if not name.startswith(".")]
    info = os.stat(files[0], dir_fd=folder, follow_symlinks=False) if len(files) == 1 else None
    if info is None or not stat.S_ISREG(info.st_mode):
        raise WorkspaceError(404, _GONE)
    return _record(home, upload_id, files[0], info.st_size, mimetypes.guess_type(files[0])[0] or "")


def _record(home: Path, upload_id: str, name: str, size: int, kind: str) -> dict:
    path = home / "oma" / "uploads" / "chat" / upload_id / name
    return {"id": upload_id, "path": str(path), "name": name, "size": size, "type": kind, "received": size}


def onboarding_file(home: Path, upload_id: object) -> Path:
    """The saved path of one onboarding upload; 422 when there is no such upload."""
    if isinstance(upload_id, str) and UPLOAD_ID.fullmatch(upload_id):
        try:
            folder = managed_path(home, "oma", "uploads", "onboarding", upload_id)
            files = [entry for entry in folder.iterdir() if entry.is_file() and not entry.is_symlink()]
        except (OSError, ValueError):
            files = []
        if len(files) == 1:
            return files[0]
    raise WorkspaceError(422, "An attached file is no longer available. Attach it again.")


def list_uploads(home: Path) -> dict:
    """The files given at onboarding, newest first, for the Assets page."""
    try:
        folder = managed_path(home, "oma", "uploads", "onboarding")
        ids = [entry.name for entry in folder.iterdir() if UPLOAD_ID.fullmatch(entry.name)] if folder.is_dir() else []
    except (OSError, ValueError):
        ids = []
    items = []
    for upload_id in ids:
        try:
            path = onboarding_file(home, upload_id)
            info = path.stat()
        except (OSError, WorkspaceError):
            continue
        items.append({"id": upload_id, "name": path.name, "size": info.st_size,
                      "type": mimetypes.guess_type(path.name)[0] or "",
                      "createdAt": datetime.fromtimestamp(info.st_mtime, UTC).isoformat(timespec="seconds")})
    items.sort(key=lambda item: item["createdAt"], reverse=True)
    return {"uploads": items}


def read_upload(home: Path, upload_id: str) -> dict:
    """One onboarding upload's bytes, typed for inline display only when its content matches its name."""
    missing = WorkspaceError(404, "This file is not available.")
    try:
        path = onboarding_file(home, upload_id)
        with open_directory(path.parent) as folder:
            content, _ = read_file(folder, path.name, max_size=MAX_BYTES)
    except (FileNotFoundError, NotADirectoryError, WorkspaceError):
        raise missing from None
    except OSError as error:
        if error.errno != errno.ELOOP:
            raise
        raise missing from None
    guessed = mimetypes.guess_type(path.name)[0] or ""
    media = guessed if guessed in _INLINE and _INLINE[guessed](content) else DOWNLOAD_TYPE
    return {"filename": path.name, "mediaType": media, "content": b64encode(content).decode("ascii")}
