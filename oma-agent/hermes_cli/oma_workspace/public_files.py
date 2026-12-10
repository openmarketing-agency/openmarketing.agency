"""Public files: images, videos, documents and pages that anyone with the link can open.

Use these for anything that must be reachable without a Console session, such as an image a social network or an
email fetches by URL. For something the user should review, publish a preview instead (``previews.py``).

OMA installs share ``.oma/static`` between the Agent, which writes it, and the Console, which serves it read-only at
``/static/<id>/<file>``. The supervisor passes its path as ``OMA_STATIC_DIR``. Each publish copies into a new
directory under a random ID, so a link never changes what it shows and cannot be guessed from another one. Files are
world-readable on purpose: they are public, and the Console may run as a different user than the Agent.

Agents publish with ``hermes --run-module hermes_cli.oma_workspace.public_files publish <file or folder>``.
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import shutil
import stat
import sys
from secrets import token_hex
from urllib.parse import quote

MAX_FILES = 500
MAX_FILE_SIZE = 200 * 1024 * 1024
MAX_TOTAL_SIZE = 500 * 1024 * 1024
_ID = re.compile(r"[a-f0-9]{32}")
_PART = re.compile(r"[^\\/:#?%\x00-\x1f\x7f]+")


class PublicFileError(ValueError):
    pass


def static_root() -> Path:
    configured = os.environ.get("OMA_STATIC_DIR", "").strip()
    if not configured:
        raise PublicFileError("Public files are not set up in this installation (OMA_STATIC_DIR is unset).")
    root = Path(configured)
    if root.is_symlink() or not root.is_dir():
        raise PublicFileError(f"The public files directory {root} is missing.")
    return root


def _valid_relative(relative: str) -> bool:
    parts = relative.split("/")
    return 0 < len(relative) <= 512 and len(parts) <= 16 and all(
        part and not part.startswith(".") and _PART.fullmatch(part) for part in parts)


def _collect(source: Path) -> list[tuple[str, Path]]:
    if source.is_symlink() or not source.exists():
        raise PublicFileError(f"No file or folder at {source}.")
    if source.is_file():
        entries = [(source.name, source)]
    else:
        entries = []
        for directory, subdirs, names in os.walk(source, followlinks=False):
            subdirs[:] = sorted(name for name in subdirs if not name.startswith("."))
            for name in sorted(names):
                path = Path(directory) / name
                if not name.startswith(".") and stat.S_ISREG(path.lstat().st_mode):
                    entries.append((path.relative_to(source).as_posix(), path))
    if not entries:
        raise PublicFileError(f"{source} has no files to publish.")
    total = 0
    for relative, path in entries:
        if not _valid_relative(relative):
            raise PublicFileError(f"Unsupported file name: {relative}. Rename it without leading dots or : # ? %.")
        size = path.lstat().st_size
        if size > MAX_FILE_SIZE:
            raise PublicFileError(f"{relative} is larger than {MAX_FILE_SIZE // 1024 // 1024} MB.")
        total += size
    if len(entries) > MAX_FILES or total > MAX_TOTAL_SIZE:
        raise PublicFileError(f"One publish holds at most {MAX_FILES} files and {MAX_TOTAL_SIZE // 1024 // 1024} MB.")
    return entries


def file_path(file_id: str, relative: str) -> str:
    """The Console path that serves one published file."""
    return f"/static/{file_id}/" + "/".join(quote(part, safe="") for part in relative.split("/"))


def publish(source: Path, root: Path | None = None) -> dict:
    """Copy a file, or a folder's files, under a new random ID and return the ID and each file's Console path."""
    entries = _collect(source.expanduser())
    root = root or static_root()
    file_id = token_hex(16)
    _commit(root, file_id, [(relative, lambda target, path=path: shutil.copyfile(path, target, follow_symlinks=False))
                            for relative, path in entries])
    return {"id": file_id, "files": [file_path(file_id, relative) for relative, _ in entries]}


def publish_content(name: str, content: bytes, file_id: str, root: Path | None = None) -> str:
    """Put one file online under the given ID, once: a retry with the same ID returns the existing Console path.

    Callers derive the ID from something that is not itself public, such as an approved publication's revision.
    """
    if not _ID.fullmatch(file_id) or not _valid_relative(name) or "/" in name:
        raise PublicFileError(f"Can't publish {name!r} as a public file.")
    if len(content) > MAX_FILE_SIZE:
        raise PublicFileError(f"{name} is larger than {MAX_FILE_SIZE // 1024 // 1024} MB.")
    root = root or static_root()
    if not (root / file_id / name).is_file():
        try:
            _commit(root, file_id, [(name, lambda target: target.write_bytes(content))])
        except FileExistsError:
            pass  # A concurrent retry published it first.
        except OSError as error:
            if not (root / file_id / name).is_file():
                raise PublicFileError(f"Couldn't publish {name}: {error.strerror or error}.") from None
    return file_path(file_id, name)


def _commit(root: Path, file_id: str, writers: list) -> None:
    """Write files into a private stage, then rename it into place so a link never serves half a publish."""
    stage = root / f".stage-{token_hex(16)}"
    stage.mkdir(mode=0o755)
    try:
        os.chmod(stage, 0o755)  # The Agent's umask is private; the Console reads these as another user.
        for relative, write in writers:
            target = stage.joinpath(*relative.split("/"))
            for parent in reversed(target.relative_to(stage).parents[:-1]):
                if not (stage / parent).is_dir():
                    (stage / parent).mkdir(mode=0o755)
                    os.chmod(stage / parent, 0o755)
            write(target)
            os.chmod(target, 0o644)
        os.rename(stage, root / file_id)
    finally:
        shutil.rmtree(stage, ignore_errors=True)


def public_base() -> str:
    """The Console's address when a platform on the internet can fetch from it (HTTPS), else ""."""
    from hermes_cli.oma_workspace.links import console_base

    base = console_base()
    return base if base.startswith("https://") else ""


def delete(file_id: str, root: Path | None = None) -> None:
    """Remove everything one publish put online."""
    root = root or static_root()
    target = root / file_id
    if not _ID.fullmatch(file_id) or target.is_symlink() or not target.is_dir():
        raise PublicFileError(f"No public files with ID {file_id}.")
    trash = root / f".deleted-{token_hex(8)}"
    os.rename(target, trash)  # Offline at once, even if removing the files takes a moment.
    shutil.rmtree(trash, ignore_errors=True)


def main(argv: list[str] | None = None) -> int:
    from hermes_cli.oma_workspace.links import console_base

    parser = argparse.ArgumentParser(description="Publish files at public URLs served by the OMA Console.")
    commands = parser.add_subparsers(dest="command", required=True)
    publish_cmd = commands.add_parser("publish", help="Publish a file, or every file in a folder, at a new public URL.")
    publish_cmd.add_argument("source")
    delete_cmd = commands.add_parser("delete", help="Take one publish's files offline.")
    delete_cmd.add_argument("id")
    args = parser.parse_args(argv)
    try:
        if args.command == "publish":
            result = publish(Path(args.source))
            base = console_base()
            urls = [base + path for path in result["files"]]
            output = {"id": result["id"], "url": urls[0], "urls": urls}
            if not base:
                output["warning"] = "The Console's public address is unknown, so these URLs are relative to it."
            print(json.dumps(output))
        else:
            delete(args.id)
            print(json.dumps({"deleted": args.id}))
    except (PublicFileError, OSError) as error:
        print(f"OMA public files: {error}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
