"""Expose the default profile's staged onboarding board to the OMA Console."""

from base64 import b64encode
import errno
from contextlib import ExitStack, contextmanager
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys

from agent.redact import redact_credential_shapes
from hermes_cli import kanban_db
from hermes_cli._startup_fast import project_root_str
from hermes_cli.kanban_db_connect import connect_closing
from hermes_yaml import YAMLError, safe_load
from pm.environments import project_python

from . import uploads
from .errors import WorkspaceError
from .paths import managed_path, open_directory, read_file
from .process import run_campaign_command


BOARD = "oma-onboarding"
KEY = re.compile(r"onboarding:([a-z0-9][a-z0-9-]{0,63})")
CAMPAIGN_ID = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
RESEARCH = ("brand-core", "market", "search-foundation", "creatives-own", "playbook")
REVISION = re.compile(r"plan-revision-[1-9][0-9]{0,2}")
REQUEST_LIMIT = 4000
DESCRIPTION_LIMIT = 2000  # board.py's limit on a description given instead of a link
MAX_FILES = 10  # board.py's limit on files given at onboarding


def revision_keys(cards: list[dict]) -> tuple[str, ...]:
    """Keys of the plan revision cards a user's change requests added before confirmation."""
    return tuple(card["key"] for card in cards if REVISION.fullmatch(card["key"]))


def _state(home: Path) -> dict:
    try:
        with open_directory(home) as profile, open_directory("oma", profile) as workspace, open_directory("brand", workspace) as brand:
            source, _ = read_file(brand, ".onboarding.yaml", max_size=16 * 1024)
        state = safe_load(source)
    except FileNotFoundError:
        return {}
    except (OSError, ValueError, YAMLError, RecursionError):
        raise WorkspaceError(503, "Could not read the saved onboarding plan.") from None
    if not isinstance(state, dict):
        raise WorkspaceError(502, "The saved onboarding plan is invalid.")
    return state


def _text(value: object, limit: int) -> str:
    return redact_credential_shapes(value, force=True, redact_url_credentials=True).strip()[:limit] if isinstance(value, str) else ""


def _block_reason(conn: sqlite3.Connection, task: kanban_db.Task) -> str:
    if task.status != "blocked":
        return ""
    for event in reversed(kanban_db.list_events(conn, task.id)):
        if event.kind == "blocked":
            return _text((event.payload or {}).get("reason"), 1000)
    return ""


def _cards() -> tuple[bool, list[dict]]:
    board = kanban_db.board_dir(BOARD)
    files = (board, board / "board.json", kanban_db.kanban_db_path(board=BOARD))
    if any(path.is_symlink() for path in files):
        raise WorkspaceError(503, "The onboarding board is unavailable.")
    try:
        if not kanban_db.board_exists(BOARD) or kanban_db.read_board_metadata(BOARD).get("archived"):
            return False, []
        with connect_closing(board=BOARD) as conn:
            cards = []
            for task in kanban_db.list_tasks(conn):
                key = KEY.fullmatch(task.idempotency_key or "")
                if task.created_by == BOARD and key:
                    cards.append({"key": key[1], "status": task.status, "startedAt": task.started_at,
                                  "completedAt": task.completed_at, "failure": _text(task.last_failure_error, 500),
                                  "blockReason": _block_reason(conn, task)})
            return True, cards
    except (OSError, sqlite3.Error):
        raise WorkspaceError(503, "Could not read the onboarding board.") from None


def onboarding_progress(home: Path) -> dict:
    exists, cards = _cards()
    state = _state(home) if exists else {}
    plan = state.get("campaigns")
    ids = [cid for cid in plan if isinstance(cid, str) and len(cid) <= 64 and CAMPAIGN_ID.fullmatch(cid)] if isinstance(plan, list) else []
    reported = state.get("provisioned")
    complete = isinstance(reported, dict) and bool(ids) and all(reported.get(cid) == "installed" for cid in ids)
    return {"state": "ready" if exists else "missing", "cards": cards, "campaignIds": ids,
            "confirmed": bool(state.get("provisioning_job")) or isinstance(reported, dict),
            "provisioningComplete": complete, "provisioningFailed": isinstance(reported, dict) and not complete}


