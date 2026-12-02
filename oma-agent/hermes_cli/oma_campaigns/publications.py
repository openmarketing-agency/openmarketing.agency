"""Campaign publication records and the publisher's Kanban handoff (no provider calls)."""

import argparse
from contextlib import ExitStack, closing
from datetime import UTC, datetime
from hashlib import sha256
from hmac import compare_digest
import json
import logging
import os
from pathlib import Path
import re
import sqlite3
import sys
from urllib.parse import urlsplit
from uuid import uuid4

from agent.runtime_scope import bind_profile_scope
from hermes_constants import get_hermes_home
from hermes_cli import kanban_db
from hermes_cli.kanban_db_connect import connect_closing, write_txn
from hermes_cli.oma_campaigns.connection_state import MANAGED_PUBLISHERS, PUBLICATION_BINDING_REVISIONS, saved_bindings, selected_ids
from hermes_cli.oma_campaigns.install import _campaign_config_path, _campaigns_dir, _status
from hermes_cli.oma_campaigns.integrations import canonical_integration_id
from hermes_cli.oma_campaigns.schema import validate_record
from hermes_cli.oma_campaigns.source import (
    DEFAULT_CAMPAIGN_MODE, PUBLICATION_APPROVAL_GUIDANCE, PUBLICATION_DELIVERY_GUIDANCE, campaign_role_id, read_mapping,
)
from hermes_cli.oma_campaigns.storage import campaign_data_exists, connect_campaign_data
from hermes_cli.sqlite_safe_read import connect_tracked

_ID = re.compile(r"[a-f0-9]{32}")
_OFFSET_TIMESTAMP = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2}(?:\.[0-9]{1,6})?)?(?:Z|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9])")
_MAX_DRAFT_BYTES = 96 * 1024
_SELECT = """SELECT p.*, r.draft FROM publications p JOIN publication_revisions r
    ON r.publication_id = p.id AND r.revision = p.revision"""
_LOG = logging.getLogger(__name__)


class PublicationError(ValueError):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


class PublicationDestinationChanged(PublicationError):
    def __init__(self, platform: str):
        super().__init__(409, f"The managed {MANAGED_PUBLISHERS[platform]} destination changed. Save and approve a new revision.")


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


def _view(row: sqlite3.Row) -> dict:
    approval = {"revision": row["revision"], "by": row["approved_by"], "at": row["approved_at"],
                "source": "human" if row["approved_by"] else "automatic"}
    draft = json.loads(row["draft"])
    result = json.loads(row["result"]) if row["result"] else None
    return {
        **draft,
        **{k: row[k] for k in ("id", "revision", "status", "task_id", "created_at", "updated_at")},
        "scheduled_at": _schedule(row),
        "schedule_version": _schedule_version(row),
        "approval": approval if row["approved_at"] else None,
        "result": result,
        **({"schedule_editable": True} if row["status"] == "pending_approval" else {}),
        **({"needs_verification": True} if draft.get("destination") and row["status"] == "publishing" and result else {}),
    }


def list_publications(home: Path, campaign_id: str, *, before: int | None = None, limit: int = 30) -> dict:
    if type(limit) is not int or not 1 <= limit <= 50 or (
        before is not None and (type(before) is not int or not 0 < before < 2**53)
    ):
        raise PublicationError(422, "Invalid publications page.")
    directory, config = _campaign(home, campaign_id)
    with connect_campaign_data(directory) as conn:
        rows = conn.execute(
            _SELECT + " WHERE p.status != 'draft' AND (? IS NULL OR p.seq < ?) ORDER BY p.seq DESC LIMIT ?",
            (before, before, limit + 1),
        ).fetchall() if conn else []
    publications = [_view(row) for row in rows[:limit]]
    mode = config.get("mode", DEFAULT_CAMPAIGN_MODE)
    relevant = [item["task_id"] for item in publications if item["task_id"] and (
        item["status"] == "publishing" or (item["status"] == "approved" and item["scheduled_at"]))]
    board = config.get("kanban_board")
    states = _publication_task_states(home, board, relevant) if relevant and board else None
    for item in publications:
        state, hold = (states or {}).get(item["task_id"], (None, False))
        held = item["status"] == "approved" and bool(item["scheduled_at"] and hold and state == "scheduled")
        future_hold = held and _waiting(item["scheduled_at"])
        if held:
            item["schedule_editable"] = True
        if future_hold:
            item["scheduled_hold"] = True
        if future_hold and (mode == "yolo" or item["approval"]["source"] == "human"):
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


