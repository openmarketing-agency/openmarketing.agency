"""Campaign publication records and the publisher's Kanban handoff (no provider calls)."""

import argparse
from contextlib import ExitStack, closing
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from hmac import compare_digest
import json
import logging
import os
from pathlib import Path
import re
import sqlite3
import sys
import time
from urllib.parse import urlsplit
from uuid import uuid4

from agent.runtime_scope import bind_profile_scope
from hermes_constants import get_hermes_home
from hermes_cli import kanban_db
from hermes_cli.kanban_db_connect import connect_closing, write_txn
from hermes_cli.oma_campaigns import account_choice, directory_ledger, platform_rules, reply_targets
from hermes_cli.oma_campaigns.directory_catalog import get_directory, has_captcha
from hermes_cli.oma_campaigns.directory_routes import DIRECTORY_ROUTES
from hermes_cli.oma_campaigns.launch_catalog import LAUNCH_KIND, SUBMISSION_KINDS, browser_launch, get_launch
from hermes_cli.oma_campaigns.install import _campaign_config_path, _campaigns_dir, _status
from hermes_cli.oma_campaigns.schema import validate_record
from hermes_cli.oma_campaigns.source import (
    DEFAULT_CAMPAIGN_MODE, PUBLICATION_APPROVAL_GUIDANCE, PUBLICATION_DELIVERY_GUIDANCE, campaign_role_id, read_mapping,
)
from hermes_cli.oma_campaigns.storage import campaign_data_exists, connect_campaign_data
from hermes_cli.sqlite_safe_read import connect_tracked

_ID = re.compile(r"[a-f0-9]{32}")
_OFFSET_TIMESTAMP = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2}(?:\.[0-9]{1,6})?)?(?:Z|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9])")
_MAX_DRAFT_BYTES = 96 * 1024
# A repository change: it goes through approval like any publication, then the publisher opens the pull request.
PULL_REQUEST_KIND = "pull-request"
# Once a pull request is open, this card asks the person to merge it or to let OMA merge it.
MERGE_AUTHOR = "oma-pull-requests"
MAX_DELIVERY_WAITS = 3
_MAX_WAIT = timedelta(days=7)
_SCHEDULE_GRACE = timedelta(minutes=15)
NEXT_STEPS = ("manual", "wait_for_message", "revise", "reconnect", "already_listed", "needs_input", "account_password",
              "paid_only", "sign_in_only", "site_broken", "captcha_only")
# Directories OMA does not list on: recorded so they are never drafted again, and paid ones asked about at the end.
SKIP_STEPS = {"paid_only": "paid", "sign_in_only": "sign_in", "site_broken": "broken", "captcha_only": "captcha"}
# A CAPTCHA the publisher can't clear itself opens its live tab in Approvals for a person (ask, the default), or the
# listing waits until every other one is done and OMA asks about all of them once (skip).
CAPTCHA_DIRECTORIES = ("ask", "skip")
REPLY_APPROVAL = ("approve", "auto")
# Brand facts a person supplied for listing forms, shared by every directory in the campaign.
LISTING_FACTS = "listing-facts.json"
_MAX_QUESTIONS = 8
_MAX_ANSWER = 1000
# The publication schema's own limits, checked first so a reviewer reads what to change.
_MAX_EDIT_TEXT = 16000
_MAX_EDIT_TITLE = 256
# One wait for a person's step, inside the terminal tool's default 180-second limit; the publisher repeats it.
PERSON_WAIT_SECONDS = 150
_SELECT = """SELECT p.*, r.draft FROM publications p JOIN publication_revisions r
    ON r.publication_id = p.id AND r.revision = p.revision"""
_LOG = logging.getLogger(__name__)


class PublicationError(ValueError):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


def _now() -> str:
    return datetime.now(UTC).isoformat()


def _canonical_schedule(value: object) -> str:
    if isinstance(value, str) and _OFFSET_TIMESTAMP.fullmatch(value):
        try:
            return datetime.fromisoformat(value).astimezone(UTC).isoformat()
        except (ValueError, OverflowError):
            pass
    raise PublicationError(422, "scheduled_at must be an ISO-8601 date and time with an explicit UTC offset.")


def _schedule(row: sqlite3.Row) -> str | None:
    return row["scheduled_at"] if "scheduled_at" in row.keys() else None


def _release_time(draft: dict) -> str:
    """Every saved publication says exactly when it goes live. A time just past means as soon as it is approved."""
    if "scheduled_at" not in draft:
        raise PublicationError(422, "Add scheduled_at: the exact time this should go live, as an ISO-8601 timestamp with "
                                    "a UTC offset (for example 2035-01-01T09:30:00+05:45). Use the time the task gives; "
                                    "for a reply or anything urgent, use the current time.")
    scheduled_at = _canonical_schedule(draft["scheduled_at"])
    if datetime.fromisoformat(scheduled_at) < datetime.fromisoformat(_now()) - _SCHEDULE_GRACE:
        raise PublicationError(422, "scheduled_at is in the past. Choose when this should go live: a future time, or "
                                    "the current time for a reply or anything urgent.")
    return scheduled_at


def _waiting(scheduled_at: str | None) -> bool:
    return scheduled_at is not None and datetime.fromisoformat(scheduled_at) > datetime.fromisoformat(_now())


def _schedule_version(row: sqlite3.Row) -> int:
    return row["schedule_version"] if "schedule_version" in row.keys() else 0


def _check_schedule_version(row: sqlite3.Row, expected: object, *, allow_legacy: bool = False) -> None:
    current = _schedule_version(row)
    if allow_legacy and expected is None and current == 0:
        return
    if type(expected) is not int or expected != current:
        raise PublicationError(409, "The publication release time changed. Refresh and try again.")


def _campaign(home: Path, campaign_id: str) -> tuple[Path, dict]:
    try:
        path = _campaign_config_path(_campaigns_dir(home), campaign_id)
        config = read_mapping(path)
    except FileNotFoundError:
        raise PublicationError(404, "Campaign not found.") from None
    validate_record("campaign", config, path)
    if config["id"] != campaign_id:
        raise PublicationError(404, "Campaign not found.")
    return path.parent, config


def _publisher(home: Path, config: dict) -> tuple[str, str]:
    with bind_profile_scope(home, hydrate_secrets=False):
        campaign = _status(home, config["id"], config)
    publisher = campaign_role_id(config["id"], "publisher")
    if campaign["state"] != "installed" or publisher not in campaign["present_profiles"]:
        raise PublicationError(409, "Install the campaign's publisher agent before queuing a publication.")
    return publisher, campaign["kanban_board"]


def _row(conn: sqlite3.Connection | None, publication_id: str) -> sqlite3.Row:
    if not isinstance(publication_id, str) or not _ID.fullmatch(publication_id):
        raise PublicationError(404, "Publication not found.")
    row = conn.execute(_SELECT + " WHERE p.id = ?", (publication_id,)).fetchone() if conn else None
    if row is None:
        raise PublicationError(404, "Publication not found.")
    return row


def _check_revision(row: sqlite3.Row, revision: object) -> None:
    if type(revision) is not int or revision < 1:
        raise PublicationError(422, "A positive publication revision is required.")
    if row["revision"] != revision:
        raise PublicationError(409, "This publication changed. Review the new revision before continuing.")


def _column(row: sqlite3.Row, name: str, default=None):
    return row[name] if name in row.keys() else default


def _chosen(row: sqlite3.Row, draft: dict) -> dict:
    """The draft as it will be delivered: a reviewer's account choice replaces the options."""
    chosen = _column(row, "chosen_account")
    if not chosen or draft.get("account_choice") != "choose":
        return draft
    rest = {key: value for key, value in draft.items() if key not in ("account_options", "account_choice")}
    return {**rest, "account": json.loads(chosen), "account_choice": "chosen"}


def _view(row: sqlite3.Row) -> dict:
    approval = {"revision": row["revision"], "by": row["approved_by"], "at": row["approved_at"],
                "source": "human" if row["approved_by"] else "automatic"}
    draft = _chosen(row, json.loads(row["draft"]))
    result = json.loads(row["result"]) if row["result"] else None
    waits = _column(row, "delivery_attempts", 0)
    return {
        **draft,
        **({"delivery_waits": waits, "wait_reason": _column(row, "retry_reason")} if waits else {}),
        **{k: row[k] for k in ("id", "revision", "status", "task_id", "created_at", "updated_at")},
        "scheduled_at": _schedule(row),
        "schedule_version": _schedule_version(row),
        "approval": approval if row["approved_at"] else None,
        "result": result,
        **({"directory_terms_url": _directory_terms(draft)} if _directory_terms(draft) else {}),
        **({"directory_captcha": captcha} if (captcha := _directory_captcha(draft)) else {}),
        **({"person_step": step} if (step := _person_step(row)) else {}),
        # What a reply answers (a post, a comment, a message or a review), whenever OMA can tell. The saved target
        # itself stays exactly as approved.
        **({"target_type": answers} if (answers := reply_targets.target_type(draft)) else {}),
        # The campaign agent that wrote this revision; a reviewer's own edit keeps it.
        **({"author": author} if (author := _column(row, "author")) else {}),
        **({"schedule_editable": True} if row["status"] in ("draft", "pending_approval") else {}),
    }


def _directory_captcha(draft: dict) -> str:
    """The bot check the research saw on a browser-delivered directory, so a reviewer knows a step may need them."""
    if draft.get("kind") not in SUBMISSION_KINDS or draft.get("platform") in DIRECTORY_ROUTES:
        return ""
    platform = str(draft.get("platform", ""))
    entry = browser_launch(platform) if draft.get("kind") == LAUNCH_KIND else get_directory(platform)
    return str(entry["captcha"]) if entry and has_captcha(entry) else ""


def _person_step(row: sqlite3.Row) -> dict | None:
    raw = _column(row, "person_step")
    return json.loads(raw) if raw else None


def _directory_terms(draft: dict) -> str:
    route = DIRECTORY_ROUTES.get(draft.get("platform")) if draft.get("kind") in SUBMISSION_KINDS else None
    return route.review_terms_url if route else ""


def _needs_person(draft: dict) -> bool:
    """A person approves this draft in every campaign mode: directory terms to accept, or a product launch."""
    return bool(_directory_terms(draft)) or draft.get("kind") == LAUNCH_KIND


def automatic_approval(config: dict, draft: dict) -> bool:
    """Whether OMA approves this draft itself: anything in yolo mode, and replies in approve mode when the campaign
    lets replies go out automatically (``replies: auto``). Never what a person must approve, never in control mode."""
    if _needs_person(draft):
        return False
    mode = config.get("mode", DEFAULT_CAMPAIGN_MODE)
    return mode == "yolo" or (mode == "approve" and draft.get("kind") == "reply" and config.get("replies") == "auto")