def _run(home: Path, action: str, *args: str) -> dict:
    try:
        script = managed_path(home, "skills", "oma", BOARD, "scripts", "board.py")
        if not script.is_file():
            raise WorkspaceError(503, "The onboarding skill is unavailable in this agent installation.")
        # A native launcher may use the bare store Python. Skill subprocesses need the
        # dependency environment so their imports also work after the gateway strips PYTHONPATH.
        interpreter = project_python(Path(project_root_str()))
        python = str(interpreter) if interpreter.is_file() else sys.executable
        run_campaign_command(home / "oma", [python, str(script), action, str(home), *args],
                             {"HERMES_HOME": str(home)})
    except (OSError, ValueError, subprocess.SubprocessError):
        raise WorkspaceError(502, "oma-agent couldn’t update onboarding. Try again.") from None
    return onboarding_progress(home)


def _start_request(home: Path, request: object) -> tuple[str | None, str | None, list[str]]:
    """The link, or the description, and the uploaded files' paths that onboarding starts from."""
    from .server import http_url  # the server imports this module

    refused = WorkspaceError(422, "Enter a website or GitHub link, describe your business, or attach files to start onboarding.")
    if (not isinstance(request, dict) or not request or request.keys() - {"url", "description", "files"}
            or {"url", "description"} <= request.keys()):
        raise refused
    url = http_url(request["url"]) if "url" in request else None
    description = request.get("description")
    files = request.get("files", [])
    if ("url" in request and not url) or ("description" in request and not isinstance(description, str)):
        raise refused
    if not isinstance(files, list) or len(files) > MAX_FILES or len(set(map(str, files))) != len(files):
        raise WorkspaceError(422, f"Attach up to {MAX_FILES} different files.")
    if isinstance(description, str):
        description = description.strip()
        if not description or len(description) > DESCRIPTION_LIMIT:
            raise WorkspaceError(422, f"Describe your business in 1 to {DESCRIPTION_LIMIT:,} characters.")
    if not (url or description or files):
        raise refused
    return url, description, [str(uploads.onboarding_file(home, upload)) for upload in files]


def start_onboarding(home: Path, request: object) -> dict:
    """Start onboarding from the project link or the user's own description of the business, and any files they gave."""
    url, description, files = _start_request(home, request)
    state = _state(home)
    if ((state.get("url") or state.get("description") or state.get("files"))
            and (state.get("url"), state.get("description"), state.get("files") or []) != (url, description, files)):
        raise WorkspaceError(409, "Onboarding is already set up for another project link, description or files.")
    args = [arg for path in files for arg in ("--file", path)]
    if not description:
        return _run(home, "start", *(("--url", url) if url else ()), *args)
    path = managed_path(home, "oma", "brand", ".onboarding-description.txt")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(description, encoding="utf-8")
    try:
        return _run(home, "start", "--description-file", str(path), *args)
    finally:
        path.unlink(missing_ok=True)


def _plan_cards(home: Path) -> dict:
    progress = onboarding_progress(home)
    cards = {card["key"]: card["status"] for card in progress["cards"]}
    # A plan drafted before the search foundation card existed has no such card to wait for.
    legacy = "search-foundation" not in cards and cards.get("playbook") == "done"
    if any(cards.get(key) != "done" for key in RESEARCH if not (legacy and key == "search-foundation")):
        raise WorkspaceError(409, "The plan isn’t ready yet. Confirm once the research finishes.")
    if any(cards[key] != "done" for key in revision_keys(progress["cards"])):
        raise WorkspaceError(409, "The plan is being revised. Confirm once the revision finishes.")
    return progress


def request_plan_changes(home: Path, author: str, text: str) -> dict:
    """Save the user's requested changes and add a card that revises the plan before confirmation."""
    text = text.strip() if isinstance(text, str) else ""
    if not text:
        raise WorkspaceError(400, "Describe the changes you want to the plan.")
    if len(text) > REQUEST_LIMIT:
        raise WorkspaceError(400, f"Keep plan changes under {REQUEST_LIMIT} characters.")
    if _plan_cards(home)["confirmed"]:
        raise WorkspaceError(409, "The plan is already confirmed. Change the campaigns in OMA.")
    request = managed_path(home, "oma", "brand", ".onboarding-request.json")
    request.parent.mkdir(parents=True, exist_ok=True)
    request.write_text(json.dumps({"author": _text(author, 128) or "someone", "text": text}), encoding="utf-8")
    try:
        return _run(home, "revise", "--request-file", str(request))
    finally:
        request.unlink(missing_ok=True)


