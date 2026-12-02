"""Workspace-side file tools for the OMA-managed OpenScreen app.

OpenScreen runs in its own container with a private media volume; agents cannot see that
volume, and its bearer never leaves Workspace. These two tools are answered by Workspace
itself, on the same authenticated `oma-openscreen` route as OpenScreen's own tools:

- saveExport: stream a file from the volume into the calling agent's `saves/openscreen/`.
- uploadMedia: stream a file from the calling agent's `saves/` into the volume.

Both act only for the agent the route's key belongs to, only inside that agent's `saves/`, and
only on media file types. The container side enforces its own path policy as well.
"""

import json
import os
import re
import stat
from pathlib import Path
from secrets import token_hex
from urllib.parse import quote

MEDIA_ROOT = "/srv/oma-media"
MAX_BYTES = 2 * 1024 ** 3
EXPORT_DIR = "openscreen"
MEDIA_SUFFIXES = {".mp4", ".mov", ".webm", ".gif", ".m4a", ".mp3", ".wav", ".png", ".jpg", ".jpeg", ".webp", ".svg", ".json"}
_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}")

TOOLS = [
    {
        "name": "saveExport",
        "description": (
            "Copy a finished OpenScreen file (an exportVideo MP4 or GIF, a take, a still) from the "
            f"OpenScreen media volume into your own saves/{EXPORT_DIR}/ folder, so you and the publisher can "
            "use it. Pass the absolute path OpenScreen returned. Returns where it was saved and its size."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "path": {"type": "string", "description": f"Absolute path inside {MEDIA_ROOT}, as exportVideo returned it."},
                "name": {"type": "string", "description": "File name to save as (default: the source file name)."},
            },
            "required": ["path"],
            "additionalProperties": False,
        },
        "annotations": {"readOnlyHint": False, "destructiveHint": False, "openWorldHint": False},
    },
    {
        "name": "uploadMedia",
        "description": (
            "Copy a file from your saves/ folder (a voiceover, music, a logo, an image) into the OpenScreen "
            "media volume, so OpenScreen tools such as importMedia or exportVideo's audio can use it. "
            "Returns the absolute path to pass to OpenScreen."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "file": {"type": "string", "description": "Path relative to your saves/ folder, for example voiceover.m4a."},
            },
            "required": ["file"],
            "additionalProperties": False,
        },
        "annotations": {"readOnlyHint": False, "destructiveHint": False, "openWorldHint": False},
    },
]
NAMES = frozenset(tool["name"] for tool in TOOLS)


def _result(payload: dict) -> dict:
    return {"content": [{"type": "text", "text": json.dumps(payload)}]}


def _error(message: str) -> dict:
    return {"content": [{"type": "text", "text": message}], "isError": True}


def _media_name(name: object) -> str | None:
    if not isinstance(name, str) or not _NAME.fullmatch(name) or Path(name).suffix.lower() not in MEDIA_SUFFIXES:
        return None
    return name