def _draft_json(draft: dict) -> str:
    validate_record("publication", draft, "Draft")
    payload = json.dumps(draft, ensure_ascii=False, sort_keys=True)
    if "\x00" in payload or "\\u0000" in payload or len(payload.encode()) > _MAX_DRAFT_BYTES:
        raise PublicationError(422, "The publication is too large or contains invalid text.")
    return payload


def _managed_platform(draft: dict) -> str | None:
    platform = canonical_integration_id(draft.get("platform", ""))
    return platform if platform in MANAGED_PUBLISHERS else None


def _managed_binding(config: dict, platform: str) -> dict | None:
    binding = saved_bindings(config).get(platform)
    if not binding or binding["source"] != "oma-managed" or platform not in selected_ids(config):
        return None
    if binding["app_id"] != platform:
        raise PublicationError(409, f"Choose a managed {MANAGED_PUBLISHERS[platform]} deployment for this campaign.")
    return binding


def _prepare_draft(config: dict, draft: dict) -> tuple[str, bool]:
    payload = _draft_json(draft)
    if platform := _managed_platform(draft):
        label = MANAGED_PUBLISHERS[platform]
        if binding := _managed_binding(config, platform):
            content = draft["content"]
            if (draft["kind"] != "post" or "title" not in content or not content["text"].strip()
                    or content.get("media") or "account" in draft):
                raise PublicationError(422, f"Managed {label} requires a new post with content.title and content.text, without an account or media.")
            if platform == "ghost" and ("target" in draft or content["title"].strip() != content["title"]):
                raise PublicationError(422, "Managed Ghost requires a trimmed title and a new post without a reply target.")
            captured = {**draft, "platform": platform, "destination": binding, "account": {"id": binding["deployment_id"]}}
            if edit := config.get(PUBLICATION_BINDING_REVISIONS[platform]):
                captured["destination_revision"] = edit
            return json.dumps(captured, ensure_ascii=False, sort_keys=True), True
        if "title" in draft["content"] and "account" not in draft:
            raise PublicationError(409, f"Connect the campaign to a managed {label} deployment before submitting this post.")
    return payload, "platform" in draft and "account" in draft and (draft["kind"] == "post" or "target" in draft)


def _destination_matches(config: dict, draft: dict, platform: str) -> bool:
    return draft.get("destination") == _managed_binding(config, platform) and (
        not draft.get("destination") or draft.get("destination_revision") == config.get(PUBLICATION_BINDING_REVISIONS[platform])
    )


def _check_managed_destination(config: dict, draft: dict) -> None:
    platform = _managed_platform(draft)
    if platform and not _destination_matches(config, draft, platform):
        raise PublicationDestinationChanged(platform)