def steer_plan_revision(author: str, text: str) -> dict:
    """Add the user's guidance to the open plan revision card. Its running worker steers it in at the next
    tool boundary; a revision still waiting reads it with the card's other comments when it starts."""
    text = text.strip() if isinstance(text, str) else ""
    if not text:
        raise WorkspaceError(400, "Describe how the revision should change.")
    if len(text) > REQUEST_LIMIT:
        raise WorkspaceError(400, f"Keep plan changes under {REQUEST_LIMIT} characters.")
    exists, _ = _cards()
    idle = WorkspaceError(409, "No plan revision is running. Send it as a new change.")
    if not exists:
        raise idle
    try:
        with connect_closing(board=BOARD) as conn:
            open_revisions = [
                (int(key[1].rsplit("-", 1)[1]), task.id) for task in kanban_db.list_tasks(conn)
                if task.created_by == BOARD and task.status not in ("done", "archived")
                and (key := KEY.fullmatch(task.idempotency_key or "")) and REVISION.fullmatch(key[1])]
            if not open_revisions:
                raise idle
            kanban_db.add_comment(conn, max(open_revisions)[1], _text(author, 128) or "someone", text,
                                  user_summary="Guidance for the plan revision")
    except (OSError, sqlite3.Error):
        raise WorkspaceError(503, "Could not update the onboarding board.") from None
    return {"steered": True}


def confirm_onboarding(home: Path) -> dict:
    _plan_cards(home)
    # An older copy of board.py must not interpret confirmation as permission to start.
    return {**_run(home, "confirm", "--keep-paused"), "startCampaigns": False}


# Live activity: what the research workers are doing, as short public lines.

ACTIVITY_ITEMS = 40
ACTIVITY_ROWS = 600
URL = re.compile(r"https?://[^\s'\"\\<>()`|;]+")
PRIVATE_HOST = re.compile(
    r"^(localhost|.*\.local|.*\.internal|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+"
    r"|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|\[?[0-9a-f:]+\]?|0\.0\.0\.0)$", re.IGNORECASE)
SAVED_FILE = re.compile(r"[\w.-]{1,80}\.md")
# Machine endpoints read the same data as a page, but don't read as one.
API_URL = re.compile(r"(^|\.)api\.|/(xrpc|api|graphql|wp-json)(/|$)|\.(json|xml|js|css|png|jpe?g|webp|gif|svg|ico)$", re.IGNORECASE)
SEARCH_OPERATOR = re.compile(r"\b(site|inurl|intitle|filetype):\S+|\s(OR|AND)\s|[\"“”]", re.IGNORECASE)
TOTAL_KINDS = {"page": "pages", "search": "searches", "file": "files", "image": "images"}


def _short_url(value: object) -> str:
    """`https://www.example.com/a/b?x=1` → `example.com/a/b`, or "" for anything that isn't a public web page."""
    if not isinstance(value, str):
        return ""
    match = URL.match(value.strip())
    if not match:
        return ""
    from urllib.parse import urlsplit
    try:
        parts = urlsplit(match[0])
        host = (parts.hostname or "").removeprefix("www.")
    except ValueError:
        return ""
    if not host or "." not in host or PRIVATE_HOST.match(host):
        return ""
    path = parts.path.rstrip("/")
    if API_URL.search(host + path):
        return ""
    text = host + path
    return text if len(text) <= 56 else text[:55] + "…"


def _quoted(value: object, limit: int = 60) -> str:
    text = " ".join(value.split()) if isinstance(value, str) else ""
    return text if len(text) <= limit else text[:limit - 1] + "…"