def _saves_dir(home: Path, agent: str, *parts: str) -> int:
    """Open (creating as needed) the agent's saves/ subfolder without following any symlink."""
    fd = os.open(home, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        for part, create in [("oma", False), ("agents", False), (agent, False), ("saves", True), *[(p, True) for p in parts]]:
            if create:
                try:
                    os.mkdir(part, 0o700, dir_fd=fd)
                except FileExistsError:
                    pass
            child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            os.close(fd)
            fd = child
        return fd
    except BaseException:
        os.close(fd)
        raise


def _files_url(endpoint, container_path: str) -> str:
    base = endpoint.url.removesuffix("/mcp")
    relative = container_path[len(MEDIA_ROOT) + 1:]
    return f"{base}/files/{quote(relative, safe='/')}"


def _inside_media(path: object) -> str | None:
    if not isinstance(path, str) or "\x00" in path or not path.startswith(MEDIA_ROOT + "/"):
        return None
    parts = path[len(MEDIA_ROOT) + 1:].split("/")
    if any(part in ("", ".", "..") for part in parts):
        return None
    return path


def save_export(home: Path, endpoint, arguments: dict) -> dict:
    import httpx

    source = _inside_media(arguments.get("path"))
    if not source:
        return _error(f"path must be an absolute file path inside {MEDIA_ROOT}, as OpenScreen returned it.")
    name = _media_name(arguments.get("name", Path(source).name))
    if not name:
        return _error("name must be a plain media file name, for example demo.mp4.")
    try:
        directory = _saves_dir(home, endpoint.agent, EXPORT_DIR)
    except OSError:
        return _error("Your saves/ folder is not available to Workspace.")
    temp = f".openscreen-{token_hex(8)}.part"
    written = 0
    try:
        with httpx.Client(timeout=httpx.Timeout(30, read=300), trust_env=False, follow_redirects=False) as client:
            with client.stream("GET", _files_url(endpoint, source), headers={"Authorization": endpoint.authorization,
                                                                            "Accept-Encoding": "identity"}) as response:
                if response.status_code == 404:
                    return _error(f"OpenScreen has no file at {source}.")
                if response.status_code != 200 or response.headers.get("Content-Encoding", "identity") != "identity":
                    return _error("OpenScreen did not return the file. Check the app and retry.")
                fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=directory)
                with os.fdopen(fd, "wb") as out:
                    for chunk in response.iter_raw():
                        written += len(chunk)
                        if written > MAX_BYTES:
                            raise ValueError("too large")
                        out.write(chunk)
                    out.flush()
                    os.fsync(out.fileno())
        os.replace(temp, name, src_dir_fd=directory, dst_dir_fd=directory)
    except ValueError:
        return _error(f"The file is larger than {MAX_BYTES // 1024 ** 3} GB.")
    except (httpx.HTTPError, OSError):
        return _error("Copying the file from OpenScreen failed. Retry, or check the app.")
    finally:
        try:
            os.unlink(temp, dir_fd=directory)
        except OSError:
            pass
        os.close(directory)
    return _result({"savedTo": str(home / "oma" / "agents" / endpoint.agent / "saves" / EXPORT_DIR / name), "bytes": written})


def upload_media(home: Path, endpoint, arguments: dict) -> dict:
    import httpx

    relative = arguments.get("file")
    if (not isinstance(relative, str) or "\x00" in relative or relative.startswith("/")
            or any(part in ("", ".", "..") for part in relative.split("/"))):
        return _error("file must be a path relative to your saves/ folder.")
    *folders, filename = relative.split("/")
    name = _media_name(filename)
    if not name or not all(_NAME.fullmatch(part) for part in folders):
        return _error("file must be a media file (audio, video or image) inside your saves/ folder.")
    try:
        directory = _saves_dir(home, endpoint.agent)
    except OSError:
        return _error("Your saves/ folder is not available to Workspace.")
    try:
        for part in folders:
            child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=directory)
            os.close(directory)
            directory = child
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
    except OSError:
        os.close(directory)
        return _error(f"There is no file saves/{relative}.")
    os.close(directory)
    target = f"{MEDIA_ROOT}/inputs/{endpoint.agent}/{name}"
    with os.fdopen(fd, "rb") as source:
        info = os.fstat(source.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            return _error(f"saves/{relative} is not a regular file.")
        if info.st_size > MAX_BYTES:
            return _error(f"The file is larger than {MAX_BYTES // 1024 ** 3} GB.")

        def chunks():
            while block := source.read(1024 * 1024):
                yield block

        try:
            with httpx.Client(timeout=httpx.Timeout(30, write=300), trust_env=False, follow_redirects=False) as client:
                response = client.put(_files_url(endpoint, target), content=chunks(),
                                      headers={"Authorization": endpoint.authorization, "Content-Length": str(info.st_size)})
            if response.status_code != 200:
                return _error("OpenScreen did not accept the file. Check the app and retry.")
        except httpx.HTTPError:
            return _error("Copying the file to OpenScreen failed. Retry, or check the app.")
    return _result({"path": target, "bytes": info.st_size})


def call(home: Path, endpoint, name: str, arguments: dict) -> dict:
    if not endpoint.agent:
        return _error("This OpenScreen route is not bound to a campaign agent.")
    if name == "saveExport":
        return save_export(home, endpoint, arguments)
    return upload_media(home, endpoint, arguments)
