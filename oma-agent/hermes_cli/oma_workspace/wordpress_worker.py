"""Workspace-owned executor for approved, publisher-claimed managed CMS deliveries."""

from contextlib import nullcontext
from dataclasses import dataclass
from hashlib import sha256
import json
import logging
from pathlib import Path
import sqlite3
from threading import Event, Thread

from gateway.status import _release_file_lock, _try_acquire_file_lock
from hermes_cli.oma_campaigns import publications as records
from hermes_cli.oma_campaigns.source import DEFAULT_CAMPAIGN_MODE
from hermes_cli.oma_campaigns.storage import connect_campaign_data
from hermes_cli.oma_workspace.ghost_connector import GhostError, GhostPosts
from hermes_cli.oma_workspace.integration_bindings import resolve_ghost, resolve_wordpress
from hermes_cli.oma_workspace.wordpress_connector import WordPressError, WordPressPosts
from hermes_cli.oma_workspace.wordpress_journal import (
    draft_hash, human_approval_matches, open_journal, policy_matches, private_directory,
)

_LOG = logging.getLogger(__name__)
_POLL_SECONDS = 2
_VERIFY_CREATE = "{platform} draft creation could not be confirmed. Verify the site manually; no second draft was sent."
_VERIFY_POST = "{platform} delivery could not be verified. Check the recorded post on the original deployment; no write was retried."
_BLOCKED = "The workspace could not authorize or connect to this managed publication delivery. Check the campaign task and connection."


@dataclass(frozen=True)
class Request:
    home: Path
    directory: Path
    publication: str
    revision: int
    run_id: int

    @property
    def key(self) -> tuple[str, str, int]:
        return self.directory.name, self.publication, self.revision


def _authorize(job: Request, journal: sqlite3.Connection, expected: sqlite3.Row | None = None) -> tuple[sqlite3.Row, dict]:
    directory, config = records._campaign(job.home, job.directory.name)
    publisher, board = records._publisher(job.home, config)
    with connect_campaign_data(directory) as conn:
        if conn is None:
            raise records.PublicationError(409, _BLOCKED)
        row = records._row(conn, job.publication)
        records._check_revision(row, job.revision)
        queued = conn.execute("SELECT 1 FROM wordpress_publication_queue WHERE publication_id = ? AND revision = ? "
                              "AND run_id = ?", (job.publication, job.revision, job.run_id)).fetchone()
    claim = row["claim_token"]
    if (not queued or row["status"] != "publishing" or not isinstance(claim, str) or not records._ID.fullmatch(claim)
            or (expected is not None and any(row[k] != expected[k] for k in ("claim_token", "draft", "approved_by", "task_id")))):
        raise records.PublicationError(409, _BLOCKED)
    records._validate_publish_authority(config, row)
    draft = json.loads(row["draft"])
    if not records._managed_platform(draft) or not draft.get("destination"):
        raise records.PublicationError(409, _BLOCKED)
    records._check_managed_destination(config, draft)
    automatic = not row["approved_by"] and config.get("mode", DEFAULT_CAMPAIGN_MODE) == "yolo"
    if not policy_matches(journal, job.directory.name, draft["destination"], draft.get("destination_revision"), automatic=automatic):
        raise records.PublicationError(409, _BLOCKED)
    if not automatic:
        if not human_approval_matches(journal, job.key, draft_hash(row["draft"]), row["approved_by"]):
            raise records.PublicationError(409, _BLOCKED)
    if records._active_publisher_task(job.home, board, publisher, row) != job.run_id:
        raise records.PublicationError(409, _BLOCKED)
    # Even an automatically approved row must represent the narrow, authored post shape.
    authored = {key: draft[key] for key in ("platform", "kind", "content")}
    if records._prepare_draft(config, authored)[0] != row["draft"]:
        raise records.PublicationError(409, _BLOCKED)
    return row, draft