def _calls(raw: object):
    """Each (name, arguments) in an assistant message's tool calls, with batched calls unpacked."""
    try:
        calls = json.loads(raw) if isinstance(raw, str) else []
    except ValueError:
        return
    for call in calls if isinstance(calls, list) else []:
        function = call.get("function") if isinstance(call, dict) else None
        if not isinstance(function, dict):
            continue
        name, arguments = function.get("name"), function.get("arguments")
        try:
            arguments = json.loads(arguments) if isinstance(arguments, str) else arguments
        except ValueError:
            arguments = {}
        arguments = arguments if isinstance(arguments, dict) else {}
        if name == "tool_call" and isinstance(arguments.get("calls"), list):
            for inner in arguments["calls"]:
                if isinstance(inner, dict) and isinstance(inner.get("name"), str):
                    yield inner["name"], inner.get("arguments") if isinstance(inner.get("arguments"), dict) else {}
        elif isinstance(name, str):
            yield name, arguments


def _describe(name: str, arguments: dict) -> list[tuple[str, str]]:
    """Public one-liners for one tool call. Only page addresses, search terms, and saved file names leave this function."""
    if name in ("browser_navigate", "web_fetch", "fetch_url"):
        url = _short_url(arguments.get("url"))
        return [("page", f"Opened {url}")] if url else []
    if name == "web_extract":
        urls = arguments.get("urls") if isinstance(arguments.get("urls"), list) else [arguments.get("url")]
        return [("page", f"Read {url}") for url in map(_short_url, urls[:3]) if url]
    if name == "web_search":
        query = _quoted(SEARCH_OPERATOR.sub(" ", arguments.get("query")) if isinstance(arguments.get("query"), str) else "")
        return [("search", f"Searched for “{query}”")] if query else []
    if name in ("write_file", "patch"):
        path = arguments.get("path") or arguments.get("file_path")
        base = os.path.basename(path) if isinstance(path, str) else ""
        if base == "config.yaml":
            return [("file", "Updating your brand profile")]
        return [("file", f"Writing {base}")] if SAVED_FILE.fullmatch(base) else []
    if name == "vision_analyze":
        return [("image", "Looking at an image")]
    if name == "terminal":
        command = arguments.get("command") if isinstance(arguments.get("command"), str) else ""
        if " collect organic " in f" {command} ":
            return [("step", "Collecting your recent posts")]
        if " labels apply " in f" {command} ":
            return [("step", "Saving labels for your posts")]
        seen = []
        for url in map(_short_url, URL.findall(command)):
            if url and url not in seen:
                seen.append(url)
        return [("page", f"Checked {url}") for url in seen[:3]]
    return []


def onboarding_activity(home: Path) -> dict:
    """The research workers' recent actions, newest last, and running totals per kind."""
    from .campaign_activity import columns, database, directory, redactor

    empty = {"items": [], "totals": {total: 0 for total in TOTAL_KINDS.values()}}
    try:
        if not kanban_db.board_exists(BOARD):
            return empty
        with connect_closing(board=BOARD) as conn:
            tasks = {}
            for task in kanban_db.list_tasks(conn):
                key = KEY.fullmatch(task.idempotency_key or "")
                if task.created_by == BOARD and key and key[1] in RESEARCH and task.workspace_path:
                    tasks[str(task.workspace_path)] = key[1]
    except (OSError, sqlite3.Error):
        raise WorkspaceError(503, "Could not read the onboarding board.") from None
    if not tasks:
        return empty
    try:
        with directory(str(home)) as folder, database(folder) as db:
            if "cwd" not in columns(db, "sessions") or "tool_calls" not in columns(db, "messages"):
                return empty
            marks = ",".join("?" * len(tasks))
            sessions = {row["id"]: tasks[row["cwd"]] for row in db.execute(
                f"SELECT id, cwd FROM sessions WHERE source = 'kanban' AND cwd IN ({marks})", list(tasks))}
            if not sessions:
                return empty
            marks = ",".join("?" * len(sessions))
            rows = db.execute(
                f"SELECT id, session_id, timestamp, tool_calls FROM messages WHERE session_id IN ({marks})"
                " AND role = 'assistant' AND tool_calls IS NOT NULL AND tool_calls != ''"
                f" ORDER BY id DESC LIMIT {ACTIVITY_ROWS}", list(sessions)).fetchall()
            clean = redactor(folder)
    except FileNotFoundError:
        return empty
    except (OSError, sqlite3.Error):
        raise WorkspaceError(503, "Could not read onboarding activity.") from None

    items, totals = [], dict(empty["totals"])
    for row in reversed(rows):
        at = row["timestamp"] if isinstance(row["timestamp"], (int, float)) else None
        for index, (kind, text) in enumerate(line for name, arguments in _calls(row["tool_calls"])
                                             for line in _describe(name, arguments)):
            if kind in TOTAL_KINDS:
                totals[TOTAL_KINDS[kind]] += 1
            text = clean(text)
            if at is None or (items and items[-1]["text"] == text):
                continue
            items.append({"id": f"{row['id']}:{index}", "at": at, "card": sessions[row["session_id"]], "kind": kind, "text": text})
    return {"items": items[-ACTIVITY_ITEMS:], "totals": totals}


