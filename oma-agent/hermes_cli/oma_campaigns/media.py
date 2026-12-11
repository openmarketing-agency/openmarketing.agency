"""Media for social publications without a public host.

A media item may name a file in one of the campaign's published previews (``preview: {name, version, file}``) in
place of a public ``url``. Reviewers see the file in Approvals through the signed preview route; nothing is public
before approval. At delivery the publisher runs ``upload``, which prints per media item a public ``url`` the platform
fetches (Instagram ``image_url`` / ``video_url``, Facebook ``url``, Threads ``image_url`` / ``video_url``, Pinterest
image sources):

- When the Console has a public HTTPS address, the approved file is copied into the Console's public files
  (``hermes_cli.oma_workspace.public_files``) and ``url`` is its permanent ``/static/...`` link. Its ID is derived
  from the publication, revision and asset, so a retry reuses the same link.
- Otherwise, through the workspace's Composio router (any key type), the file is written into the Composio sandbox
  in base64 cells, checked against its MD5, and stored with the sandbox's ``upload_local_file``. The item then also
  has ``file`` (``{name, mimetype, s3key}``, for Instagram ``image_file`` / ``video_file`` and Facebook ``photo`` /
  ``video``), and ``url`` is a direct signed link valid for about an hour.
"""

import argparse
from base64 import b64encode
from hashlib import md5, sha256
import json
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit

from hermes_cli.oma_workspace import public_files
from hermes_cli.oma_workspace.previews import PreviewError, read_preview_file

from .publications import PublicationError, _agent_campaign, _campaign, _publisher, get_publication

_WORKBENCH = "COMPOSIO_REMOTE_WORKBENCH"
_KINDS = {"image": "image/", "video": "video/"}
_CHUNK = 384 * 1024  # Raw bytes per sandbox cell; about 512 KB once base64-encoded.
_MARK = "OMA_UPLOAD "
_SAFE_NAME = re.compile(r"[^A-Za-z0-9._-]+")


def preview_media(draft: dict) -> list[dict]:
    """The media items that point at a preview file instead of a public link."""
    media = (draft.get("content") or {}).get("media") or []
    return [item for item in media if isinstance(item, dict) and isinstance(item.get("preview"), dict)]


def _read(home: Path, campaign_id: str, item: dict) -> tuple[bytes, str]:
    ref = item["preview"]
    label = f"Media {item.get('asset_id')}: preview {ref.get('name')} v{ref.get('version')} {ref.get('file')}"
    try:
        content, media_type = read_preview_file(home / "oma", campaign_id, ref.get("name"), ref.get("version"),
                                                ref.get("file"))
    except PreviewError:
        raise PublicationError(422, f"{label} isn't published for this campaign.") from None
    media_type = media_type.split(";")[0]
    prefix = _KINDS.get(item.get("kind"))
    if prefix is None or not media_type.startswith(prefix):
        raise PublicationError(422, f"{label} is {media_type}, not {item.get('kind')}.")
    return content, media_type


def check_draft_media(home: Path, campaign_id: str, draft: dict, *, publication_id: str | None = None) -> None:
    """Refuse a draft whose preview media is missing or of the wrong kind, or whose image or video another post of
    the campaign already uses, before anyone reviews it."""
    files = {}
    for item in preview_media(draft):
        files[id(item)] = _read(home, campaign_id, item)[0]
    if draft.get("kind") in _OWN_MEDIA_KINDS:
        _check_media_is_new(home, campaign_id, draft, publication_id, files)


# Kinds whose media is a post's own picture or video; listings, launches and pull requests carry the brand's files.
_OWN_MEDIA_KINDS = ("post", "reply")
# A failed publication never went out and a deleted one is gone, so their media is free again.
_HOLDING_STATUSES = ("draft", "pending_approval", "approved", "publishing", "published")


def _media_key(item: dict, content: bytes | None) -> str | None:
    """The same bytes, or the same public link, are the same asset whatever the file is called."""
    if content is not None:
        return "sha256:" + sha256(content).hexdigest()
    url = item.get("url")
    return "url:" + url.strip() if isinstance(url, str) and url.strip() else None


