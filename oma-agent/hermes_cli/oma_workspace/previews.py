"""Generated assets: folders of HTML, CSS, scripts and images that agents make and the Console shows for review.

An agent publishes a folder as a new version of a named preview, for example a newsletter template or a landing
page, and sends the user the Console link. Files live under ``<default home>/oma/previews/<campaign>/<name>/v<N>/``
and never change once published, so an approval always refers to exactly what was shown. To change one, the owner
asks an agent from the Console, which publishes the result as a new version; the owner can also delete one version or
the whole asset.

The Console serves them from a sandboxed origin of their own, with scripts allowed.

Agents publish with ``hermes --run-module hermes_cli.oma_workspace.previews publish <campaign> <name> <folder>``.
"""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
import mimetypes
import os
from pathlib import Path
import re
import shutil
import stat
import sys
from secrets import token_hex

from hermes_constants import get_default_hermes_root, get_hermes_home

SLUG = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
MAX_FILES = 500
MAX_FILE_SIZE = 10 * 1024 * 1024  # Fits one Console workspace response once base64-encoded.
MAX_TOTAL_SIZE = 50 * 1024 * 1024
MAX_VERSIONS = 200
META = "preview.json"
_PART = re.compile(r"[^\\:#?%\x00-\x1f\x7f]+")


class PreviewError(ValueError):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


def valid_slug(value: object) -> bool:
    return isinstance(value, str) and 0 < len(value) <= 64 and SLUG.fullmatch(value) is not None


def file_parts(value: object) -> list[str] | None:
    """A safe relative file path inside a preview, as parts, or None."""
    if not isinstance(value, str) or not 0 < len(value) <= 512:
        return None
    parts = value.split("/")
    if len(parts) > 16 or any(not part or part.startswith(".") or not _PART.fullmatch(part) for part in parts):
        return None
    return parts


def previews_root(home: Path | None = None) -> Path:
    return get_default_hermes_root(home=home or get_hermes_home()) / "oma" / "previews"


def _versions(directory: Path) -> list[int]:
    try:
        names = os.listdir(directory)
    except FileNotFoundError:
        return []
    return sorted(int(name[1:]) for name in names if re.fullmatch(r"v[1-9][0-9]{0,5}", name))


def _collect(source: Path) -> list[tuple[str, Path, int]]:
    files, total = [], 0
    for directory, subdirs, names in os.walk(source, followlinks=False):
        subdirs[:] = sorted(name for name in subdirs if not name.startswith("."))
        for name in sorted(names):
            if name.startswith("."):
                continue
            path = Path(directory) / name
            info = path.lstat()
            if not stat.S_ISREG(info.st_mode):
                continue
            relative = path.relative_to(source).as_posix()
            if file_parts(relative) is None:
                raise PreviewError(422, f"Unsupported file name in the preview: {relative}")
            if info.st_size > MAX_FILE_SIZE:
                raise PreviewError(422, f"{relative} is larger than {MAX_FILE_SIZE // 1024 // 1024} MB.")
            total += info.st_size
            files.append((relative, path, info.st_size))
            if len(files) > MAX_FILES or total > MAX_TOTAL_SIZE:
                raise PreviewError(422, f"A preview holds at most {MAX_FILES} files and {MAX_TOTAL_SIZE // 1024 // 1024} MB.")
    return files