def list_publications(home: Path, campaign_id: str, *, before: int | None = None, limit: int = 30,
                      id: str | None = None) -> dict:
    """One page of reviewable publications, newest first; with ``id``, only that one (for its own link)."""
    if type(limit) is not int or not 1 <= limit <= 50 or (
        before is not None and (type(before) is not int or not 0 < before < 2**53)
    ) or (id is not None and (not isinstance(id, str) or not _ID.fullmatch(id) or before is not None)):
        raise PublicationError(422, "Invalid publications page.")
    directory, config = _campaign(home, campaign_id)
    with connect_campaign_data(directory) as conn:
        rows = conn.execute(
            _SELECT + " WHERE p.status != 'draft' AND (? IS NULL OR p.seq < ?) AND (? IS NULL OR p.id = ?)"
            " ORDER BY p.seq DESC LIMIT ?",
            (before, before, id, id, limit + 1),
        ).fetchall() if conn else []
    publications = [_view(row) for row in rows[:limit]]
    mode = config.get("mode", DEFAULT_CAMPAIGN_MODE)
    relevant = [item["task_id"] for item in publications if item["task_id"] and (
        item["status"] == "publishing" or (item["status"] == "approved" and item["scheduled_at"]))]
    board = config.get("kanban_board")
    states = _publication_task_states(home, board, relevant) if relevant and board else None
    for item in publications:
        if item["kind"] in SUBMISSION_KINDS:
            attempt = directory_ledger.get(home, item["id"], campaign_id=campaign_id)
            if attempt:
                item["directory_state"] = attempt["state"]
                if attempt.get("detail"):
                    item["directory_detail"] = attempt["detail"]
                if item["kind"] == LAUNCH_KIND:
                    # The launch page and day, known once the board scheduled the launch.
                    for key in ("listing_url", "launch_date"):
                        if attempt.get(key):
                            item["launch_url" if key == "listing_url" else key] = attempt[key]
                # When OMA sent the listing and when it looks again, so Approvals can say who the wait is on.
                for key, column in (("directory_sent_at", "submission_started_at"), ("directory_next_check_at", "next_check_at")):
                    if attempt.get(column):
                        item[key] = datetime.fromtimestamp(attempt[column], UTC).isoformat()
        state, hold = (states or {}).get(item["task_id"], (None, False))
        held = item["status"] == "approved" and bool(item["scheduled_at"] and hold and state == "scheduled")
        future_hold = held and _waiting(item["scheduled_at"])
        if held:
            item["schedule_editable"] = True
        if future_hold:
            item["scheduled_hold"] = True
        if future_hold and (automatic_approval(config, item) or item["approval"]["source"] == "human"):
            item["can_post_now"] = True
        if item["status"] == "publishing" and item["task_id"] and states is not None and state != "running":
            item["needs_verification"] = True
    return {"campaign_id": campaign_id, "mode": mode,
            "publications": publications,
            "next_cursor": rows[limit - 1]["seq"] if len(rows) > limit else None}


def _publication_task_states(home: Path, board: str, task_ids: list[str]) -> dict | None:
    # Keep the publication listing read-only and bounded even if Kanban is busy.
    slots = ",".join("?" for _ in task_ids)
    try:
        with bind_profile_scope(home, hydrate_secrets=False):
            path = kanban_db.kanban_db_path(board=board).resolve()
        with closing(connect_tracked(path.as_uri() + "?mode=ro", uri=True, timeout=0.25, tracking_path=path)) as conn:
            columns = {row[1] for row in conn.execute("PRAGMA table_info(tasks)")}
            hold = "publication_hold" if "publication_hold" in columns else "0"
            return {row[0]: (row[1], row[2]) for row in conn.execute(
                f"SELECT id, status, {hold} FROM tasks WHERE id IN ({slots})", task_ids,
            )}
    except (OSError, sqlite3.Error):
        # An unavailable board does not tell us whether the current worker stopped.
        return None


_CALENDAR_SPAN = timedelta(days=62)
_CALENDAR_LIMIT = 500
# Only these go out without a release time (once approved), so the calendar lists them as unscheduled.
_OPEN_STATUSES = ("draft", "pending_approval", "approved", "publishing")


def _calendar_rows(conn: sqlite3.Connection, start: str, end: str) -> list[sqlite3.Row]:
    # Timestamps are stored as canonical UTC ISO strings, so they compare in time order as text.
    columns = {entry[1] for entry in conn.execute("PRAGMA table_info(publications)")}
    scheduled = "p.scheduled_at" if "scheduled_at" in columns else "NULL"
    published = "COALESCE(json_extract(p.result, '$.published_at'), p.updated_at)"
    open_slots = ",".join("?" for _ in _OPEN_STATUSES)
    return conn.execute(
        _SELECT + f" WHERE (p.status = 'published' AND {published} >= ? AND {published} < ?)"
        f" OR (p.status != 'published' AND {scheduled} >= ? AND {scheduled} < ?)"
        f" OR (p.status IN ({open_slots}) AND {scheduled} IS NULL) ORDER BY p.seq DESC LIMIT ?",
        (start, end, start, end, *_OPEN_STATUSES, _CALENDAR_LIMIT + 1),
    ).fetchall()


def _calendar_item(campaign_id: str, config: dict, view: dict) -> dict:
    content, account, result = view.get("content") or {}, view.get("account") or {}, view.get("result") or {}
    published = view["status"] == "published"
    at = (result.get("published_at") or view["updated_at"]) if published else view["scheduled_at"]
    return {
        "campaign_id": campaign_id, "campaign_name": config.get("name", campaign_id),
        **{key: view[key] for key in ("id", "revision", "status", "kind", "task_id", "scheduled_at",
                                      "schedule_version", "created_at", "updated_at")},
        "platform": view.get("platform"),
        "account": {key: account[key] for key in ("id", "name", "handle") if key in account} or None,
        "title": content.get("title"), "excerpt": content.get("text", "")[:280],
        "media_count": len(content.get("media") or []),
        "approval_source": (view.get("approval") or {}).get("source"),
        "url": result.get("url"), "error": result.get("error"),
        "schedule_editable": bool(view.get("schedule_editable")),
        "calendar_at": at, "calendar_basis": "published" if published else "scheduled" if at else "unscheduled",
    }


def _calendar_campaign(home: Path, campaign_id: str, start: str, end: str) -> tuple[list[dict], bool]:
    directory, config = _campaign(home, campaign_id)
    with connect_campaign_data(directory) as conn:
        rows = _calendar_rows(conn, start, end) if conn else []
    items = [_calendar_item(campaign_id, config, _view(row)) for row in rows[:_CALENDAR_LIMIT]]
    held = [item["task_id"] for item in items if item["status"] == "approved" and item["scheduled_at"] and item["task_id"]]
    board = config.get("kanban_board")
    states = _publication_task_states(home, board, held) if held and board else None
    for item in items:
        state, hold = (states or {}).get(item["task_id"], (None, False))
        if item["status"] == "approved" and item["scheduled_at"] and hold and state == "scheduled":
            # Only a release hold that has not started can move; the same rule as the Approvals queue.
            item["schedule_editable"] = True
    return items, len(rows) > _CALENDAR_LIMIT


def calendar_publications(home: Path, start: str, end: str, *, campaign_id: str | None = None) -> dict:
    """Saved publications on the calendar: when each goes live (its release time) or went live (published), between
    ``start`` and ``end``, plus open ones with no release time yet, which go out as soon as they are approved."""
    start, end = _canonical_schedule(start), _canonical_schedule(end)
    if not datetime.fromisoformat(start) < datetime.fromisoformat(end) <= datetime.fromisoformat(start) + _CALENDAR_SPAN:
        raise PublicationError(422, "Choose a calendar range that ends after it starts, at most 62 days long.")
    campaigns = _campaigns_dir(home)
    ids = [campaign_id] if campaign_id is not None else sorted(
        entry.name for entry in campaigns.iterdir() if entry.is_dir() and not entry.name.startswith(".")
    ) if campaigns.is_dir() else []
    items, unavailable, truncated = [], [], False
    for current in ids:
        try:
            found, more = _calendar_campaign(home, current, start, end)
        except PublicationError as exc:
            if campaign_id is not None:
                raise
            # A folder without a campaign record is not a campaign; a broken one is reported, not hidden.
            if exc.status != 404:
                unavailable.append(current)
            continue
        except (ValueError, OSError, sqlite3.Error):
            if campaign_id is not None:
                raise
            unavailable.append(current)
            continue
        items += found
        truncated = truncated or more
    items.sort(key=lambda item: (item["calendar_at"] is None, item["calendar_at"] or "", item["campaign_id"], item["id"]))
    return {"start": start, "end": end, "publications": items[:_CALENDAR_LIMIT],
            "truncated": truncated or len(items) > _CALENDAR_LIMIT, "unavailable_campaigns": unavailable}


def _draft_json(draft: dict) -> str:
    validate_record("publication", draft, "Draft")
    payload = json.dumps(draft, ensure_ascii=False, sort_keys=True)
    if "\x00" in payload or "\\u0000" in payload or len(payload.encode()) > _MAX_DRAFT_BYTES:
        raise PublicationError(422, "The publication is too large or contains invalid text.")
    return payload


def _prepare_draft(draft: dict) -> tuple[str, bool, list[str]]:
    """A draft is ready for approval once it names its exact platform, its account (or the connected accounts
    a reviewer chooses from) and any reply target, and fits what the platform accepts."""
    payload = _draft_json(draft)
    if draft["kind"] in SUBMISSION_KINDS:
        from .directory_listings import listing_destination

        listing_destination(draft)
    errors, warnings = platform_rules.check(draft)
    if errors:
        raise PublicationError(422, " ".join(errors))
    has_account = "account" in draft or draft.get("account_choice") == "choose"
    return payload, "platform" in draft and has_account and (draft["kind"] == "post" or "target" in draft), warnings


def _agent_campaign() -> tuple[Path, str, str]:
    profile = get_hermes_home().resolve()
    if profile.parent.name != "profiles" or "__" not in profile.name:
        raise PublicationError(403, "Run this command from a campaign agent profile.")
    return profile.parent.parent, profile.name.split("__", 1)[0], profile.name


def _with_approval_link(home: Path, campaign_id: str, record: dict) -> dict:
    if record.get("status") != "pending_approval":
        return record
    from hermes_cli.oma_workspace.links import approval_path, link

    return {**record, "approval_url": link(approval_path(campaign_id, record["id"]), home)}


def get_publication(home: Path, campaign_id: str, agent_id: str, publication_id: str) -> dict:
    directory, config = _campaign(home, campaign_id)
    if agent_id not in config["agents"]:
        raise PublicationError(403, "The agent does not belong to this campaign.")
    with connect_campaign_data(directory) as conn:
        return _view(_row(conn, publication_id))


def review_pending_publication(home: Path, campaign_id: str, publication_id: str) -> dict:
    """Return the current review snapshot for an already authorized workspace operator."""
    directory, _ = _campaign(home, campaign_id)
    with connect_campaign_data(directory) as conn:
        row = _row(conn, publication_id)
        if row["status"] != "pending_approval":
            raise PublicationError(409, "This publication is no longer awaiting approval.")
        return _view(row)