def _save_outcome(job: Request, status: str, result: dict, expected: sqlite3.Row | None = None) -> None:
    with connect_campaign_data(job.directory, write=True) as conn:
        row = records._row(conn, job.publication)
        if (row["status"] != "publishing" or row["revision"] != job.revision or
                (expected is not None and any(row[k] != expected[k] for k in ("claim_token", "draft")))):
            return
        removed = conn.execute("DELETE FROM wordpress_publication_queue WHERE publication_id = ? AND revision = ? "
                               "AND run_id = ?", (job.publication, job.revision, job.run_id))
        if removed.rowcount:
            settled = sha256(row["claim_token"].encode()).hexdigest() if status == "published" else row["claim_token"]
            conn.execute("UPDATE publications SET status = ?, claim_token = ?, result = ?, updated_at = ? WHERE id = ?",
                         (status, settled, json.dumps(result), records._now(), job.publication))


def _record_post(journal: sqlite3.Connection, job: Request, stage: str, post_id: int | str, receipt: dict | None = None) -> None:
    # Keep Ghost's opaque IDs as text even when every character happens to be a digit.
    stored_id = "ghost:" + post_id if isinstance(post_id, str) else post_id
    with journal:
        journal.execute("UPDATE operations SET stage = ?, post_id = ?, receipt = ? WHERE campaign = ? AND publication = ? "
                        "AND revision = ?", (stage, stored_id, json.dumps(receipt) if receipt else None, *job.key))


def _post_id(operation: sqlite3.Row) -> int | str | None:
    value = operation["post_id"]
    return value.removeprefix("ghost:") if isinstance(value, str) else value


def _operation(journal: sqlite3.Connection, job: Request) -> sqlite3.Row | None:
    return journal.execute("SELECT * FROM operations WHERE campaign = ? AND publication = ?", job.key[:2]).fetchone()


def _deliver(job: Request, journal: sqlite3.Connection, edit_lock) -> None:
    operation = _operation(journal, job)
    label = "Publication"
    try:
        row, draft = _authorize(job, journal)
        platform = draft["destination"]["app_id"]
        label = records.MANAGED_PUBLISHERS[platform]
        digest = draft_hash(row["draft"])
        if operation and (operation["revision"] != job.revision or operation["draft_hash"] != digest):
            raise ValueError
        if operation and operation["stage"] == "verified":
            _save_outcome(job, "published", json.loads(operation["receipt"]), row)
            return
        if operation and operation["stage"] == "creating":
            raise ValueError
        resolve, posts = {"wordpress": (resolve_wordpress, WordPressPosts), "ghost": (resolve_ghost, GhostPosts)}[platform]
        target = resolve(job.home, draft["destination"])
        if operation and operation["url"] != target["url"]:
            raise ValueError
        with posts(**target) as client:
            _deliver_to_site(job, journal, edit_lock, row, draft, client, target["url"], operation, resolve)
    except records.PublicationError as exc:
        moved = str(exc) if isinstance(exc, records.PublicationDestinationChanged) else None
        _stop_delivery(job, journal, label, moved=moved)
    except (ConnectionError, ValueError):
        _stop_delivery(job, journal, label)


def _stop_delivery(job: Request, journal: sqlite3.Connection, label: str, *, moved: str | None = None) -> None:
    stored = _operation(journal, job)
    if stored:
        message = _VERIFY_CREATE if stored["stage"] == "creating" else _VERIFY_POST
        result = {"error": message.format(platform=label)}
        if (post_id := _post_id(stored)) is not None:
            result["remote_post_id"] = str(post_id)
    else:
        result = {"error": moved or _BLOCKED}
    _save_outcome(job, "failed" if moved and not stored else "publishing", result)