# The brand's own collected posts, for the progress screen's preview.

POST_PLATFORM = re.compile(r"[a-z]{1,20}")
POST_ID = re.compile(r"[A-Za-z0-9_-]{1,64}")
POST_MEDIA = re.compile(r"media-\d{1,2}\.(?:jpe?g|png|webp)")
MAX_POST_INDEX = 1024 * 1024
MAX_POST_MEDIA = 6 * 1024 * 1024
MAX_POSTS = 12
IMAGE_TYPES = {
    "image/jpeg": lambda data: data.startswith(b"\xff\xd8\xff"),
    "image/png": lambda data: data.startswith(b"\x89PNG\r\n\x1a\n"),
    "image/webp": lambda data: data.startswith(b"RIFF") and data[8:12] == b"WEBP",
}


@contextmanager
def _socials(home: Path):
    """Opens `oma/brand/research/own/socials` without following links, or yields None when it doesn't exist."""
    with ExitStack() as stack:
        try:
            folder = stack.enter_context(open_directory(home))
            for name in ("oma", "brand", "research", "own", "socials"):
                folder = stack.enter_context(open_directory(name, folder))
        except (FileNotFoundError, NotADirectoryError):
            yield None
            return
        yield folder


def _count(value: object) -> int | None:
    return value if type(value) is int and value >= 0 else None


def onboarding_posts(home: Path) -> dict:
    """The collected posts with their engagement, top performers first, and the first image of each."""
    posts = []
    with _socials(home) as socials:
        if socials is None:
            return {"posts": []}
        for platform in sorted(os.listdir(socials)):
            if not POST_PLATFORM.fullmatch(platform):
                continue
            try:
                with open_directory(platform, socials) as folder:
                    source, _ = read_file(folder, "index.yaml", max_size=MAX_POST_INDEX)
                    index = safe_load(source)
                    for post in (index.get("posts") or []) if isinstance(index, dict) else []:
                        if not isinstance(post, dict) or not POST_ID.fullmatch(str(post.get("id") or "")):
                            continue
                        media = next((os.path.basename(item) for item in post.get("media") or []
                                      if isinstance(item, str) and POST_MEDIA.fullmatch(os.path.basename(item))), None)
                        metrics = post.get("metrics") if isinstance(post.get("metrics"), dict) else {}
                        caption = _text(post.get("caption"), 2000).replace("%23", "#")
                        url = post.get("url") if isinstance(post.get("url"), str) and post["url"].startswith("https://") else ""
                        posts.append({
                            "platform": platform, "id": post["id"], "url": _text(url, 500),
                            "title": _quoted(caption.split("\n", 1)[0], 120),
                            "likes": _count(metrics.get("likes")), "comments": _count(metrics.get("comments")),
                            "views": _count(metrics.get("views")),
                            "engagement": _count(post.get("engagement")) or 0,
                            "winner": post.get("winner") is True,
                            "format": _text(post.get("format"), 40), "media": media,
                        })
            except (OSError, WorkspaceError, ValueError, YAMLError, RecursionError):
                # One unreadable platform leaves the others in the preview.
                continue
    posts.sort(key=lambda post: (not post["winner"], -post["engagement"]))
    return {"posts": posts[:MAX_POSTS]}