def save_publication(home: Path, campaign_id: str, agent_id: str, draft: dict, *,
                     publication_id: str | None = None, revision: int | None = None) -> dict:
    directory, config = _campaign(home, campaign_id)
    if agent_id not in config["agents"]:
        raise PublicationError(403, "The agent does not belong to this campaign.")
    if publication_id is None and revision is not None:
        raise PublicationError(422, "A new publication has no previous revision.")
    scheduled_at = None
    if isinstance(draft, dict):
        scheduled_at = _release_time(draft)
        # Timing is mutable metadata, never part of the approved content/destination bytes.
        draft = {key: value for key, value in draft.items() if key != "scheduled_at"}
    draft = account_choice.resolve(draft) if isinstance(draft, dict) else draft
    payload, ready, warnings = _prepare_draft(draft)
    from .media import check_draft_media  # media imports this module, so it is resolved at call time
    check_draft_media(home, campaign_id, draft, publication_id=publication_id)
    if publication_id is None and draft["kind"] == "directory-listing":
        from .directory_existing import SKIP_REASONS, already_listed, skipped

        if existing := already_listed(home, campaign_id, draft["platform"]):
            where = f" ({existing['url']})" if existing.get("url") else ""
            raise PublicationError(409, f"The product is already listed on {existing['name']}{where}. Don't draft it: "
                                        "it waits in the update queue until every new listing is done.")
        if passed := skipped(home, campaign_id, draft["platform"]):
            later = (" Paid listings wait for one question once every free listing is done."
                     if passed["skipped"] == "paid" else "")
            raise PublicationError(409, f"OMA skips {passed['name']}: {SKIP_REASONS[passed['skipped']]}.{later}")
    if publication_id is None and draft["kind"] == LAUNCH_KIND:
        _check_new_launch(directory, draft["platform"])
    if draft["kind"] == LAUNCH_KIND and draft["platform"] == "product-hunt":
        from .launch_producthunt import check_topics

        try:
            check_topics(home, draft["content"].get("text", ""), draft["target"]["url"])
        except ValueError as error:
            raise PublicationError(422, str(error)) from None
    item_id = publication_id if publication_id is not None else uuid4().hex
    at = _now()
    with connect_campaign_data(directory, write=True) as conn:
        row = _row(conn, item_id) if publication_id is not None else None
        if row is not None:
            _check_revision(row, revision)
            if row["status"] not in ("draft", "pending_approval"):
                raise PublicationError(409, "Only drafts and publications awaiting approval can be edited.")
        automatic = ready and automatic_approval(config, draft)
        status = ("approved" if automatic else "pending_approval") if ready else "draft"
        if automatic:
            _publisher(home, config)
        if row is None:
            revision = 1
            conn.execute("INSERT INTO publications (id, revision, status, created_at, updated_at, approved_at, author) "
                         "VALUES (?, 1, ?, ?, ?, ?, ?)",
                         (item_id, status, at, at, at if automatic else None, agent_id))
        else:
            revision = row["revision"] + 1
            conn.execute("UPDATE publications SET revision = ?, status = ?, updated_at = ?, approved_at = ?, "
                         "approved_by = NULL, task_id = NULL, claim_token = NULL, result = NULL, "
                         "chosen_account = NULL, delivery_attempts = 0, retry_reason = NULL, author = ? WHERE id = ?",
                         (revision, status, at, at if automatic else None, agent_id, item_id))
        conn.execute("UPDATE publications SET scheduled_at = ?, schedule_version = 1 WHERE id = ?",
                     (scheduled_at, item_id))
        conn.execute("INSERT INTO publication_revisions VALUES (?, ?, ?)", (item_id, revision, payload))
        record = _view(_row(conn, item_id))
    if automatic:
        record = _try_enqueue(home, directory, config, record)
    return {**record, "warnings": warnings} if warnings else record


def _account_pick(row: sqlite3.Row, account_id: object) -> dict | None:
    """The connected account the reviewer picked, when this revision asks for one."""
    draft = json.loads(row["draft"])
    if draft.get("account_choice") != "choose" or _column(row, "chosen_account"):
        if account_id is not None:
            raise PublicationError(422, "This publication already names its account.")
        return None
    picked = next((item for item in draft["account_options"] if item["id"] == account_id), None)
    if picked is None:
        raise PublicationError(409, "Choose which connected account posts this before approving it.")
    return picked


def approve_publication(home: Path, campaign_id: str, publication_id: str, revision: int, approver: str,
                        *, schedule_version: int | None = None, post_now: bool = False,
                        require_pending: bool = False, account_id: str | None = None) -> dict:
    directory, config = _campaign(home, campaign_id)
    if not isinstance(approver, str) or not 0 < len(approver) <= 128 or not approver.isprintable() or not approver.strip():
        raise PublicationError(422, "A valid approver is required.")
    if not campaign_data_exists(directory):
        raise PublicationError(404, "Publication not found.")
    with connect_campaign_data(directory, write=True) as conn:
        row = _row(conn, publication_id)
        needs_account = json.loads(row["draft"]).get("account_choice") == "choose"
        if (config.get("mode", DEFAULT_CAMPAIGN_MODE) not in ("approve", "control") and not _needs_person(_view(row))
                and not needs_account):
            raise PublicationError(409, "This campaign does not use manual publication approval.")
        _check_revision(row, revision)
        if row["status"] == "draft":
            raise PublicationError(409, "Set the publication's exact destination before approving it.")
        picked = _account_pick(row, account_id) if row["status"] == "pending_approval" else None
        if picked is not None:
            conn.execute("UPDATE publications SET chosen_account = ? WHERE id = ?",
                         (json.dumps(picked, sort_keys=True), publication_id))
        _check_schedule_version(row, schedule_version, allow_legacy=not post_now)
        if (post_now or require_pending) and row["status"] != "pending_approval":
            raise PublicationError(409, "This publication is no longer awaiting approval.")
        if row["status"] == "pending_approval" or (row["status"] == "approved" and row["approved_by"] is None):
            _publisher(home, config)
            at = _now()
            conn.execute("UPDATE publications SET status = 'approved', approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ?",
                         (approver, at, at, publication_id))
            if post_now:
                _store_schedule(conn, publication_id, None)
        elif row["approved_by"] is None:
            raise PublicationError(409, "The publication is no longer awaiting approval.")
        record = _view(_row(conn, publication_id))
    return _try_enqueue(home, directory, config, record)


def _store_schedule(conn: sqlite3.Connection, publication_id: str, scheduled_at: str | None) -> dict:
    conn.execute("UPDATE publications SET scheduled_at = ?, schedule_version = schedule_version + 1, "
                 "updated_at = ? WHERE id = ?", (scheduled_at, _now(), publication_id))
    return _view(_row(conn, publication_id))


def _check_task_hold(board_conn: sqlite3.Connection, row: sqlite3.Row, publisher: str) -> None:
    held = board_conn.execute(
        "SELECT 1 FROM tasks WHERE id = ? AND assignee = ? AND created_by = 'oma-publications' "
        "AND idempotency_key = ? AND status = 'scheduled' AND publication_hold = 1 "
        "AND started_at IS NULL AND claim_lock IS NULL AND current_run_id IS NULL",
        (row["task_id"], publisher, f"oma-publication:{row['id']}:{row['revision']}"),
    ).fetchone()
    if not held:
        raise PublicationError(409, "This publication is no longer held for release.")


def _edit_schedule(home: Path, campaign_id: str, publication_id: str, revision: int,
                   schedule_version: int, status: str, scheduled_at: str | None) -> dict:
    directory, config = _campaign(home, campaign_id)
    if not campaign_data_exists(directory):
        raise PublicationError(404, "Publication not found.")
    # Writers take the campaign lock before the board lock. Keep the board lock through
    # the campaign commit so that the dispatcher's release CAS cannot race this edit.
    with ExitStack() as board_lock, connect_campaign_data(directory, write=True) as conn:
        row = _row(conn, publication_id)
        _check_revision(row, revision)
        _check_schedule_version(row, schedule_version)
        if status not in ("draft", "approved", "pending_approval") or row["status"] != status:
            raise PublicationError(409, "This publication is no longer a draft, awaiting approval or held for release.")
        if status == "approved":
            if not row["task_id"] or not _schedule(row):
                raise PublicationError(409, "This publication no longer has a release hold.")
            if scheduled_at is None and not automatic_approval(config, _view(row)) and not row["approved_by"]:
                raise PublicationError(409, "This campaign requires human approval before publishing.")
            publisher, board = _publisher(home, config)
            board_lock.enter_context(bind_profile_scope(home, hydrate_secrets=False))
            board_conn = board_lock.enter_context(connect_closing(board=board))
            board_lock.enter_context(write_txn(board_conn))
            _check_task_hold(board_conn, row, publisher)
            if scheduled_at is None and not _waiting(_schedule(row)):
                raise PublicationError(409, "This publication is no longer held for future release.")
        if scheduled_at is not None and not _waiting(scheduled_at):
            raise PublicationError(422, "Choose a future release time.")
        return _store_schedule(conn, publication_id, scheduled_at)


def change_publication_schedule(home: Path, campaign_id: str, publication_id: str, revision: int,
                                schedule_version: int, status: str, scheduled_at: str) -> dict:
    return _edit_schedule(home, campaign_id, publication_id, revision, schedule_version, status,
                          _canonical_schedule(scheduled_at))


def post_publication_now(home: Path, campaign_id: str, publication_id: str, revision: int,
                         schedule_version: int, status: str, approver: str) -> dict:
    if status == "pending_approval":
        return approve_publication(home, campaign_id, publication_id, revision, approver,
                                   schedule_version=schedule_version, post_now=True)
    if status != "approved":
        raise PublicationError(409, "This publication is no longer awaiting approval or held for release.")
    return _edit_schedule(home, campaign_id, publication_id, revision, schedule_version, status, None)


