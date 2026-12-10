"""Files the Console user attaches to a chat message, saved where the default profile's agent can read them.

The Console uploads each file before sending the message, then names the saved paths in the message, so the agent
opens them with its own tools (`read_file`, `vision_analyze`). Uploads older than ``KEEP_DAYS`` are removed on the
next upload.
"""

from base64 import b64decode
import binascii
import os
from pathlib import Path
import re
import shutil
from secrets import token_hex
import time

from .errors import WorkspaceError
from .paths import managed_path

PATH = "/workspace/chat-files"
MAX_BYTES = 8 * 1024 * 1024
# The JSON request: the base64 file plus its name and type.
MAX_REQUEST = MAX_BYTES * 4 // 3 + 4096
KEEP_DAYS = 30
_UNSAFE = re.compile(r"[^\w.\- ()]+")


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


def save(home: Path, request: object) -> dict:
    """Save one attached file and return where the agent finds it."""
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
        folder = managed_path(home, "oma", "uploads", "chat")
        folder.mkdir(parents=True, exist_ok=True)
        _prune(folder, time.time())
        upload = folder / token_hex(8)
        upload.mkdir(mode=0o700)
        path = upload / _file_name(request["name"])
        with open(path, "xb") as file:
            file.write(content)
    except (OSError, ValueError):
        raise WorkspaceError(503, "Could not save the attached file in the agent workspace.") from None
    return {"path": str(path), "name": path.name, "size": len(content), "type": kind}