def _agent_campaign() -> tuple[Path, str, str]:
    profile = get_hermes_home().resolve()
    if profile.parent.name != "profiles" or "__" not in profile.name:
        raise PublicationError(403, "Run this command from a campaign agent profile.")
    return profile.parent.parent, profile.name.split("__", 1)[0], profile.name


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
    if isinstance(draft, dict) and "scheduled_at" in draft:
        scheduled_at = _canonical_schedule(draft["scheduled_at"])
        # Timing is mutable metadata, never part of the approved content/destination bytes.
        draft = {key: value for key, value in draft.items() if key != "scheduled_at"}
    payload, ready = _prepare_draft(config, draft)
    yolo = config.get("mode", DEFAULT_CAMPAIGN_MODE) == "yolo"
    item_id = publication_id if publication_id is not None else uuid4().hex
    at = _now()
    with connect_campaign_data(directory, write=True) as conn:
        row = _row(conn, item_id) if publication_id is not None else None
        if row is not None:
            _check_revision(row, revision)
            previous = json.loads(row["draft"])
            platform = _managed_platform(previous)
            can_retarget = (platform and previous.get("destination") and not _destination_matches(config, previous, platform)
                            and (row["status"] == "approved" or (row["status"] == "failed"
                                 and json.loads(row["result"] or "{}").get("error") == str(PublicationDestinationChanged(platform)))))
            if row["status"] not in ("draft", "pending_approval") and not can_retarget:
                raise PublicationError(409, "Only drafts and publications awaiting approval can be edited.")
        automatic = ready and yolo
        status = ("approved" if automatic else "pending_approval") if ready else "draft"
        if automatic:
            _publisher(home, config)
        if row is None:
            revision = 1
            conn.execute("INSERT INTO publications (id, revision, status, created_at, updated_at, approved_at) "
                         "VALUES (?, 1, ?, ?, ?, ?)",
                         (item_id, status, at, at, at if automatic else None))
        else:
            revision = row["revision"] + 1
            conn.execute("UPDATE publications SET revision = ?, status = ?, updated_at = ?, approved_at = ?, "
                         "approved_by = NULL, task_id = NULL, claim_token = NULL, result = NULL WHERE id = ?",
                         (revision, status, at, at if automatic else None, item_id))
        conn.execute("UPDATE publications SET scheduled_at = ?, schedule_version = ? WHERE id = ?",
                     (scheduled_at, int(scheduled_at is not None), item_id))
        conn.execute("INSERT INTO publication_revisions VALUES (?, ?, ?)", (item_id, revision, payload))
        record = _view(_row(conn, item_id))
    return _try_enqueue(home, directory, config, record) if automatic else record


def approve_publication(home: Path, campaign_id: str, publication_id: str, revision: int, approver: str,
                        *, schedule_version: int | None = None, post_now: bool = False,
                        require_pending: bool = False) -> dict:
    directory, config = _campaign(home, campaign_id)
    if config.get("mode", DEFAULT_CAMPAIGN_MODE) not in ("approve", "control"):
        raise PublicationError(409, "This campaign does not use manual publication approval.")
    if not isinstance(approver, str) or not 0 < len(approver) <= 128 or not approver.isprintable() or not approver.strip():
        raise PublicationError(422, "A valid approver is required.")
    if not campaign_data_exists(directory):
        raise PublicationError(404, "Publication not found.")
    with connect_campaign_data(directory, write=True) as conn:
        row = _row(conn, publication_id)
        _check_revision(row, revision)
        if row["status"] == "draft":
            raise PublicationError(409, "Set the publication's exact destination before approving it.")
        _check_schedule_version(row, schedule_version, allow_legacy=not post_now)
        if (post_now or require_pending) and row["status"] != "pending_approval":
            raise PublicationError(409, "This publication is no longer awaiting approval.")
        if row["status"] == "pending_approval" or (row["status"] == "approved" and row["approved_by"] is None):
            draft = json.loads(row["draft"])
            _check_managed_destination(config, draft)
            _publisher(home, config)
            if draft.get("destination"):
                from hermes_cli.oma_workspace.wordpress_journal import record_human_approval

                record_human_approval(home, campaign_id, publication_id, revision, row["draft"], approver)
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
        if status not in ("approved", "pending_approval") or row["status"] != status:
            raise PublicationError(409, "This publication is no longer awaiting approval or held for release.")
        if status == "approved":
            if not row["task_id"] or not _schedule(row):
                raise PublicationError(409, "This publication no longer has a release hold.")
            _check_managed_destination(config, json.loads(row["draft"]))
            if scheduled_at is None and config.get("mode", DEFAULT_CAMPAIGN_MODE) != "yolo" and not row["approved_by"]:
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