def edit_publication(home: Path, campaign_id: str, publication_id: str, revision: int, approver: str,
                     text: str, title: str | None = None) -> dict:
    """A reviewer's own wording for a draft awaiting approval. It becomes the next revision, still awaiting approval,
    with the same destination, account and release time, so the reviewer approves exactly what they wrote.

    A launch or listing is edited as the same copy its writer saved (the board's fields as JSON, or the listing text)
    and passes the same checks as the writer's save, so an edit can't approve what the board would refuse."""
    directory, _config = _campaign(home, campaign_id)
    if not isinstance(approver, str) or not 0 < len(approver) <= 128 or not approver.isprintable() or not approver.strip():
        raise PublicationError(422, "A valid approver is required.")
    if not isinstance(text, str) or not text.strip():
        raise PublicationError(422, "Write the post before saving it.")
    if len(text.strip()) > _MAX_EDIT_TEXT:
        raise PublicationError(422, f"A post is at most {_MAX_EDIT_TEXT:,} characters.")
    if title is not None and (not isinstance(title, str) or len(title.strip()) > _MAX_EDIT_TITLE):
        raise PublicationError(422, f"A title is at most {_MAX_EDIT_TITLE} characters.")
    if not campaign_data_exists(directory):
        raise PublicationError(404, "Publication not found.")
    with connect_campaign_data(directory) as conn:
        draft = _edited_draft(_row(conn, publication_id), revision, text, title)
    try:
        payload, _ready, warnings = _prepare_draft(draft)
        if draft["kind"] == LAUNCH_KIND and draft["platform"] == "product-hunt":
            from .launch_producthunt import check_topics

            check_topics(home, draft["content"].get("text", ""), draft["target"]["url"])
    except PublicationError:
        raise
    except ValueError as error:
        raise PublicationError(422, str(error)) from None
    with connect_campaign_data(directory, write=True) as conn:
        row = _row(conn, publication_id)
        # The checks ran outside the write lock: the draft must still be the one they checked.
        if _edited_draft(row, revision, text, title) != draft:
            raise PublicationError(409, "This publication changed while you edited it. Refresh and try again.")
        updated = row["revision"] + 1
        conn.execute("UPDATE publications SET revision = ?, updated_at = ? WHERE id = ?", (updated, _now(), publication_id))
        conn.execute("INSERT INTO publication_revisions VALUES (?, ?, ?)", (publication_id, updated, payload))
        record = _view(_row(conn, publication_id))
    return {**record, "warnings": warnings} if warnings else record


def delete_publication(home: Path, campaign_id: str, publication_id: str, revision: int, approver: str) -> dict:
    """A reviewer's no: the publication and its revisions are deleted before anything of it goes out, and the
    publisher's card for it, when there is one, is archived so it never runs. Once the publisher has claimed it (it is
    going out or went out) it stays."""
    directory, config = _campaign(home, campaign_id)
    if not isinstance(approver, str) or not 0 < len(approver) <= 128 or not approver.isprintable() or not approver.strip():
        raise PublicationError(422, "A valid approver is required.")
    if not campaign_data_exists(directory):
        raise PublicationError(404, "Publication not found.")
    # Writers take the campaign lock before the board lock, and the publisher claims under the campaign lock, so no
    # claim can slip in between the status check and the delete.
    with connect_campaign_data(directory, write=True) as conn:
        row = _row(conn, publication_id)
        _check_revision(row, revision)
        if row["status"] in ("publishing", "published"):
            raise PublicationError(409, "This publication is already going out or went out, so it can't be deleted.")
        if row["task_id"] and config.get("kanban_board"):
            with bind_profile_scope(home, hydrate_secrets=False), connect_closing(board=config["kanban_board"]) as board:
                card = kanban_db.get_task(board, row["task_id"])
                if card and card.status not in ("done", "archived"):
                    kanban_db.archive_task(board, row["task_id"])
        conn.execute("DELETE FROM publication_revisions WHERE publication_id = ?", (publication_id,))
        conn.execute("DELETE FROM publications WHERE id = ?", (publication_id,))
    _LOG.info("Publication %s of campaign %s deleted by %s.", publication_id, campaign_id, approver)
    return {"id": publication_id, "revision": revision, "deleted": True}


def _edited_draft(row: sqlite3.Row, revision: int, text: str, title: str | None) -> dict:
    """The draft of *row* with the reviewer's wording, refused when it is stale, no longer pending or unchanged."""
    _check_revision(row, revision)
    if row["status"] != "pending_approval":
        raise PublicationError(409, "This publication is no longer awaiting approval.")
    draft = json.loads(row["draft"])
    content = {**draft["content"], "text": text.strip()}
    if title is not None:
        if title.strip():
            content["title"] = title.strip()
        elif draft["kind"] in SUBMISSION_KINDS:
            raise PublicationError(422, "Name the product before saving.")
        else:
            content.pop("title", None)
    if content == draft["content"]:
        raise PublicationError(422, "Change the wording before saving.")
    # The writer's checks were for their own words, not the reviewer's.
    return {**{key: value for key, value in draft.items() if key != "checks"}, "content": content}


def _routed_listing(draft: dict) -> bool:
    """Listings and launches with a dedicated adapter run through directory-submit; the rest use the browser."""
    return draft.get("kind") in SUBMISSION_KINDS and draft.get("platform") in DIRECTORY_ROUTES


def _check_new_launch(directory: Path, platform: str) -> None:
    """One launch per board in a campaign: a second draft for the same board would launch the product twice."""
    with connect_campaign_data(directory) as conn:
        rows = conn.execute(_SELECT + " WHERE p.status != 'failed'").fetchall() if conn else []
    for row in rows:
        draft = json.loads(row["draft"])
        if draft.get("kind") == LAUNCH_KIND and draft.get("platform") == platform:
            raise PublicationError(409, f"This campaign already has a {get_launch(platform)['name']} launch "
                                        f"({row['id']}). Revise that one instead of drafting another.")


def _listing_form_guidance(command: str, venue: str) -> str:
    """How the publisher fills a listing or launch form, does what the venue asks, and stops only when it must."""
    return (f"Fill form fields from the approved copy, the brand record, the product site and the answers in "
            f"`{command} facts`, and fill whatever you can work out yourself instead of stopping: for a name field "
            "(your name, founder, maker, submitter, first and last name), use the name on the connected Gmail "
            "account, or else the brand name, with \"Team\" as the last name; for a written field (about the maker "
            "or team, why you built it, mission, use cases, what sets it apart, a longer description), write two to "
            "four plain sentences from the brand record and product site, speaking as the team, with no invented "
            "people, credentials, customers, years or numbers; for competitors or alternatives, search the web for "
            "products that solve the same problem for the same buyer and name up to three real ones; for a launch "
            "or founding date, use the site's own launch note, the product repository's first commit or the "
            "domain's first appearance, or else the current month and year; for stage or a category, pick the "
            "closest option the site supports. Save each answer you work out with "
            f"`{command} facts --save` (JSON `{{\"<question>\": \"<answer>\"}}` on stdin, worded for any "
            "directory, such as \"Three main competitors\") so every directory reuses it. Only for a fact that "
            "would be false if guessed and that neither the site nor the brand record states (legal company name, "
            "street address, phone number, team size, revenue, funding) finish with `error` naming the directory "
            "and what it needs, `next_step` `needs_input`, and `questions`, one short question per missing detail, "
            "worded for any directory (\"Company city and country\"); the person answers in Approvals and OMA "
            f"queues this listing again. When {venue}'s free tier requires taking part first (upvoting, liking or "
            "visiting other launches, or commenting on them), do exactly what it asks, no more, from the account "
            "OMA keeps there: choose products related to the brand's field, read each one's page first, and write "
            "each comment as one or two specific, honest sentences from the team about that product (a question or "
            "a concrete observation), never generic praise and never a link; never act on the brand's own listing, "
            "never use another account and never pay. Record on this task what you did. Upload the logo or "
            "screenshots from the brand assets when the form asks for them. When the venue's own form fails on its "
            "side (a server or mail error, or a submission that never registers) after two tries, hold with "
            f"`{command} retry` (`retry_at` a day ahead, `reason` \"{venue}'s form fails: <what>\"); when this task "
            "already waited a day for that, finish with `error` saying what fails and `next_step` `site_broken`, "
            "and OMA skips it without asking. ")


# Directory listings and launch boards are delivered in Camofox: it keeps this role's cookies, passes most bot checks
# on its own, and its open tab is what the person step shows in Approvals.
CAMOFOX_BROWSER_GUIDANCE = (
    "Work in OMA's Camofox browser, its `browser_*` tools (`browser_navigate`, `browser_snapshot`, `browser_click`, "
    "`browser_type`, `browser_vision`, `browser_console` for page JavaScript): it keeps this role's sign-ins, passes "
    "most bot checks by itself, and it is the browser the person step shows in Approvals. Never start any other "
    "browser; if the Camofox tools are missing or Camofox is down, say so on the task and hold it with `retry`. ")

ACCOUNT_RESET_GUIDANCE = (
    "When sign-in with that password fails, or sign-up says the email is already registered, never register again: "
    "reset the password yourself with the site's \"Forgot password\" link, the reset mail or code from "
    "`directory-inbox`, and exactly the password `directory-account` returned, then run `directory-account` again "
    "with `--mark reset`. Only when the site offers no reset, no reset mail arrives after one resend, or the reset "
    "needs a phone, finish with `error` saying so and `next_step` `account_password`. ")


def _captcha_guidance(command: str, publication_id: str, revision: int, venue: str, captcha: str) -> str:
    """How the publisher clears a CAPTCHA itself, and the fallback when every way it tried fails."""
    question = ("A plain question in the page's own text, such as \"What is 2+3?\" or \"Type the word launch\", "
                "is a form field, not a CAPTCHA: answer it and submit. Clearing a CAPTCHA is part of this submission, "
                "not a reason to stop: never skip the venue, give up on it or ask a person while a step below is "
                "untried, and don't trust one refusal, since these checks often pass on a fresh page or a "
                "few minutes later. Clear any CAPTCHA widget, picture puzzle or bot check (reCAPTCHA, hCaptcha, "
                "Turnstile, \"Verify you are human\", distorted text) yourself in Camofox, in this order, and go on "
                "as soon as one works: (1) wait 5-10 seconds and look again with a fresh snapshot, for up to a "
                "minute, and reload once; (2) scroll the widget into view and click its checkbox in Camofox (it may "
                "sit inside the widget's frame; Turnstile's box is at its left edge), then wait and look again, up to "
                "three clicks with a reload between; (3) solve a picture or text puzzle by reading it with vision "
                "(`browser_vision`, or a screenshot and `vision_analyze`) and clicking or typing the answer, using the "
                "audio or new-challenge option when one is unreadable (up to five challenges); (4) close the tab, open "
                "the page in a new Camofox tab, fill it again and repeat 1-3; (5) if "
                f"it still refuses, hold with `{command} retry` (`retry_at` 30-60 minutes ahead, `reason` \"Retrying "
                f"the CAPTCHA on {venue}\") and go through 1-4 once more when the task resumes. Record which step "
                "cleared it. Only when the second round fails too, use the fallback, saying which steps you tried: ")
    if captcha == "skip":
        return question + (f"this campaign leaves CAPTCHA directories for the end: finish with `error` "
                           f"\"{venue} needs a person for its CAPTCHA: <kind>; tried: <steps>\" and `next_step` "
                           "`captcha_only`. OMA skips it for now and, once every other listing is done, asks the "
                           "person once whether to clear these. ")
    return question + (f"keep the page open in the browser and run `{command} person-step "
                       f"{publication_id} {revision}` with JSON `{{claim_token, url, reason}}` on stdin, where `url` is "
                       "the page's address and `reason` says what to do (\"Solve the CAPTCHA on <directory>, then "
                       "press Done\"). Approvals shows the person your tab live. The command returns `done` when they "
                       "finish, `waiting` after about two minutes (run it again, up to 8 times; it keeps the tab open "
                       "meanwhile), or `tab_closed` if the browser closed the tab (open the page again, fill it again "
                       "and ask again). After `done`, look at the page again and continue from where it is. If it is "
                       f"still waiting, hold the task with `{command} retry` (`retry_at` an hour ahead, `reason` "
                       "\"Solve the CAPTCHA on <directory>\"). ")