def _check_media_is_new(home: Path, campaign_id: str, draft: dict, publication_id: str | None,
                        files: dict[int, bytes]) -> None:
    from .storage import connect_campaign_data

    media = [item for item in (draft.get("content") or {}).get("media") or [] if isinstance(item, dict)]
    mine: dict[str, str] = {}
    for item in media:
        key = _media_key(item, files.get(id(item)))
        if key is None:
            continue
        if key in mine:
            raise PublicationError(422, f"Media {item.get('asset_id')} is the same file as {mine[key]} in this post. "
                                        "Use each image or video once.")
        mine[key] = str(item.get("asset_id"))
    if not mine:
        return
    directory, _config = _campaign(home, campaign_id)
    slots = ",".join("?" for _ in _HOLDING_STATUSES)
    with connect_campaign_data(directory) as conn:
        rows = conn.execute(
            "SELECT p.id, p.status, r.draft FROM publications p JOIN publication_revisions r "
            f"ON r.publication_id = p.id AND r.revision = p.revision WHERE p.status IN ({slots}) AND p.id != ?",
            (*_HOLDING_STATUSES, publication_id or ""),
        ).fetchall() if conn else []
    read: dict[tuple, bytes | None] = {}
    for other_id, status, other_draft in rows:
        other = json.loads(other_draft)
        # The same post sent to another account is one post with several destinations, not media reused.
        if other.get("kind") not in _OWN_MEDIA_KINDS or other.get("content") == draft.get("content"):
            continue
        for item in (other.get("content") or {}).get("media") or []:
            if not isinstance(item, dict):
                continue
            ref = item.get("preview")
            content = None
            if isinstance(ref, dict):
                where = (ref.get("name"), ref.get("version"), ref.get("file"))
                if not (isinstance(where[0], str) and isinstance(where[1], int) and isinstance(where[2], str)):
                    continue
                if where not in read:
                    try:
                        read[where] = read_preview_file(home / "oma", campaign_id, where[0], where[1], where[2])[0]
                    except PreviewError:
                        read[where] = None  # The asset was deleted since: nothing left to compare.
                content = read[where]
                if content is None:
                    continue
            key = _media_key(item, content)
            if key in mine:
                raise PublicationError(422, (
                    f"Media {mine[key]} is already used by publication {other_id} ({other.get('platform')}, "
                    f"{status.replace('_', ' ')}). Every post needs its own image or video: make a new one or pick "
                    "another, even for the same idea on another platform."))


def _cells(path: str, content: bytes) -> list[str]:
    """Sandbox cells that rebuild the file at ``path``, check it, and store it with ``upload_local_file``."""
    cells = []
    for start in range(0, max(len(content), 1), _CHUNK):
        mode = "wb" if start == 0 else "ab"
        chunk = b64encode(content[start:start + _CHUNK]).decode("ascii")
        cells.append(f"import base64, os\nos.makedirs(os.path.dirname({path!r}), exist_ok=True)\n"
                     f"open({path!r}, {mode!r}).write(base64.b64decode({chunk!r}))\nprint('OMA_OK')")
    cells.append(
        "import hashlib, json\n"
        f"data = open({path!r}, 'rb').read()\n"
        f"if hashlib.md5(data).hexdigest() != {md5(content, usedforsecurity=False).hexdigest()!r}:\n"
        "    print('OMA_MISMATCH')\n"
        "else:\n"
        f"    result, error = upload_local_file({path!r})\n"
        f"    print({_MARK!r} + json.dumps({{'s3key': (result or {{}}).get('s3key'), "
        "'s3_url': (result or {}).get('s3_url'), 'error': error}))")
    return cells


def _run_cells(home: Path, cells: list[str]) -> list[str]:
    """Run sandbox cells in order through the workspace's Composio router and return each cell's stdout."""
    import anyio
    import httpx2
    from mcp import ClientSession
    from mcp.client.streamable_http import streamable_http_client

    from hermes_cli.oma_workspace.server import composio_credentials
    from tools.mcp_tool_errors import _make_mcp_body_cap_transport

    router, key = composio_credentials(home / "oma")
    if not isinstance(router, dict) or not router.get("url") or not key:
        raise PublicationError(409, "Composio isn't connected for this workspace, so preview media can't be uploaded. "
                                    "Give the media a public https url instead.")

    async def request():
        transport = _make_mcp_body_cap_transport(httpx2, httpx2.AsyncHTTPTransport(), 1024 * 1024)
        async with httpx2.AsyncClient(timeout=200, follow_redirects=False, trust_env=False, transport=transport,
                                      headers={router["header"]: key, "Accept-Encoding": "identity"}) as client:
            async with streamable_http_client(router["url"], http_client=client) as streams:
                async with ClientSession(*streams[:2]) as session:
                    await session.initialize()
                    outputs = []
                    for cell in cells:
                        result = await session.call_tool(_WORKBENCH, {
                            "code_to_execute": cell, "thought": "Upload approved campaign media for publishing",
                            "current_step": "UPLOADING_MEDIA"})
                        text = "".join(getattr(part, "text", "") for part in result.content)
                        try:
                            data = json.loads(text).get("data") or {}
                        except (ValueError, AttributeError):
                            data = {}
                        outputs.append(str(data.get("stdout") or ""))
                        if data.get("error") or data.get("stderr"):
                            break
                    return outputs

    try:
        return anyio.run(request)
    except PublicationError:
        raise
    except Exception:
        # Router errors can echo request details; keep the key and file bytes out of the message.
        raise PublicationError(502, "The Composio sandbox upload failed. Try again with `publications retry`.") from None


