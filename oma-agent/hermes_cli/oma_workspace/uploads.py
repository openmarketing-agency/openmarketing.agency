"""Files the Console user uploads, saved where the default profile's agent can read them.

Two areas: ``chat`` holds files attached to a chat message, which the message names by path, and which are removed
after ``KEEP_DAYS``; ``onboarding`` holds files given at onboarding, which brand research reads and which the Console's
Assets page lists and serves for as long as they are kept. Each upload is ``oma/uploads/<area>/<id>/<name>``.
"""

from base64 import b64decode, b64encode
import binascii
from datetime import UTC, datetime
import errno
import mimetypes
import os
from pathlib import Path
import re
import shutil
from secrets import token_hex
import time

from .errors import WorkspaceError
from .paths import managed_path, open_directory, read_file

CHAT_PATH = "/workspace/chat-files"
ONBOARDING_PATH = "/workspace/onboarding/files"
LIST_PATH = "/workspace/uploads"
FILE_PATH = re.compile(r"/workspace/uploads/([a-f0-9]{16})")
UPLOAD_ID = re.compile(r"[a-f0-9]{16}")
MAX_BYTES = 8 * 1024 * 1024
# The JSON request: the base64 file plus its name and type.
MAX_REQUEST = MAX_BYTES * 4 // 3 + 4096
KEEP_DAYS = 30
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
            if upload.is_dir() and not upload.is_symlink() and now - upload.stat().st_mtime > KEEP_DAYS * 86_400:
                shutil.rmtree(upload)
        except OSError:
            continue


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