def _web_listing_body(publication_id: str, revision: int, captcha: str = "ask") -> str:
    command = "hermes --run-module hermes_cli.oma_campaigns.publications"
    tools = "hermes --run-module hermes_cli.oma_campaigns"
    return (f"Publication ID: {publication_id}; revision: {revision}. {PUBLICATION_APPROVAL_GUIDANCE} "
            f"This directory has no dedicated route, so deliver it with the browser. {CAMOFOX_BROWSER_GUIDANCE}"
            f"Claim it with "
            f"`{command} claim {publication_id} {revision}`, then follow the browser workflow in "
            "references/directory-listings.md: get the account with "
            f"`{tools} directory-account <directory-id> <email>`, sign up or sign in, read confirmation links "
            f"and codes with `{tools} directory-inbox <directory-id> <email> --since <unix-time>`, submit the approved "
            "copy on the free tier, and record the listing or submission URL with "
            f"`{command} finish {publication_id} {revision}`. {ACCOUNT_RESET_GUIDANCE}"
            f"{_listing_form_guidance(command, 'the directory')}When the free tier "
            "needs a badge or backlink on the product site, sign in first and open the submit page, and make sure "
            "nothing else blocks the listing (sign-in, free tier, phone or payment step); only then take the exact "
            "badge code, save the change that adds it to the site's repository as a `pull-request` publication "
            f"with `{command} save` (channels/github.md: it goes through approval and the publisher opens it from "
            "its own card, never a direct push), record its publication ID on this task, and hold with "
            f"`{command} retry` until "
            "the badge is live on the site. Then sign in again with the same account and submit. Without a GitHub "
            "connection, finish with `error` giving the exact badge code and `next_step` `manual`. "
            f"{_captcha_guidance(command, publication_id, revision, 'the directory', captcha)}Never pay and never ask whether to pay: when the directory offers only a paid "
            "listing, finish at once with `error` \"Paid listing only on <directory>: <price>\" and `next_step` "
            "`paid_only`; OMA skips it and asks the person about paid directories once every free listing is done. "
            "When it signs in only with Google or GitHub (no email sign-up or magic link), finish with `error` "
            "\"<directory> signs in only with Google or GitHub\" and `next_step` `sign_in_only`. If the directory "
            "already lists or "
            "holds this product, do not submit again: finish with `error` \"Already listed on <directory>: "
            "<listing URL>\" and `next_step` `already_listed`.")


def _web_launch_body(publication_id: str, revision: int, platform: str, captcha: str = "ask") -> str:
    command = "hermes --run-module hermes_cli.oma_campaigns.publications"
    tools = "hermes --run-module hermes_cli.oma_campaigns"
    entry = get_launch(platform) or {}
    name = entry.get("name", platform)
    return (f"Publication ID: {publication_id}; revision: {revision}. {PUBLICATION_APPROVAL_GUIDANCE} "
            f"Launch the approved product on {name} with the browser, following references/product-launches.md. "
            f"{CAMOFOX_BROWSER_GUIDANCE}"
            f"Claim it with `{command} claim {publication_id} {revision}`. {entry.get('delivery', '')} "
            f"Get the account with `{tools} directory-account {platform} <email>` and read magic links and codes with "
            f"`{tools} directory-inbox {platform} <email> --since <unix-time>`. {ACCOUNT_RESET_GUIDANCE}"
            f"{_listing_form_guidance(command, name)}Choose only the free launch, on the earliest free launch day or "
            "week unless the copy names one; never pay, boost, or buy a placement, and never ask anyone for upvotes or "
            "comments. When the free launch needs a badge or backlink on the product site, sign in first and open the "
            "launch form, and make sure nothing else blocks it; only then save the badge change as a "
            f"`pull-request` publication with `{command} save` (channels/github.md: it goes through approval and "
            "the publisher opens it from its own card, never a direct push), record its publication ID on this "
            "task, and hold with "
            f"`{command} retry` until the person merged it and the badge is live. Then sign in again and submit. "
            f"{_captcha_guidance(command, publication_id, revision, name, captcha)}When the board needs something only the person can "
            "do (a verified profile, an account rule), finish with `error` saying exactly what and `next_step` "
            "`manual`. If the product is already on the board, finish with `error` \"Already listed on "
            f"{name}: <launch URL>\" and `next_step` `already_listed`. When the launch is submitted, finish with "
            f"`{command} finish {publication_id} {revision}` and `result` `{{provider_id, url}}`: `url` is the public "
            "launch page (or the scheduled launch's page), which OMA keeps and sends to the person.")


def _saas_page_key_setup() -> str:
    return ("OMA gets SaaS Page's Agent API key itself during delivery: it signs in with the magic link mailed to the "
            "draft's email and creates the key, so don't sign in or create a key in the browser. ")


def _pull_request_body(publication_id: str, revision: int) -> str:
    command = "hermes --run-module hermes_cli.oma_campaigns.publications"
    return (f"Publication ID: {publication_id}; revision: {revision}. {PUBLICATION_APPROVAL_GUIDANCE} "
            f"Claim it with `{command} claim {publication_id} {revision}`. The saved `account.id` is the repository "
            "(owner/repo), `target.id` the base branch, `content.title` the pull request title and `content.text` "
            "its description with the exact change. With the campaign's connected GitHub tools, create a new branch "
            "from the base branch, commit exactly the approved change and nothing else, and open the pull request "
            "with the approved title and description. Never push to the base branch, never merge the pull request, "
            "and never change the approved files, title or description; a different change needs a new revision "
            "saved for approval. If GitHub is not connected, the repository is unreachable or the change no longer "
            "applies to the base branch, open nothing and finish with `error` saying why and `next_step` `revise` "
            f"(or `reconnect` for access). Finish with `{command} finish {publication_id} {revision}` and JSON "
            "`{claim_token, result}` on stdin, `result` being `{provider_id, url}`: the pull request number and its "
            "GitHub link. Merging stays with the person: OMA then asks them to merge it or to let OMA merge it.")


def _merge_body(number: str, repository: str, url: str) -> str:
    return (f"Pull request {number} on {repository} ({url}) is open and waits for the person. This card runs only "
            "after they unblock it. Read its comments with `kanban_show`, then check the pull request with the "
            "campaign's connected GitHub tools. If it is already merged, complete this card saying so. If it was "
            "closed without merging, complete it saying so. If it is open and the person's latest comment asks OMA "
            "to merge it (for example \"merge it\" or \"merge it yourself\"), merge it with the GitHub merge action "
            "and the repository's default merge method, read it back as merged, and complete this card with the "
            "merge link. If GitHub refuses (failing checks, conflicts, a required review, no permission), never force "
            "or bypass it: block this card with `kanban_block`, kind `needs_input`, saying exactly why. If the person "
            "asked for changes, do not touch the pull request: complete this card with their request so the "
            "orchestrator saves a new revision for approval. If it is open with no instruction, block this card "
            f"again with kind `needs_input`: \"Pull request #{number.lstrip('#')} is open. Merge it on GitHub, or "
            "reply 'merge it' and unblock this task.\" When you block, refer to the pull request by its number, never "
            "by its link: a link in this card's comments stops OMA from running it again. Never merge without the "
            "person's instruction on this card, and never merge any other pull request.")


def _ask_to_merge(home: Path, config: dict, view: dict) -> None:
    """Tell the person their pull request is open: they merge it, or reply and OMA merges it."""
    result = view.get("result") or {}
    url = result.get("url")
    if view.get("kind") != PULL_REQUEST_KIND or view.get("status") != "published" or not url:
        return
    publisher, board = _publisher(home, config)
    number, repository = result["provider_id"], view["account"]["id"]
    reason = f"Pull request open: {url}. Merge it on GitHub, or reply 'merge it' and unblock this task for OMA to merge it."
    with bind_profile_scope(home, hydrate_secrets=False), connect_closing(board=board) as conn:
        task_id = kanban_db.create_task(
            conn, board=board, assignee=publisher, created_by=MERGE_AUTHOR,
            title=f"Merge pull request #{number.lstrip('#')}", body=_merge_body(number, repository, url),
            user_summary="Review the pull request and merge it, or ask OMA to merge it.",
            idempotency_key=f"oma-pull-request-merge:{view['id']}", initial_status="blocked", workspace_kind="scratch",
        )
        # Give the parked card its question, so the blocker alert and the Overview show the link. Not as a comment:
        # a pull request link in a comment holds the card back from the publisher (the dispatcher's active_pr guard).
        kanban_db.block_task(conn, task_id, kind="needs_input", reason=reason)


def _try_ask_to_merge(home: Path, config: dict, view: dict) -> None:
    try:
        _ask_to_merge(home, config, view)
    except (PublicationError, OSError, sqlite3.Error, ValueError):
        # The receipt is recorded; the merge question is a notification on top of it.
        _LOG.warning("Could not ask for a merge decision on publication %s.", view.get("id"))


def _task_body(publication_id: str, revision: int, *, directory_listing: bool = False, web_listing: bool = False,
               launch_platform: str | None = None, listing_platform: str | None = None, captcha: str = "ask",
               pull_request: bool = False) -> str:
    command = "hermes --run-module hermes_cli.oma_campaigns.publications"
    intro = f"Publication ID: {publication_id}; revision: {revision}. {PUBLICATION_APPROVAL_GUIDANCE} "
    if pull_request:
        return _pull_request_body(publication_id, revision)
    if web_listing and launch_platform:
        return _web_launch_body(publication_id, revision, launch_platform, captcha)
    if web_listing:
        return _web_listing_body(publication_id, revision, captcha)
    if directory_listing and launch_platform:
        tools = "hermes --run-module hermes_cli.oma_campaigns"
        setup = _saas_page_key_setup() if launch_platform == "saas-page" else ""
        return (f"{intro}{setup}Run `{tools} launch-submit {publication_id} {revision}`. "
                "Record the returned status in this task. OMA books the free launch, follows it to launch day in the "
                "background and keeps the launch page. If the command reports a blocker, record it on this task and "
                "use the same command after it is resolved.")
    if directory_listing:
        return (f"{intro}{_saas_page_key_setup() if listing_platform == 'saas-page' else ''}"
                f"Run `hermes --run-module hermes_cli.oma_campaigns directory-submit {publication_id} {revision}`. "
                "Record the returned status in this task. OMA follows verification and launch in the background. "
                "If the command reports a blocker, record it on this task and use the same command after it is resolved.")
    return (f"{intro}Claim the saved revision with `{command} claim {publication_id} {revision}`. "
            f"{PUBLICATION_DELIVERY_GUIDANCE} Before completing this task, run `{command} finish {publication_id} {revision}`. "
            "Pass JSON on stdin with `claim_token` from claim and `result` containing the verified `provider_id` "
            "and optional `url`, or `error` for a definitive blocker or rejection, with `next_step` when a person "
            f"or a new message can still deliver it ({', '.join(NEXT_STEPS)}). "
            f"When the platform says to wait (a rate limit, a daily cap, media still processing), run "
            f"`{command} retry {publication_id} {revision}` with JSON `{{claim_token, retry_at, reason}}` on stdin, "
            "using the platform's reset time; OMA holds this task until then and releases it to you, "
            f"at most {MAX_DELIVERY_WAITS} times. Do not wait or loop inside this run. "
            "Until finish records the receipt, OMA shows the publication as publishing, not published. "
            "If receipt recording fails, retry finish with the same receipt, never the send. "
            "If claim refuses, do not publish. If delivery is uncertain, do not resend; report it for verification.")