def _signed_url(short_url: object, *, transport=None) -> str | None:
    """Resolve Composio's redirecting file link to the direct signed link a platform can fetch."""
    import httpx2

    parts = urlsplit(short_url) if isinstance(short_url, str) else None
    if not isinstance(short_url, str) or not parts or parts.scheme != "https" \
            or not (parts.hostname or "").endswith("composio.dev"):
        return None
    try:
        with httpx2.Client(timeout=30, follow_redirects=False, trust_env=False, transport=transport) as client:
            response = client.head(short_url)
    except httpx2.HTTPError:
        return None
    target = response.headers.get("location") if response.status_code in (301, 302, 303, 307, 308) else None
    return target if isinstance(target, str) and urlsplit(target).scheme == "https" else None


def _public_url(publication_id: str, revision: int, asset_id: str, name: str, content: bytes) -> str | None:
    """The approved file's permanent public link on the Console, or None when the Console can't serve one."""
    base = public_files.public_base()
    if not base:
        return None
    file_id = sha256(f"{publication_id}:{revision}:{asset_id}".encode()).hexdigest()[:32]
    try:
        return base + public_files.publish_content(name, content, file_id)
    except public_files.PublicFileError:
        return None  # Not set up on this install; the Composio upload still works.


def upload(home: Path, campaign_id: str, agent_id: str, publication_id: str, revision: int, *,
           run_cells=None, transport=None) -> list[dict]:
    """Make the publication's approved preview media fetchable and return each item's link (and file reference)."""
    _directory, config = _campaign(home, campaign_id)
    publisher, _board = _publisher(home, config)
    if agent_id != publisher:
        raise PublicationError(403, "Only the campaign publisher uploads media at delivery.")
    record = get_publication(home, campaign_id, agent_id, publication_id)
    if record["revision"] != revision:
        raise PublicationError(409, "This revision is not the current one.")
    if record.get("status") in ("draft", "pending_approval"):
        raise PublicationError(409, "This publication isn't approved yet, so its media stays private.")
    run_cells = run_cells or _run_cells
    uploaded = []
    for item in preview_media(record):
        content, media_type = _read(home, campaign_id, item)
        name = _SAFE_NAME.sub("-", Path(item["preview"]["file"]).name).strip("-") or "media"
        if url := _public_url(publication_id, revision, item["asset_id"], name, content):
            uploaded.append({"asset_id": item["asset_id"], "kind": item["kind"], "url": url})
            continue
        path = f"/mnt/files/oma/{publication_id}-{revision}/{_SAFE_NAME.sub('-', item['asset_id'])}-{name}"
        outputs = run_cells(home, _cells(path, content))
        last = outputs[-1] if outputs else ""
        line = next((line for line in last.splitlines() if line.startswith(_MARK)), None)
        if "OMA_MISMATCH" in last:
            raise PublicationError(502, f"Media {item['asset_id']} arrived incomplete in the Composio sandbox. Retry.")
        result = json.loads(line[len(_MARK):]) if line else {}
        if not isinstance(result.get("s3key"), str) or not result["s3key"]:
            raise PublicationError(502, f"Composio didn't store media {item['asset_id']}"
                                        f"{': ' + str(result['error'])[:200] if result.get('error') else ''}. Retry.")
        uploaded.append({"asset_id": item["asset_id"], "kind": item["kind"],
                         "file": {"name": name, "mimetype": media_type, "s3key": result["s3key"]},
                         "url": _signed_url(result.get("s3_url"), transport=transport)})
    return uploaded


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    commands = parser.add_subparsers(dest="command", required=True)
    up = commands.add_parser("upload", help="Upload a publication's preview media at delivery (publisher only)")
    up.add_argument("publication_id")
    up.add_argument("revision", type=int)
    args = parser.parse_args(argv)
    try:
        home, campaign_id, agent_id = _agent_campaign()
        result = upload(home, campaign_id, agent_id, args.publication_id, args.revision)
    except PublicationError as exc:
        print(json.dumps({"error": str(exc)}), file=sys.stderr)
        return 1
    print(json.dumps({"media": result}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