def _deliver_to_site(job, journal, edit_lock, row, draft, client, url, operation, resolve) -> None:
    content = draft["content"]
    title, body = content["title"], content["text"]
    if operation is None:
        with edit_lock:
            _authorize(job, journal, row)
            with journal:
                journal.execute("INSERT INTO operations (campaign, publication, revision, draft_hash, stage, url) "
                                "VALUES (?, ?, ?, ?, 'creating', ?)", (*job.key, draft_hash(row["draft"]), url))
            post_id = client.create_draft(title, body)
            _record_post(journal, job, "draft", post_id)
        stage = "draft"
    else:
        post_id, stage = _post_id(operation), operation["stage"]
    status, link = client.read(post_id, title, body)
    if stage == "draft" and status == "draft":
        with edit_lock:
            if resolve(job.home, draft["destination"])["url"] != url:
                raise ValueError
            _authorize(job, journal, row)
            _record_post(journal, job, "publishing", post_id)
            try:
                client.publish(post_id)
            except (WordPressError, GhostError):
                # The write may have landed. Reconcile the durable ID by read only.
                pass
        status, link = client.read(post_id, title, body)
    if status != "publish" or link is None:
        raise ValueError
    receipt = {"provider_id": str(post_id), "url": link, "published_at": records._now()}
    _record_post(journal, job, "verified", post_id, receipt)
    _save_outcome(job, "published", receipt, row)


def _scan(directory: Path, home: Path) -> list[Request]:
    if directory.is_symlink() or not directory.is_dir() or directory.name.startswith("."):
        return []
    with connect_campaign_data(directory) as conn:
        if not conn or not conn.execute("SELECT 1 FROM sqlite_schema WHERE name = 'wordpress_publication_queue'").fetchone():
            return []
        return [Request(home, directory, *row) for row in conn.execute(
            "SELECT publication_id, revision, run_id FROM wordpress_publication_queue ORDER BY rowid LIMIT 16")]


def run_wordpress_delivery_pass(root: Path, *, stop: Event | None = None, edit_lock=None) -> None:
    """Drain one bounded batch per campaign; root is the workspace's <Hermes home>/oma."""
    home = root.parent
    campaigns = records._campaigns_dir(home)
    if not campaigns.is_dir():
        return
    try:
        private = private_directory(home)
    except ConnectionError:
        return  # feature not configured for this workspace
    # Serialize remote mutations across threads/processes. The OS releases the lock on crash;
    # the private journal survives and prohibits a second create or publish on recovery.
    with (private / "wordpress-worker.lock").open("a+") as handle:
        if not _try_acquire_file_lock(handle):
            return
        try:
            for directory in sorted(campaigns.iterdir()):
                if stop and stop.is_set():
                    return
                try:
                    jobs = _scan(directory, home)
                    if not jobs:
                        continue
                    with open_journal(private) as journal:
                        for job in jobs:
                            if stop and stop.is_set():
                                return
                            _deliver(job, journal, edit_lock if edit_lock is not None else nullcontext())
                except (OSError, sqlite3.Error, ValueError):
                    _LOG.warning("A managed publication delivery could not access its workspace state.")
        finally:
            _release_file_lock(handle)


class WordPressWorker:
    def __init__(self, root: Path, edit_lock=None):
        self._stop = Event()
        self._thread = Thread(target=self._loop, args=(root, edit_lock), name="oma-wordpress-worker", daemon=True)
        self._thread.start()

    def _loop(self, root: Path, edit_lock) -> None:
        while not self._stop.is_set():
            try:
                run_wordpress_delivery_pass(root, stop=self._stop, edit_lock=edit_lock)
            except (OSError, ValueError, RuntimeError):
                _LOG.warning("The managed publication worker could not read its workspace.")
            self._stop.wait(_POLL_SECONDS)

    def stop(self) -> None:
        """Stop accepting new work and join after the current network operation is recorded."""
        self._stop.set()
        self._thread.join()


def start_wordpress_worker(root: Path, *, edit_lock=None) -> WordPressWorker:
    """Start from trusted workspace lifespan only; stop outside its config-edit lock."""
    return WordPressWorker(root.resolve(), edit_lock)