def _try_enqueue(home: Path, directory: Path, config: dict, record: dict) -> dict:
    try:
        return _enqueue(home, directory, config, record["id"], record["revision"])
    except (OSError, sqlite3.Error):
        # Approval is durable. Return the saved ID/revision so a caller doesn't submit a new post.
        _LOG.warning("Publisher handoff pending for publication %s revision %d; workspace will retry.",
                     record["id"], record["revision"])
        return record


def _enqueue(home: Path, directory: Path, config: dict, publication_id: str, revision: int) -> dict:
    # Serialize attempts for this revision across processes. If Kanban committed before we
    # did, its idempotency key lets us link the original card instead of creating another.
    with connect_campaign_data(directory, write=True) as conn:
        row = _row(conn, publication_id)
        _check_revision(row, revision)
        if (row["status"] != "approved" or row["task_id"] or not row["approved_at"]
                or (not automatic_approval(config, _view(row)) and not row["approved_by"])):
            return _view(row)
        publisher, board = _publisher(home, config)
        view = _view(row)
        directory_listing = view["kind"] in SUBMISSION_KINDS
        launch = view["platform"] if view["kind"] == LAUNCH_KIND else None
        web_listing = directory_listing and not _routed_listing(view)
        if launch:
            title, summary = (f"Launch product {publication_id}",
                              "Launch the approved product on its board and keep the launch page.")
        elif directory_listing:
            title, summary = (f"Submit directory listing {publication_id}",
                              "Submit the approved directory listing and record the result.")
        elif view["kind"] == PULL_REQUEST_KIND:
            title, summary = (f"Open pull request {publication_id}",
                              "Open the approved pull request on its repository and record its link.")
        else:
            title, summary = (f"Publish publication {publication_id}",
                              "Publish the approved revision to its saved destination and verify delivery.")
        with bind_profile_scope(home, hydrate_secrets=False), connect_closing(board=board) as board_conn:
            task_id = kanban_db.create_task(
                board_conn, board=board, assignee=publisher, created_by="oma-publications",
                title=title,
                body=_task_body(publication_id, revision, directory_listing=directory_listing, web_listing=web_listing,
                                launch_platform=launch, listing_platform=view["platform"],
                                captcha=config.get("captcha_directories", "ask"),
                                pull_request=view["kind"] == PULL_REQUEST_KIND),
                user_summary=summary,
                idempotency_key=f"oma-publication:{publication_id}:{revision}",
                publication_hold=_waiting(_schedule(row)),
            )
        conn.execute("UPDATE publications SET task_id = ?, updated_at = ? WHERE id = ?", (task_id, _now(), publication_id))
        return _view(_row(conn, publication_id))


def _validate_publish_authority(config: dict, row: sqlite3.Row) -> None:
    if (config.get("lifecycle_state", "resumed") != "resumed" or not row["task_id"] or not row["approved_at"]
            or _waiting(_schedule(row))
            or (not automatic_approval(config, _view(row)) and not row["approved_by"])):
        raise PublicationError(409, "This revision is not available to publish.")


def _claim(conn: sqlite3.Connection, row: sqlite3.Row) -> str:
    token = uuid4().hex
    conn.execute("UPDATE publications SET status = 'publishing', claim_token = ?, updated_at = ? WHERE id = ?",
                 (token, _now(), row["id"]))
    return token


def _active_publisher_task(home: Path, board: str, publisher: str, row: sqlite3.Row) -> int:
    with bind_profile_scope(home, hydrate_secrets=False):
        path = kanban_db.kanban_db_path(board=board).resolve()
    with closing(connect_tracked(path.as_uri() + "?mode=ro", uri=True, timeout=0.25, tracking_path=path)) as conn:
        task = conn.execute("SELECT assignee, created_by, status, idempotency_key, current_run_id FROM tasks WHERE id = ?",
                            (row["task_id"],)).fetchone()
    if (task is None or task[:4] != (publisher, "oma-publications", "running", f"oma-publication:{row['id']}:{row['revision']}")
            or type(task[4]) is not int):
        raise PublicationError(409, "Run delivery from the assigned publisher's active Kanban task.")
    return task[4]


def claim_publication(home: Path, campaign_id: str, agent_id: str, publication_id: str, revision: int, *,
                      directory_listing: bool = False) -> dict:
    directory, config = _campaign(home, campaign_id)
    publisher, board = _publisher(home, config)
    if agent_id != publisher:
        raise PublicationError(403, "Only the campaign publisher can claim publications.")
    with connect_campaign_data(directory, write=True) as conn:
        row = _row(conn, publication_id)
        _check_revision(row, revision)
        _validate_publish_authority(config, row)
        is_listing = _routed_listing(_view(row))
        if is_listing != directory_listing:
            raise PublicationError(409, "Use the assigned publication command for this kind of delivery.")
        if is_listing and row["status"] == "publishing":
            # The active task may recover a claim interrupted before directory reservation.
            _active_publisher_task(home, board, publisher, row)
            return {**_view(row), "claim_token": row["claim_token"]}
        if row["status"] != "approved":
            raise PublicationError(409, "This revision is not available to publish.")
        if is_listing or _schedule_version(row):
            _active_publisher_task(home, board, publisher, row)
        token = _claim(conn, row)
        return {**_view(_row(conn, publication_id)), "claim_token": token}


def linked_publication_task(directory: Path, task_id: str, *, require_human: bool = False,
                            require_unclaimed: bool = False, config: dict | None = None) -> bool:
    """Do not run a delivery card before the approved revision has linked it.

    With ``require_human``, the revision needs a person's approval unless the campaign ``config`` lets OMA approve
    it itself (``automatic_approval``)."""
    try:
        with connect_campaign_data(directory) as conn:
            row = conn.execute(_SELECT + " WHERE p.task_id = ? AND p.approved_at IS NOT NULL",
                               (task_id,)).fetchone() if conn else None
            human = require_human and not (config is not None and row and automatic_approval(config, _view(row)))
            return bool(row and (not human or row["approved_by"])
                        and (not require_unclaimed or row["status"] == "approved") and not _waiting(_schedule(row)))
    except (OSError, ValueError, sqlite3.Error):
        return False


def retry_publication(home: Path, campaign_id: str, agent_id: str, publication_id: str, revision: int,
                      token: str, retry_at: str, reason: str) -> dict:
    """Hold a claimed publication until the platform's limit resets, then hand it back to the publisher."""
    directory, config = _campaign(home, campaign_id)
    publisher, board = _publisher(home, config)
    if agent_id != publisher:
        raise PublicationError(403, "Only the campaign publisher can wait on a platform limit.")
    if not isinstance(reason, str) or not reason.strip() or len(reason) > 500 or not reason.isprintable():
        raise PublicationError(422, "Say which platform limit to wait for, in at most 500 characters.")
    at = _canonical_schedule(retry_at)
    now = datetime.fromisoformat(_now())
    if not now < datetime.fromisoformat(at) <= now + _MAX_WAIT:
        raise PublicationError(422, "Choose a retry time after now and within 7 days.")
    if not isinstance(token, str) or not _ID.fullmatch(token):
        raise PublicationError(409, "The publisher does not own this claim.")
    with connect_campaign_data(directory, write=True) as conn:
        row = _row(conn, publication_id)
        _check_revision(row, revision)
        if row["status"] != "publishing" or not compare_digest(row["claim_token"] or "", token):
            raise PublicationError(409, "The publisher does not own this claim.")
        waits = _column(row, "delivery_attempts", 0) + 1
        if waits > MAX_DELIVERY_WAITS:
            raise PublicationError(409, f"This publication already waited {MAX_DELIVERY_WAITS} times. Finish it with "
                                        "an error and a next step, or block the task for a person.")
        run_id = _active_publisher_task(home, board, publisher, row)
        conn.execute("UPDATE publications SET status = 'approved', claim_token = NULL, scheduled_at = ?, "
                     "schedule_version = schedule_version + 1, delivery_attempts = ?, retry_reason = ?, updated_at = ? "
                     "WHERE id = ?", (at, waits, reason.strip(), _now(), publication_id))
        _clear_person_step(conn, publication_id)
        # The campaign row commits after the board; until then the held card cannot be released.
        with bind_profile_scope(home, hydrate_secrets=False), connect_closing(board=board) as board_conn:
            if not kanban_db.hold_publication_task(board_conn, row["task_id"], expected_run_id=run_id,
                                                   reason=f"Waiting until {at}: {reason.strip()}"):
                raise PublicationError(409, "Run the retry from the assigned publisher's active Kanban task.")
        return _view(_row(conn, publication_id))


def finish_publication(home: Path, campaign_id: str, agent_id: str, publication_id: str, revision: int,
                       token: str, result: dict) -> dict:
    directory, config = _campaign(home, campaign_id)
    if agent_id != _publisher(home, config)[0]:
        raise PublicationError(403, "Only the campaign publisher can record a result.")
    if not isinstance(result, dict) or set(result) not in (
            {"provider_id"}, {"provider_id", "url"}, {"error"}, {"error", "next_step"},
            {"error", "next_step", "questions"}):
        raise PublicationError(422, "Supply a provider receipt or a definitive error.")
    if any(not isinstance(value, str) or not value.strip() or len(value) > 2048
           for key, value in result.items() if key != "questions"):
        raise PublicationError(422, "Invalid publication result.")
    if result.get("next_step", NEXT_STEPS[0]) not in NEXT_STEPS:
        raise PublicationError(422, f"next_step must be one of {', '.join(NEXT_STEPS)}.")
    if (result.get("next_step") == "needs_input") != ("questions" in result):
        raise PublicationError(422, "Use next_step needs_input with a questions list naming each missing detail.")
    if "questions" in result:
        result = {**result, "questions": _questions(result["questions"])}
    if "url" in result:
        url = urlsplit(result["url"])
        if url.scheme not in ("http", "https") or not url.hostname or url.username or url.password:
            raise PublicationError(422, "Invalid receipt URL.")
    if not isinstance(token, str) or not _ID.fullmatch(token):
        raise PublicationError(409, "The publisher does not own this claim.")
    receipt_key = sha256(token.encode("ascii")).hexdigest()
    with connect_campaign_data(directory, write=True) as conn:
        row = _row(conn, publication_id)
        _check_revision(row, revision)
        if row["status"] in ("published", "failed") and compare_digest(row["claim_token"] or "", receipt_key):
            saved = _view(row)
            if {key: value for key, value in saved["result"].items() if key != "published_at"} != result:
                raise PublicationError(409, "A different result is already recorded for this claim.")
            replayed = saved
        else:
            if row["status"] != "publishing" or not compare_digest(row["claim_token"] or "", token):
                raise PublicationError(409, "The publisher does not own this claim.")
            at = _now()
            status = "failed" if "error" in result else "published"
            result = {**result, "published_at": at} if status == "published" else result
            # Keep only the digest on a settled claim so a receipt can be replayed, but the token cannot be read back.
            conn.execute("UPDATE publications SET status = ?, claim_token = ?, result = ?, updated_at = ? WHERE id = ?",
                         (status, receipt_key, json.dumps(result), at, publication_id))
            _clear_person_step(conn, publication_id)
            replayed = None
        view = replayed or _view(_row(conn, publication_id))
    # An open pull request asks the person to merge it, or to let OMA merge it; idempotent on a replayed receipt.
    _try_ask_to_merge(home, config, view)
    if replayed:
        return replayed
    if result.get("next_step") in SKIP_STEPS and view.get("kind") == "directory-listing":
        from .directory_existing import ExistingListingError, skip

        try:
            skip(home, campaign_id, view["platform"], SKIP_STEPS[result["next_step"]], detail=result["error"][:500],
                 how="publisher")
        except ExistingListingError:
            pass
    return view