def onboarding_post_media(home: Path, platform: str, post: str, name: str) -> dict:
    """One collected post image, checked against its file signature."""
    missing = WorkspaceError(404, "This post image is not available.")
    if not (POST_PLATFORM.fullmatch(platform) and POST_ID.fullmatch(post) and POST_MEDIA.fullmatch(name)):
        raise missing
    try:
        with _socials(home) as socials:
            if socials is None:
                raise missing
            with open_directory(platform, socials) as folder, open_directory(post, folder) as media:
                content, _ = read_file(media, name, max_size=MAX_POST_MEDIA)
    except (FileNotFoundError, NotADirectoryError, WorkspaceError):
        raise missing from None
    except OSError as error:
        # O_NOFOLLOW refuses a linked file or folder with ELOOP.
        if error.errno != errno.ELOOP:
            raise
        raise missing from None
    media_type = next((kind for kind, matches in IMAGE_TYPES.items() if matches(content)), None)
    if media_type is None:
        raise missing
    return {"mediaType": media_type, "content": b64encode(content).decode("ascii")}


# The search foundation's structured record, for the progress screen's preview.

MAX_SEARCH_RECORD = 256 * 1024
SEARCH_MATURITY = {"new", "growing", "established"}
SEARCH_COVERAGE = {"verified", "not_covered", "not_connected", "unknown"}
SEARCH_INTENTS = {"informational", "commercial", "comparison", "transactional", "navigational", "local"}
SEARCH_KEYWORD_SOURCES = {"search_console", "bing", "paid_provider", "public_serp"}
SEARCH_PAGE_TYPES = {"home", "category", "product", "pricing", "feature", "landing", "comparison", "blog", "docs", "help",
                     "location", "other"}


def _entries(value: object, limit: int) -> list[dict]:
    return [item for item in value if isinstance(item, dict)][:limit] if isinstance(value, list) else []


def _mapping(value: object) -> dict:
    return value if isinstance(value, dict) else {}


def _one_of(value: object, allowed: set[str]) -> str:
    return value if isinstance(value, str) and value in allowed else ""


def onboarding_search(home: Path) -> dict:
    """What the search foundation recorded: hosts and their coverage, pages by type, demand, who ranks, and the gaps.

    `foundation` is null until `research/search/foundation.yaml` exists and reads as a mapping.
    """
    try:
        with ExitStack() as stack:
            folder = stack.enter_context(open_directory(home))
            for name in ("oma", "brand", "research", "search"):
                folder = stack.enter_context(open_directory(name, folder))
            source, _ = read_file(folder, "foundation.yaml", max_size=MAX_SEARCH_RECORD)
        data = safe_load(source)
    except (FileNotFoundError, NotADirectoryError, WorkspaceError, ValueError, YAMLError, RecursionError):
        return {"foundation": None}
    except OSError as error:
        if error.errno != errno.ELOOP:
            raise
        return {"foundation": None}
    if not isinstance(data, dict):
        return {"foundation": None}

    pages = _mapping(data.get("pages"))
    keywords = _mapping(data.get("keywords"))
    gaps = data.get("gaps")
    # Domains that rank for the most keyword groups first.
    competitors = sorted(_entries(data.get("search_competitors"), 100),
                         key=lambda entry: -len(entry["groups"]) if isinstance(entry.get("groups"), list) else 0)
    return {"foundation": {
        "asOf": _text(str(data.get("as_of") or ""), 20),
        "maturity": _one_of(data.get("maturity"), SEARCH_MATURITY),
        "hosts": [{"host": _text(prop.get("host"), 253), "searchConsole": _one_of(prop.get("search_console"), SEARCH_COVERAGE)}
                  for prop in _entries(data.get("properties"), 12) if _text(prop.get("host"), 253)],
        "pages": [{"type": _one_of(group.get("type"), SEARCH_PAGE_TYPES) or "other", "count": _count(group.get("count"))}
                  for group in _entries(pages.get("groups"), 24)],
        "keywordSource": _one_of(keywords.get("source"), SEARCH_KEYWORD_SOURCES),
        "keywords": [{"name": _text(group.get("name"), 160), "intent": _one_of(group.get("intent"), SEARCH_INTENTS),
                      "seeds": [_quoted(seed, 80) for seed in group.get("seeds") or [] if isinstance(seed, str)][:3]
                      if isinstance(group.get("seeds"), list) else []}
                     for group in _entries(keywords.get("groups"), 12) if _text(group.get("name"), 160)],
        "competitors": [domain for entry in competitors if (domain := _text(entry.get("domain"), 253))][:12],
        "gaps": [_text(gap, 300) for gap in gaps if _text(gap, 300)][:6] if isinstance(gaps, list) else [],
    }}