def _task_body(publication_id: str, revision: int, *, managed: str | None) -> str:
    command = "hermes --run-module hermes_cli.oma_campaigns.publications"
    intro = f"Publication ID: {publication_id}; revision: {revision}. {PUBLICATION_APPROVAL_GUIDANCE} "
    if managed:
        return (f"{intro}Queue this exact managed {MANAGED_PUBLISHERS[managed]} post with `{command} deliver {publication_id} {revision}`. "
                f"No URL or credentials are needed. Check `{command} show {publication_id}` for the verified receipt "
                "before completing the task. If it reports a blocker or needs verification, report it; do not publish elsewhere.")
    return (f"{intro}Claim the saved revision with `{command} claim {publication_id} {revision}`. "
            f"{PUBLICATION_DELIVERY_GUIDANCE} Before completing this task, run `{command} finish {publication_id} {revision}`. "
            "Pass JSON on stdin with `claim_token` from claim and `result` containing the verified `provider_id` "
            "and optional `url`, or `error` for a definitive blocker or rejection. "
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
                or (config.get("mode", DEFAULT_CAMPAIGN_MODE) != "yolo" and not row["approved_by"])):
            return _view(row)
        draft = json.loads(row["draft"])
        _check_managed_destination(config, draft)
        publisher, board = _publisher(home, config)
        with bind_profile_scope(home, hydrate_secrets=False), connect_closing(board=board) as board_conn:
            task_id = kanban_db.create_task(
                board_conn, board=board, assignee=publisher, created_by="oma-publications",
                title=f"Publish publication {publication_id}",
                body=_task_body(publication_id, revision, managed=_managed_platform(draft) if draft.get("destination") else None),
                idempotency_key=f"oma-publication:{publication_id}:{revision}",
                publication_hold=_waiting(_schedule(row)),
            )
        conn.execute("UPDATE publications SET task_id = ?, updated_at = ? WHERE id = ?", (task_id, _now(), publication_id))
        return _view(_row(conn, publication_id))


def _validate_publish_authority(config: dict, row: sqlite3.Row) -> None:
    mode = config.get("mode", DEFAULT_CAMPAIGN_MODE)
    if (config.get("lifecycle_state", "resumed") != "resumed" or not row["task_id"] or not row["approved_at"]
            or _waiting(_schedule(row))
            or (mode in ("approve", "control") and not row["approved_by"])):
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


def queue_managed_delivery(home: Path, campaign_id: str, agent_id: str, publication_id: str, revision: int,
                             *, task_id: str | None = None, run_id: str | None = None) -> dict:
    directory, config = _campaign(home, campaign_id)
    publisher, board = _publisher(home, config)
    if agent_id != publisher:
        raise PublicationError(403, "Only the campaign publisher can queue managed delivery.")
    with connect_campaign_data(directory, write=True) as conn:
        row = _row(conn, publication_id)
        _check_revision(row, revision)
        draft = json.loads(row["draft"])
        if not _managed_platform(draft) or not draft.get("destination"):
            raise PublicationError(409, "This revision does not use a managed publishing connector.")
        if row["status"] == "published":
            return _view(row)
        _validate_publish_authority(config, row)
        _check_managed_destination(config, draft)
        active_run = _active_publisher_task(home, board, publisher, row)
        if task_id is not None and (task_id != row["task_id"] or run_id != str(active_run)):
            raise PublicationError(409, "This Kanban run no longer owns publication delivery.")
        if row["status"] == "approved":
            _claim(conn, row)
        elif row["status"] != "publishing" or not row["claim_token"]:
            raise PublicationError(409, "This revision is not available to publish.")
        conn.execute("INSERT INTO wordpress_publication_queue VALUES (?, ?, ?) ON CONFLICT(publication_id) "
                     "DO UPDATE SET run_id = excluded.run_id WHERE revision = excluded.revision",
                     (publication_id, revision, active_run))
        return _view(_row(conn, publication_id))


def claim_publication(home: Path, campaign_id: str, agent_id: str, publication_id: str, revision: int) -> dict:
    directory, config = _campaign(home, campaign_id)
    publisher, board = _publisher(home, config)
    if agent_id != publisher:
        raise PublicationError(403, "Only the campaign publisher can claim publications.")
    with connect_campaign_data(directory, write=True) as conn:
        row = _row(conn, publication_id)
        _check_revision(row, revision)
        _validate_publish_authority(config, row)
        draft = json.loads(row["draft"])
        _check_managed_destination(config, draft)
        if draft.get("destination"):
            raise PublicationError(409, "Queue managed delivery with the deliver command.")
        if row["status"] != "approved":
            raise PublicationError(409, "This revision is not available to publish.")
        if _schedule_version(row):
            _active_publisher_task(home, board, publisher, row)
        token = _claim(conn, row)
        return {**_view(_row(conn, publication_id)), "claim_token": token}