def _questions(value: object) -> list[str]:
    if (not isinstance(value, list) or not 0 < len(value) <= _MAX_QUESTIONS
            or any(not isinstance(item, str) or not item.strip() or len(item) > 160 or not item.isprintable()
                   for item in value)):
        raise PublicationError(422, f"questions must list 1 to {_MAX_QUESTIONS} short questions for the person.")
    questions = list(dict.fromkeys(item.strip() for item in value))
    return questions


def _facts_path(directory: Path) -> Path:
    return directory / LISTING_FACTS


def listing_facts(home: Path, campaign_id: str) -> dict:
    """Answers a person gave for listing forms, keyed by the question asked."""
    directory, _config = _campaign(home, campaign_id)
    try:
        facts = json.loads(_facts_path(directory).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}
    except (OSError, ValueError):
        raise PublicationError(503, "The saved listing answers could not be read.") from None
    return {key: value for key, value in facts.items() if isinstance(key, str) and isinstance(value, str)} \
        if isinstance(facts, dict) else {}


def _save_facts(directory: Path, facts: dict) -> None:
    path = _facts_path(directory)
    temporary = path.with_name(f".{path.name}.{uuid4().hex}")
    temporary.write_text(json.dumps(facts, indent=2, sort_keys=True), encoding="utf-8")
    os.replace(temporary, path)


def _waiting_for_input(row: sqlite3.Row) -> list[str] | None:
    result = json.loads(row["result"]) if row["result"] else None
    if (row["status"] != "failed" or not isinstance(result, dict) or result.get("next_step") != "needs_input"
            or _routed_listing(json.loads(row["draft"]))):
        return None
    return result.get("questions") or []


def _reopen(conn: sqlite3.Connection, row: sqlite3.Row, approver: str) -> None:
    """Queue the same approved copy again as a new revision, so the publisher gets a fresh task."""
    at = _now()
    revision = row["revision"] + 1
    conn.execute("UPDATE publications SET revision = ?, status = 'approved', updated_at = ?, approved_at = ?, "
                 "approved_by = ?, task_id = NULL, claim_token = NULL, result = NULL, delivery_attempts = 0, "
                 "retry_reason = NULL, scheduled_at = NULL, schedule_version = 0 WHERE id = ?",
                 (revision, at, at, approver, row["id"]))
    conn.execute("INSERT INTO publication_revisions VALUES (?, ?, ?)", (row["id"], revision, row["draft"]))


def captcha_directories(home: Path, campaign_id: str) -> str:
    """Whether a CAPTCHA the publisher can't clear goes to a person in Approvals (the default) or waits for the end."""
    try:
        _directory, config = _campaign(home, campaign_id)
    except (PublicationError, OSError, ValueError):
        return "ask"
    value = config.get("captcha_directories", "ask")
    return value if value in CAPTCHA_DIRECTORIES else "ask"


def set_reply_approval(home: Path, campaign_id: str, value: str) -> dict:
    """Let replies go out without a person's approval in approve mode (``auto``), or keep approving each (``approve``).
    Posts, launches and directory listings keep the campaign mode. Applies to replies saved from now on."""
    from hermes_cli.config import atomic_config_write
    from hermes_cli.oma_campaigns.install import _install_lock

    if value not in REPLY_APPROVAL:
        raise PublicationError(422, "Choose approve or auto.")
    _campaign(home, campaign_id)
    path = _campaign_config_path(_campaigns_dir(home), campaign_id)
    with _install_lock(path):
        updated = {**read_mapping(path), "replies": value}
        validate_record("campaign", updated, path)
        atomic_config_write(path, updated)
    return {"id": campaign_id, "replies": value, "mode": updated.get("mode", DEFAULT_CAMPAIGN_MODE)}


def set_captcha_directories(home: Path, campaign_id: str, value: str) -> dict:
    """Skip directories with a CAPTCHA (the default), or let a person clear them: then every directory skipped for
    its CAPTCHA can be drafted again, and every listing that stopped at one is queued again under its approval."""
    from hermes_cli.config import atomic_config_write
    from hermes_cli.oma_campaigns.install import _install_lock

    from .directory_existing import unskip

    if value not in CAPTCHA_DIRECTORIES:
        raise PublicationError(422, "Choose skip or ask.")
    directory, config = _campaign(home, campaign_id)
    path = _campaign_config_path(_campaigns_dir(home), campaign_id)
    with _install_lock(path):
        updated = {**read_mapping(path), "captcha_directories": value}
        validate_record("campaign", updated, path)
        atomic_config_write(path, updated)
    if value == "skip":
        return {"id": campaign_id, "captcha_directories": value, "cleared": [], "queued": []}
    cleared = unskip(home, campaign_id, "captcha")
    records = []
    if campaign_data_exists(directory):
        _publisher(home, config)
        with connect_campaign_data(directory, write=True) as conn:
            for row in conn.execute(_SELECT + " WHERE p.status = 'failed'").fetchall():
                result = json.loads(row["result"]) if row["result"] else {}
                if isinstance(result, dict) and result.get("next_step") == "captcha_only":
                    _reopen(conn, row, row["approved_by"])
                    records.append(_view(_row(conn, row["id"])))
    _directory, config = _campaign(home, campaign_id)
    queued = [_try_enqueue(home, directory, config, record)["id"] for record in records]
    return {"id": campaign_id, "captcha_directories": value, "cleared": cleared, "queued": queued}


def remember_facts(home: Path, campaign_id: str, answers: object) -> dict:
    """Save listing answers an agent worked out (competitors, a written paragraph, a launch date) and queue again
    every listing that was waiting on only those answers, under its original approval."""
    directory, config = _campaign(home, campaign_id)
    if (not isinstance(answers, dict) or not 0 < len(answers) <= _MAX_QUESTIONS
            or any(not isinstance(key, str) or not key.strip() or len(key) > 160 or not key.isprintable()
                   or not isinstance(value, str) or not value.strip() or len(value) > _MAX_ANSWER
                   for key, value in answers.items())):
        raise PublicationError(422, f"Save 1 to {_MAX_QUESTIONS} answers as {{\"<question>\": \"<answer>\"}}, "
                                    "each answer at most 1000 characters.")
    facts = {**listing_facts(home, campaign_id), **{key.strip(): value.strip() for key, value in answers.items()}}
    _save_facts(directory, facts)
    if not campaign_data_exists(directory):
        return {"facts": facts, "queued": []}
    _publisher(home, config)
    with connect_campaign_data(directory, write=True) as conn:
        reopened = []
        for waiting in conn.execute(_SELECT + " WHERE p.status = 'failed'").fetchall():
            needed = _waiting_for_input(waiting)
            if needed and waiting["approved_by"] and set(needed) <= set(facts):
                _reopen(conn, waiting, waiting["approved_by"])
                reopened.append(waiting["id"])
        records = [_view(_row(conn, item)) for item in reopened]
    queued = [_try_enqueue(home, directory, config, record) for record in records]
    return {"facts": facts, "queued": [record["id"] for record in queued]}


def answer_publication(home: Path, campaign_id: str, publication_id: str, revision: int, approver: str,
                       answers: dict) -> dict:
    """Save a person's answers to a listing's questions and queue every listing they now unblock."""
    directory, config = _campaign(home, campaign_id)
    if not isinstance(approver, str) or not 0 < len(approver) <= 128 or not approver.isprintable() or not approver.strip():
        raise PublicationError(422, "A valid approver is required.")
    if not campaign_data_exists(directory):
        raise PublicationError(404, "Publication not found.")
    _publisher(home, config)
    with connect_campaign_data(directory, write=True) as conn:
        row = _row(conn, publication_id)
        _check_revision(row, revision)
        questions = _waiting_for_input(row)
        if questions is None:
            raise PublicationError(409, "This listing is not waiting for your answers.")
        if (not isinstance(answers, dict) or set(answers) != set(questions)
                or any(not isinstance(value, str) or not value.strip() or len(value) > _MAX_ANSWER
                       for value in answers.values())):
            raise PublicationError(422, "Answer every question, in at most 1000 characters each.")
        facts = {**listing_facts(home, campaign_id), **{key: value.strip() for key, value in answers.items()}}
        _save_facts(directory, facts)
        reopened = []
        for waiting in conn.execute(_SELECT + " WHERE p.status = 'failed'").fetchall():
            needed = _waiting_for_input(waiting)
            if needed is not None and (waiting["id"] == publication_id or set(needed) <= set(facts)):
                _reopen(conn, waiting, approver)
                reopened.append(waiting["id"])
        records = [_view(_row(conn, item)) for item in reopened]
    queued = [_try_enqueue(home, directory, config, record) for record in records]
    return next(record for record in queued if record["id"] == publication_id)



def _listing_mailbox(draft: dict) -> str:
    return str((draft.get("account") or {}).get("id", "")).strip().lower()


def listing_account(home: Path, campaign_id: str, publication_id: str) -> dict:
    """The sign-in OMA keeps for a directory listing, password included, for the person to see and save."""
    from . import directory_accounts

    directory, _config = _campaign(home, campaign_id)
    if not campaign_data_exists(directory):
        raise PublicationError(404, "Publication not found.")
    with connect_campaign_data(directory) as conn:
        draft = _view(_row(conn, publication_id))
    if draft["kind"] not in SUBMISSION_KINDS or not directory_accounts.supports_account(draft["platform"]):
        raise PublicationError(404, "This listing does not use an account OMA keeps.")
    waiting = draft["status"] == "failed" and (draft.get("result") or {}).get("next_step") == "account_password"
    # A password the directory just refused is not one to save: the person enters theirs, or asks for a reset.
    found = None if waiting else directory_accounts.account(home, draft["platform"], _listing_mailbox(draft))
    return {"publication_id": publication_id, "platform": draft["platform"], "account": found,
            "needs_password": waiting}