def publish(campaign: str, name: str, source: Path, *, title: str = "", entry: str = "index.html",
            home: Path | None = None) -> dict:
    """Copy a folder (or a single file) in as the next version of a preview and return its metadata."""
    if not valid_slug(campaign) or not valid_slug(name):
        raise PreviewError(422, "Campaign and preview names are lowercase words joined by hyphens.")
    source = source.expanduser()
    if source.is_file() and not source.is_symlink():
        entry = source.name
        files = [(source.name, source, source.stat().st_size)]
        if file_parts(entry) is None or files[0][2] > MAX_FILE_SIZE:
            raise PreviewError(422, "This file can't be published as a preview.")
    elif source.is_dir() and not source.is_symlink():
        files = _collect(source)
    else:
        raise PreviewError(404, f"No file or folder at {source}.")
    if file_parts(entry) is None or entry not in {path for path, _, _ in files}:
        raise PreviewError(422, f"The preview needs its entry file, {entry}.")
    title = " ".join(str(title).split())[:200] or name.replace("-", " ").capitalize()

    directory = previews_root(home) / campaign / name
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    stage = directory / f".stage-{token_hex(8)}"
    stage.mkdir(mode=0o700)
    try:
        for relative, path, _ in files:
            target = stage.joinpath(*relative.split("/"))
            target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            shutil.copyfile(path, target, follow_symlinks=False)
        meta = {"campaign": campaign, "name": name, "title": title, "entry": entry,
                "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                "files": [{"path": relative, "size": size} for relative, _, size in files]}
        for _ in range(5):
            versions = _versions(directory)
            if len(versions) >= MAX_VERSIONS:
                raise PreviewError(422, f"{name} already has {MAX_VERSIONS} versions; publish under a new name.")
            version = (versions[-1] if versions else 0) + 1
            meta["version"] = version
            (stage / META).write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
            try:
                os.rename(stage, directory / f"v{version}")  # Fails if another publish took this number.
                return meta
            except OSError:
                continue
        raise PreviewError(409, "Another publish of this preview is in progress; try again.")
    finally:
        shutil.rmtree(stage, ignore_errors=True)


def _meta(version_dir: Path) -> dict | None:
    try:
        meta = json.loads((version_dir / META).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return meta if isinstance(meta, dict) else None


def list_previews(root: Path, campaign: str | None = None) -> list[dict]:
    """Every preview with its versions, newest first. ``root`` is the default home's ``oma`` folder."""
    base = root / "previews"
    campaigns = [campaign] if campaign else sorted(os.listdir(base)) if base.is_dir() else []
    result = []
    for campaign_id in campaigns:
        if not valid_slug(campaign_id) or not (base / campaign_id).is_dir():
            continue
        for name in sorted(os.listdir(base / campaign_id)):
            if not valid_slug(name):
                continue
            versions = []
            for version in reversed(_versions(base / campaign_id / name)):
                meta = _meta(base / campaign_id / name / f"v{version}")
                if meta:
                    versions.append({"version": version, "title": str(meta.get("title", "")),
                                     "entry": str(meta.get("entry", "index.html")),
                                     "createdAt": str(meta.get("created_at", "")),
                                     "files": len(meta.get("files") or [])})
            if versions:
                result.append({"campaign": campaign_id, "name": name, "title": versions[0]["title"],
                               "versions": versions})
    result.sort(key=lambda item: item["versions"][0]["createdAt"], reverse=True)
    return result


def read_preview_file(root: Path, campaign: str, name: str, version: int, path: str) -> tuple[bytes, str]:
    """One file of a published version, read without following symlinks, with its media type."""
    missing = PreviewError(404, "This preview file is not available.")
    parts = file_parts(path)
    if not valid_slug(campaign) or not valid_slug(name) or not isinstance(version, int) or version < 1 or not parts:
        raise missing
    if parts == [META]:
        raise missing
    flags = os.O_RDONLY | os.O_NOFOLLOW
    fds = []
    try:
        fd = os.open(root / "previews", flags | os.O_DIRECTORY)
        fds.append(fd)
        for part in [campaign, name, f"v{version}", *parts[:-1]]:
            fd = os.open(part, flags | os.O_DIRECTORY, dir_fd=fd)
            fds.append(fd)
        file_fd = os.open(parts[-1], flags | os.O_NONBLOCK, dir_fd=fd)
        with os.fdopen(file_fd, "rb") as handle:
            info = os.fstat(handle.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_FILE_SIZE:
                raise missing
            content = handle.read(MAX_FILE_SIZE + 1)
    except OSError:
        raise missing from None
    finally:
        for fd in reversed(fds):
            os.close(fd)
    media = mimetypes.guess_type(parts[-1])[0] or "application/octet-stream"
    if media.startswith("text/") or media in {"application/javascript", "application/json", "image/svg+xml"}:
        media += "; charset=utf-8"
    return content, media


_EDITABLE = {"application/javascript", "application/json", "image/svg+xml", "application/xml"}


def editable(path: str) -> bool:
    """Text files the Console can edit in place: HTML, CSS, scripts, JSON, SVG, Markdown and plain text."""
    media = mimetypes.guess_type(path)[0] or ""
    return media.startswith("text/") or media in _EDITABLE or path.lower().endswith((".md", ".mjml"))


def version_detail(root: Path, campaign: str, name: str, version: int) -> dict:
    """One version's metadata with its files, each marked editable or not."""
    if not valid_slug(campaign) or not valid_slug(name) or not isinstance(version, int) or version < 1:
        raise PreviewError(404, "This asset version is not available.")
    meta = _meta(root / "previews" / campaign / name / f"v{version}")
    if not meta:
        raise PreviewError(404, "This asset version is not available.")
    files = [{"path": str(item.get("path")), "size": int(item.get("size") or 0), "editable": editable(str(item.get("path")))}
             for item in meta.get("files") or [] if isinstance(item, dict) and file_parts(item.get("path"))]
    return {"campaign": campaign, "name": name, "version": version, "title": str(meta.get("title", "")),
            "entry": str(meta.get("entry", "index.html")), "createdAt": str(meta.get("created_at", "")),
            "editedBy": str(meta.get("edited_by", "")), "basedOn": meta.get("based_on"), "files": files}


def delete(root: Path, campaign: str, name: str, version: int | None = None) -> dict:
    """Delete one version, or the whole asset when ``version`` is None. Returns the versions left."""
    if not valid_slug(campaign) or not valid_slug(name):
        raise PreviewError(404, "This asset is not available.")
    directory = root / "previews" / campaign / name
    if directory.is_symlink() or not directory.is_dir():
        raise PreviewError(404, "This asset is not available.")
    if version is None:
        target = directory
    elif version in _versions(directory):
        target = directory / f"v{version}"
    else:
        raise PreviewError(404, "This asset version is not available.")
    trash = directory.parent / f".deleted-{token_hex(8)}"
    os.rename(target, trash)  # Gone from listings at once, even if removing the files takes a moment.
    shutil.rmtree(trash, ignore_errors=True)
    left = _versions(directory) if version is not None else []
    if version is not None and not left:
        shutil.rmtree(directory, ignore_errors=True)
    return {"versions": left}


def main(argv: list[str] | None = None) -> int:
    from hermes_cli.oma_workspace.links import link, preview_path

    parser = argparse.ArgumentParser(description="Publish files as a preview the user can open in the OMA Console.")
    commands = parser.add_subparsers(dest="command", required=True)
    publish_cmd = commands.add_parser("publish", help="Publish a folder or file as the next version of a preview.")
    publish_cmd.add_argument("campaign")
    publish_cmd.add_argument("name", help="Lowercase words joined by hyphens, such as issue-template.")
    publish_cmd.add_argument("source", help="The folder to publish (with index.html), or a single file.")
    publish_cmd.add_argument("--title", default="")
    publish_cmd.add_argument("--entry", default="index.html", help="The file a folder opens with.")
    list_cmd = commands.add_parser("list", help="List published previews.")
    list_cmd.add_argument("campaign", nargs="?")
    args = parser.parse_args(argv)
    try:
        if args.command == "publish":
            meta = publish(args.campaign, args.name, Path(args.source), title=args.title, entry=args.entry)
            print(json.dumps({"campaign": meta["campaign"], "name": meta["name"], "version": meta["version"],
                              "title": meta["title"], "files": len(meta["files"]),
                              "url": link(preview_path(meta["campaign"], meta["name"], meta["version"]))}))
        else:
            if args.campaign is not None and not valid_slug(args.campaign):
                raise PreviewError(422, "Campaign names are lowercase words joined by hyphens.")
            root = get_default_hermes_root(home=get_hermes_home()) / "oma"
            print(json.dumps({"previews": list_previews(root, args.campaign)}))
    except PreviewError as error:
        print(f"OMA previews: {error}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