def linked_publication_task(directory: Path, task_id: str, *, require_human: bool = False,
                            require_unclaimed: bool = False) -> bool:
    """Do not run a delivery card before the approved revision has linked it."""
    try:
        with connect_campaign_data(directory) as conn:
            row = conn.execute("SELECT * FROM publications WHERE task_id = ? AND approved_at IS NOT NULL",
                               (task_id,)).fetchone() if conn else None
            return bool(row and (not require_human or row["approved_by"])
                        and (not require_unclaimed or row["status"] == "approved") and not _waiting(_schedule(row)))
    except (OSError, ValueError, sqlite3.Error):
        return False


def finish_publication(home: Path, campaign_id: str, agent_id: str, publication_id: str, revision: int,
                       token: str, result: dict) -> dict:
    directory, config = _campaign(home, campaign_id)
    if agent_id != _publisher(home, config)[0]:
        raise PublicationError(403, "Only the campaign publisher can record a result.")
    if not isinstance(result, dict) or set(result) not in ({"provider_id"}, {"provider_id", "url"}, {"error"}):
        raise PublicationError(422, "Supply a provider receipt or a definitive error.")
    if any(not isinstance(value, str) or not value.strip() or len(value) > 2048 for value in result.values()):
        raise PublicationError(422, "Invalid publication result.")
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
        if json.loads(row["draft"]).get("destination"):
            raise PublicationError(409, "Only the workspace can record a managed publishing result.")
        if row["status"] in ("published", "failed") and compare_digest(row["claim_token"] or "", receipt_key):
            saved = _view(row)
            if {key: value for key, value in saved["result"].items() if key != "published_at"} != result:
                raise PublicationError(409, "A different result is already recorded for this claim.")
            return saved
        if row["status"] != "publishing" or not compare_digest(row["claim_token"] or "", token):
            raise PublicationError(409, "The publisher does not own this claim.")
        at = _now()
        status = "failed" if "error" in result else "published"
        result = {**result, "published_at": at} if status == "published" else result
        # Keep only the digest on a settled claim so a receipt can be replayed, but the token cannot be read back.
        conn.execute("UPDATE publications SET status = ?, claim_token = ?, result = ?, updated_at = ? WHERE id = ?",
                     (status, receipt_key, json.dumps(result), at, publication_id))
        return _view(_row(conn, publication_id))


def _input() -> dict:
    payload = sys.stdin.buffer.read(_MAX_DRAFT_BYTES + 1)
    if len(payload) > _MAX_DRAFT_BYTES:
        raise PublicationError(422, "Publication input is too large.")
    return json.loads(payload)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    save = commands.add_parser("save", help="Submit a draft (JSON on stdin)",
        epilog="Optionally include scheduled_at as an ISO-8601 timestamp with an explicit UTC offset. "
               "Managed WordPress or Ghost: submit platform=wordpress or platform=ghost, kind=post and content with title and text. "
               "Use plain text for Ghost. "
               "The campaign's managed destination is captured automatically; omit account, target and media.")
    save.add_argument("--id")
    save.add_argument("--revision", type=int)
    commands.add_parser("show", help="Read a saved publication or draft by ID").add_argument("id")
    for name, help_text in (("deliver", "Queue approved managed delivery (publisher only)"),
                            ("claim", "Claim an approved revision (publisher only)"),
                            ("finish", "Record {claim_token, result} on stdin (publisher only)")):
        sub = commands.add_parser(name, help=help_text)
        sub.add_argument("id")
        sub.add_argument("revision", type=int)
    args = parser.parse_args(argv)
    try:
        scope = _agent_campaign()
        if args.command == "save":
            result = save_publication(*scope, _input(), publication_id=args.id, revision=args.revision)
        elif args.command == "show":
            result = get_publication(*scope, args.id)
        elif args.command == "claim":
            result = claim_publication(*scope, args.id, args.revision)
        elif args.command == "deliver":
            result = queue_managed_delivery(*scope, args.id, args.revision, task_id=os.environ.get("HERMES_KANBAN_TASK"),
                                              run_id=os.environ.get("HERMES_KANBAN_RUN_ID"))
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