def answer_account(home: Path, campaign_id: str, publication_id: str, revision: int, approver: str,
                   password: str | None = None, reset: bool = False) -> dict:
    """Keep the person's password for a directory, or let OMA reset it, then send the listing again."""
    from . import directory_accounts, directory_ledger

    directory, config = _campaign(home, campaign_id)
    if not isinstance(approver, str) or not 0 < len(approver) <= 128 or not approver.isprintable() or not approver.strip():
        raise PublicationError(422, "A valid approver is required.")
    if type(reset) is not bool:
        raise PublicationError(422, "Enter the password, or choose a reset.")
    if not campaign_data_exists(directory):
        raise PublicationError(404, "Publication not found.")
    _publisher(home, config)
    with connect_campaign_data(directory, write=True) as conn:
        row = _row(conn, publication_id)
        _check_revision(row, revision)
        result = json.loads(row["result"]) if row["result"] else None
        if row["status"] != "failed" or not isinstance(result, dict) or result.get("next_step") != "account_password":
            raise PublicationError(409, "This listing is not waiting for an account password.")
        draft = _view(row)
        try:
            directory_accounts.save_password(home, draft["platform"], _listing_mailbox(draft), password, reset=reset)
        except ValueError as exc:
            raise PublicationError(422, str(exc)) from None
        directory_ledger.release_blocked(home, publication_id)
        _reopen(conn, row, approver)
        record = _view(_row(conn, publication_id))
    return _try_enqueue(home, directory, config, record)

def _clear_person_step(conn: sqlite3.Connection, publication_id: str) -> None:
    if "person_step" in {entry[1] for entry in conn.execute("PRAGMA table_info(publications)")}:
        conn.execute("UPDATE publications SET person_step = NULL WHERE id = ?", (publication_id,))


def _owned_claim(conn: sqlite3.Connection, publication_id: str, revision: int, token: object) -> sqlite3.Row:
    row = _row(conn, publication_id)
    _check_revision(row, revision)
    if (not isinstance(token, str) or not _ID.fullmatch(token) or row["status"] != "publishing"
            or not compare_digest(row["claim_token"] or "", token)):
        raise PublicationError(409, "The publisher does not own this claim.")
    return row


def _keep_tab_open(home: Path, campaign_id: str, step: dict) -> bool:
    from .directory_live import keep_open

    return keep_open(home, campaign_id, step)


def ask_person(home: Path, campaign_id: str, agent_id: str, publication_id: str, revision: int, token: str,
               url: str, reason: str, *, wait: float = PERSON_WAIT_SECONDS, sleep=time.sleep) -> dict:
    """Ask a person to do one step (a CAPTCHA) in the publisher's open browser tab, and wait for them.

    The tab stays open while this run waits. Approvals shows it live; the person works in it and presses
    Done. Returns ``done`` once they have, or ``waiting`` after ``wait`` seconds so the publisher can ask again.
    """
    directory, config = _campaign(home, campaign_id)
    if agent_id != _publisher(home, config)[0]:
        raise PublicationError(403, "Only the campaign publisher can ask for a person's step.")
    parts = urlsplit(url) if isinstance(url, str) else None
    if not parts or parts.scheme not in ("http", "https") or not parts.hostname or parts.username or parts.password:
        raise PublicationError(422, "Give the http(s) address of the page the person should work on.")
    if not isinstance(reason, str) or not reason.strip() or len(reason) > 300 or not reason.isprintable():
        raise PublicationError(422, "Say what the person should do, in at most 300 characters.")
    with connect_campaign_data(directory, write=True) as conn:
        row = _owned_claim(conn, publication_id, revision, token)
        step = _person_step(row)
        if step and step.get("done_at"):
            _clear_person_step(conn, publication_id)
            return {"status": "done", "done_by": step.get("done_by")}
        if not step or step.get("url") != url:
            step = {"kind": "captcha", "url": url, "reason": reason.strip(), "asked_at": _now()}
            conn.execute("UPDATE publications SET person_step = ?, updated_at = ? WHERE id = ?",
                         (json.dumps(step), _now(), publication_id))
    deadline = time.monotonic() + max(0.0, wait)
    while True:
        with connect_campaign_data(directory, write=True) as conn:
            row = _owned_claim(conn, publication_id, revision, token)
            step = _person_step(row)
            if step and step.get("done_at"):
                _clear_person_step(conn, publication_id)
                return {"status": "done", "done_by": step.get("done_by")}
        if time.monotonic() >= deadline:
            return {"status": "waiting", "asked_at": step["asked_at"] if step else None,
                    "message": "Nobody has finished the step yet. Keep the tab open and run person-step again."}
        if step and not _keep_tab_open(home, campaign_id, step):
            # The browser closed the tab: the person has nothing to work in. Open the page again, fill it,
            # and ask again; never wait on a tab that is gone.
            with connect_campaign_data(directory, write=True) as conn:
                _owned_claim(conn, publication_id, revision, token)
                _clear_person_step(conn, publication_id)
            return {"status": "tab_closed", "message": "The browser closed this tab. Open the page again, fill "
                    "the form again from the approved copy, and run person-step again."}
        sleep(2)


def finish_person_step(home: Path, campaign_id: str, publication_id: str, revision: int, approver: str) -> dict:
    """A person says the step in the publisher's tab is done; the waiting publisher carries on."""
    directory, _config = _campaign(home, campaign_id)
    if not isinstance(approver, str) or not 0 < len(approver) <= 128 or not approver.isprintable() or not approver.strip():
        raise PublicationError(422, "A valid approver is required.")
    if not campaign_data_exists(directory):
        raise PublicationError(404, "Publication not found.")
    with connect_campaign_data(directory, write=True) as conn:
        row = _row(conn, publication_id)
        _check_revision(row, revision)
        step = _person_step(row)
        if row["status"] != "publishing" or not step or step.get("done_at"):
            raise PublicationError(409, "This listing is not waiting for you in the browser.")
        step = {**step, "done_at": _now(), "done_by": approver}
        conn.execute("UPDATE publications SET person_step = ?, updated_at = ? WHERE id = ?",
                     (json.dumps(step), _now(), publication_id))
        return _view(_row(conn, publication_id))


def active_person_step(home: Path, campaign_id: str, publication_id: str) -> dict | None:
    """The open step a person may work on in the publisher's browser, read-only."""
    directory, _config = _campaign(home, campaign_id)
    with connect_campaign_data(directory) as conn:
        row = _row(conn, publication_id) if conn else None
        step = _person_step(row) if row is not None and row["status"] == "publishing" else None
        return None if not step or step.get("done_at") else step


def _input() -> dict:
    payload = sys.stdin.buffer.read(_MAX_DRAFT_BYTES + 1)
    if len(payload) > _MAX_DRAFT_BYTES:
        raise PublicationError(422, "Publication input is too large.")
    if not payload.strip():
        raise PublicationError(422, "Pass the JSON input on standard input.")
    return json.loads(payload)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    save = commands.add_parser("save", help="Submit a draft (JSON on stdin)",
        epilog="scheduled_at is required: the exact time the publication should go live, as an ISO-8601 timestamp with "
               "an explicit UTC offset; the current time for a reply or anything urgent. It is shown on the campaign "
               "calendar and OMA holds delivery until then. "
               "Choose one connected destination as account per save. Without an account, OMA saves a draft. "
               "To publish to more than one account, submit a separate publication for each. Replies also require a target. "
               "A pull request is kind pull-request on platform github: account {id: owner/repo}, target {id: base "
               "branch, url: the repository page}, content.title the pull request title and content.text its "
               "description with the exact change. OMA opens it only after approval.")
    save.add_argument("--id")
    save.add_argument("--revision", type=int)
    commands.add_parser("show", help="Read a saved publication or draft by ID").add_argument("id")
    calendar = commands.add_parser("calendar", help="List this campaign's publications by release time, from now")
    calendar.add_argument("--days", type=int, default=14, choices=range(1, 63), metavar="1-62",
                          help="How many days ahead to read (default 14)")
    facts = commands.add_parser("facts", help="Read the answers saved for listing forms")
    facts.add_argument("--save", action="store_true",
                       help="Save answers you worked out, as {\"<question>\": \"<answer>\"} on stdin, and queue "
                            "again the listings waiting on them")
    for name, help_text in (("claim", "Claim an approved revision (publisher only)"),
                            ("finish", "Record {claim_token, result} on stdin (publisher only)"),
                            ("retry", "Wait for a platform limit: {claim_token, retry_at, reason} on stdin (publisher only)"),
                            ("person-step", "Ask a person to solve a CAPTCHA in the open browser tab and wait: "
                                            "{claim_token, url, reason} on stdin (publisher only)")):
        sub = commands.add_parser(name, help=help_text)
        sub.add_argument("id")
        sub.add_argument("revision", type=int)
    args = parser.parse_args(argv)
    try:
        scope = _agent_campaign()
        if args.command in ("save", "show"):
            result = (save_publication(*scope, _input(), publication_id=args.id, revision=args.revision)
                      if args.command == "save" else get_publication(*scope, args.id))
            result = _with_approval_link(*scope[:2], result)
        elif args.command == "calendar":
            start = datetime.fromisoformat(_now())
            result = calendar_publications(scope[0], start.isoformat(), (start + timedelta(days=args.days)).isoformat(),
                                           campaign_id=scope[1])
        elif args.command == "facts":
            result = (remember_facts(scope[0], scope[1], _input()) if args.save
                      else {"facts": listing_facts(scope[0], scope[1])})
        elif args.command == "claim":
            result = claim_publication(*scope, args.id, args.revision)
        elif args.command == "person-step":
            data = _input()
            if not isinstance(data, dict) or set(data) != {"claim_token", "url", "reason"}:
                raise PublicationError(422, "Supply {claim_token, url, reason} on stdin.")
            result = ask_person(*scope, args.id, args.revision, data["claim_token"], data["url"], data["reason"])
        elif args.command == "retry":
            data = _input()
            if not isinstance(data, dict) or set(data) != {"claim_token", "retry_at", "reason"}:
                raise PublicationError(422, "Supply {claim_token, retry_at, reason} on stdin.")
            result = retry_publication(*scope, args.id, args.revision, data["claim_token"], data["retry_at"],
                                       data["reason"])
        else:
            data = _input()
            if not isinstance(data, dict) or set(data) != {"claim_token", "result"}:
                raise PublicationError(422, "Supply {claim_token, result} on stdin.")
            result = finish_publication(*scope, args.id, args.revision, data["claim_token"], data["result"])
        print(json.dumps(result))
        return 0
    except (ValueError, OSError, sqlite3.Error) as exc:
        print(f"OMA publications: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
