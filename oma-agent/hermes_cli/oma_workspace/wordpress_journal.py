"""Workspace-only authorization and remote-operation records for managed publishing."""

from contextlib import closing, contextmanager
from hashlib import sha256
import json
import os
from pathlib import Path
import sqlite3
import stat

_SCHEMA = """
CREATE TABLE IF NOT EXISTS approvals (
    campaign TEXT NOT NULL, publication TEXT NOT NULL, revision INTEGER NOT NULL,
    draft_hash TEXT NOT NULL, approver TEXT NOT NULL,
    PRIMARY KEY (campaign, publication, revision)
);
CREATE TABLE IF NOT EXISTS operations (
    campaign TEXT NOT NULL, publication TEXT NOT NULL, revision INTEGER NOT NULL,
    draft_hash TEXT NOT NULL, stage TEXT NOT NULL, post_id INTEGER, url TEXT, receipt TEXT,
    PRIMARY KEY (campaign, publication, revision)
);
CREATE TABLE IF NOT EXISTS campaign_policy (
    campaign TEXT PRIMARY KEY, binding TEXT, destination_revision TEXT, mode TEXT
);
CREATE TABLE IF NOT EXISTS ghost_policy (
    campaign TEXT PRIMARY KEY, binding TEXT, destination_revision TEXT
);
"""


def private_directory(home: Path) -> Path:
    directory = Path(os.environ.get("OMA_CONNECTOR_PRIVATE_DIR", ""))
    try:
        if not directory.is_absolute() or directory.is_symlink():
            raise ValueError
        directory = directory.resolve(strict=True)
        info = directory.stat()
        if (directory.is_relative_to(home.resolve()) or not stat.S_ISDIR(info.st_mode)
                or info.st_uid != os.geteuid() or info.st_mode & 0o077):
            raise ValueError
    except (OSError, ValueError, RuntimeError):
        raise ConnectionError("The workspace has no protected publication directory.") from None
    return directory


@contextmanager
def open_journal(directory: Path):
    path = directory / "wordpress-publications.sqlite3"
    descriptor = os.open(path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    with os.fdopen(descriptor, "rb") as handle:
        info = os.fstat(handle.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077:
            raise ConnectionError("The publication delivery journal is not private.")
    with closing(sqlite3.connect(path)) as conn:
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA synchronous = FULL")
        conn.executescript(_SCHEMA)
        yield conn


def draft_hash(payload: str) -> str:
    return sha256(payload.encode()).hexdigest()


def record_human_approval(home: Path, campaign: str, publication: str, revision: int, payload: str, approver: str) -> None:
    with open_journal(private_directory(home)) as conn, conn:
        conn.execute("INSERT INTO approvals VALUES (?, ?, ?, ?, ?) ON CONFLICT(campaign, publication, revision) "
                     "DO UPDATE SET draft_hash = excluded.draft_hash, approver = excluded.approver",
                     (campaign, publication, revision, draft_hash(payload), approver))


def human_approval_matches(conn: sqlite3.Connection, key: tuple[str, str, int], digest: str, approver: str) -> bool:
    return conn.execute("SELECT 1 FROM approvals WHERE campaign = ? AND publication = ? AND revision = ? "
                        "AND draft_hash = ? AND approver = ?", (*key, digest, approver)).fetchone() is not None


@contextmanager
def wordpress_binding_transaction(home: Path, campaign: str, binding: dict | None, destination_revision: str | None,
                                  platform: str = "wordpress"):
    """Authorize only a checked connection change whose campaign write succeeds."""
    managed = binding if binding and binding.get("source") == "oma-managed" else None
    if not managed and not os.environ.get("OMA_CONNECTOR_PRIVATE_DIR"):
        yield
        return
    table = {"wordpress": "campaign_policy", "ghost": "ghost_policy"}[platform]
    with open_journal(private_directory(home)) as conn, conn:
        conn.execute(f"INSERT INTO {table} (campaign, binding, destination_revision) VALUES (?, ?, ?) "
                     "ON CONFLICT(campaign) DO UPDATE SET binding = excluded.binding, destination_revision = excluded.destination_revision",
                     (campaign, json.dumps(managed, sort_keys=True) if managed else None, destination_revision))
        yield


def record_wordpress_binding(home: Path, campaign: str, binding: dict | None, destination_revision: str | None,
                             *, platform: str = "wordpress") -> None:
    """Mirror only the checked result of an authenticated connection change, never a queue payload."""
    with wordpress_binding_transaction(home, campaign, binding, destination_revision, platform=platform):
        pass


def record_wordpress_mode(home: Path, campaign: str, requested_mode: str) -> None:
    """Take mode from the authenticated request, not the agent-writable campaign file."""
    if requested_mode not in ("approve", "control", "yolo"):
        raise ValueError("Invalid publication policy.")
    if not os.environ.get("OMA_CONNECTOR_PRIVATE_DIR"):
        return
    with open_journal(private_directory(home)) as conn, conn:
        conn.execute("INSERT INTO campaign_policy (campaign, mode) VALUES (?, ?) "
                     "ON CONFLICT(campaign) DO UPDATE SET mode = excluded.mode", (campaign, requested_mode))


def policy_matches(conn: sqlite3.Connection, campaign: str, binding: dict, destination_revision: str | None,
                   *, automatic: bool) -> bool:
    if binding["app_id"] == "ghost":
        row = conn.execute("SELECT ghost_policy.binding, ghost_policy.destination_revision, campaign_policy.mode "
                           "FROM ghost_policy LEFT JOIN campaign_policy USING (campaign) WHERE ghost_policy.campaign = ?",
                           (campaign,)).fetchone()
    else:
        row = conn.execute("SELECT binding, destination_revision, mode FROM campaign_policy WHERE campaign = ?",
                           (campaign,)).fetchone()
    # Only an explicitly authorized yolo campaign can skip the private approval record.
    return bool(row and row["binding"] == json.dumps(binding, sort_keys=True) and row["destination_revision"] == destination_revision
                and (not automatic or row["mode"] == "yolo"))
