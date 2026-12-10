"""Persist workspace-private directory submissions and their retry state.

A product has one reservation per directory across campaigns. Callers use
compare-and-swap updates to claim work before a provider call and retain only
sanitized receipts.
"""

from contextlib import closing, contextmanager
from datetime import date
import os
from pathlib import Path
import re
import sqlite3
import stat
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

from hermes_cli.oma_campaigns.source import _member, checked_id
from hermes_cli.oma_campaigns.directory_routes import DIRECTORY_ROUTES

_NAME = "data.sqlite3"
_ID = re.compile(r"[0-9a-f]{32}")
_ACCOUNT = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,255}")
_HOST = re.compile(r"[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+")
_EMAIL = re.compile(r"[^\s@<>]+@[^\s@<>]+")
_DETAIL = re.compile(r"[a-z][a-z0-9_-]{0,63}")
_DEFAULT_PLATFORM = "toolfound-mcp"
_SCHEMA_VERSION = 2
_DAY = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")
_STATES = {
    "prepared", "submitting", "awaiting-verification", "verifying", "ready-to-publish", "publishing-listing",
    "queued", "live", "blocked", "failed", "unknown",
}
_SCHEMA = """
CREATE TABLE attempts (
    publication_id TEXT PRIMARY KEY,
    campaign_id TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision > 0),
    platform TEXT NOT NULL DEFAULT 'toolfound-mcp',
    product_url TEXT NOT NULL,
    product_key TEXT NOT NULL,
    mailbox TEXT NOT NULL,
    connected_account_id TEXT,
    claim_token TEXT,
    state TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    submission_started_at INTEGER,
    next_check_at INTEGER,
    provider_id TEXT,
    listing_url TEXT,
    message_id TEXT,
    detail TEXT,
    launch_date TEXT,
    UNIQUE (platform, product_key)
)
"""
_DUE_INDEX = "CREATE INDEX attempts_due ON attempts(next_check_at, publication_id)"


class DirectoryConflict(ValueError):
    """A publication or product-directory pair already owns a workspace reservation."""


def _ledger_path(home: Path, *, write: bool) -> Path:
    directory = _member(_member(home, "oma"), "directory-submissions")
    if write:
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    if directory.exists():
        mode = directory.stat().st_mode
        if not stat.S_ISDIR(mode) or (os.name == "posix" and mode & 0o077):
            raise OSError("Directory submission storage must be a private directory.")
    return _member(directory, _NAME)


def _has_database(path: Path) -> bool:
    try:
        mode = path.lstat().st_mode
    except FileNotFoundError:
        return False
    if not stat.S_ISREG(mode) or (os.name == "posix" and mode & 0o077):
        raise OSError("Directory submission storage must be a private regular file.")
    return True


def _initialize(path: Path) -> None:
    # Publish a complete database without replacing another writer's concurrent initialization.
    with TemporaryDirectory(prefix=".directory-ledger-", dir=path.parent) as temp:
        staged = Path(temp) / path.name
        staged.touch(mode=0o600, exist_ok=False)
        with closing(sqlite3.connect(staged)) as conn:
            conn.execute(_SCHEMA)
            conn.execute(_DUE_INDEX)
            conn.execute(f"PRAGMA user_version = {_SCHEMA_VERSION}")
        try:
            os.link(staged, path)
        except FileExistsError:
            if not _has_database(path):
                raise


def _upgrade_ledger(conn: sqlite3.Connection) -> None:
    version = conn.execute("PRAGMA user_version").fetchone()[0]
    if version >= _SCHEMA_VERSION:
        return
    if version == 1:
        # A product launch keeps its launch day next to the listing receipt.
        conn.execute("ALTER TABLE attempts ADD COLUMN launch_date TEXT")
        conn.execute(f"PRAGMA user_version = {_SCHEMA_VERSION}")
        return
    has_platform = any(column[1] == "platform" for column in conn.execute("PRAGMA table_info(attempts)"))
    # Keep first-generation Toolfound reservations and three-provider reservations in place.
    conn.execute("ALTER TABLE attempts RENAME TO legacy_attempts")
    conn.execute(_SCHEMA)
    columns = (
        "publication_id, campaign_id, revision, product_url, product_key, mailbox, connected_account_id, "
        "claim_token, state, version, created_at, submission_started_at, next_check_at, provider_id, "
        "listing_url, message_id, detail"
    )
    if has_platform:
        columns += ", platform"
    conn.execute(f"INSERT INTO attempts ({columns}) SELECT {columns} FROM legacy_attempts")
    conn.execute("DROP TABLE legacy_attempts")
    conn.execute(_DUE_INDEX)
    conn.execute(f"PRAGMA user_version = {_SCHEMA_VERSION}")


@contextmanager
def _connect(home: Path, *, write: bool = False):
    path = _ledger_path(home, write=write)
    if not _has_database(path):
        if not write:
            yield None
            return
        _initialize(path)
    mode = "rw" if write else "ro"
    with closing(sqlite3.connect(path.as_uri() + f"?mode={mode}", uri=True)) as conn, conn:
        conn.row_factory = sqlite3.Row
        if write:
            conn.execute("BEGIN IMMEDIATE")
            _upgrade_ledger(conn)
        yield conn


def _public_url(value: str) -> str:
    if isinstance(value, str) and 0 < len(value) <= 2048 and not any(c.isspace() or ord(c) < 32 for c in value):
        url = urlsplit(value)
        if url.scheme == "https" and url.hostname and not url.username and not url.password:
            # Query and fragment strings may contain transient verification credentials.
            return url._replace(query="", fragment="").geturl()
    raise ValueError("Directory URLs must use HTTPS without credentials.")


def _tick(value: int | None) -> None:
    if value is not None and (type(value) is not int or not 0 <= value < 2**63):
        raise ValueError("Directory timestamps must be Unix seconds.")


def _attempt(row: sqlite3.Row) -> dict:
    attempt = dict(row)
    attempt.setdefault("platform", _DEFAULT_PLATFORM)
    attempt.setdefault("launch_date", None)
    return attempt


def _row(conn: sqlite3.Connection, publication_id: str, campaign_id: str | None = None) -> dict | None:
    row = conn.execute(
        "SELECT * FROM attempts WHERE publication_id = ? AND (? IS NULL OR campaign_id = ?)",
        (publication_id, campaign_id, campaign_id),
    ).fetchone()
    return _attempt(row) if row is not None else None


def reserve(home: Path, *, campaign_id: str, publication_id: str, revision: int, product_url: str, product_key: str,
            mailbox: str, claim_token: str, now: int, next_check_at: int | None = None,
            connected_account_id: str | None = None, platform: str = _DEFAULT_PLATFORM) -> dict:
    """Reserve one listing for a product and directory before the initial provider write.

    Publication identity, directory, product key, mailbox and account stay fixed across retries.
    A competing publication receives DirectoryConflict before it can call the provider.
    """
    checked_id(campaign_id)
    if (not all(isinstance(value, str) for value in (publication_id, claim_token, product_key, mailbox))
            or not _ID.fullmatch(publication_id) or not _ID.fullmatch(claim_token)
            or not isinstance(platform, str) or platform not in DIRECTORY_ROUTES
            or type(revision) is not int or revision < 1 or len(product_key) > 253 or not _HOST.fullmatch(product_key)
            or len(mailbox) > 254 or not _EMAIL.fullmatch(mailbox)
            or (connected_account_id is not None and
                (not isinstance(connected_account_id, str) or not _ACCOUNT.fullmatch(connected_account_id)))):
        raise ValueError("Invalid directory reservation.")
    if now is None:
        raise ValueError("Directory submission time is required.")
    _tick(now)
    _tick(next_check_at)
    product_url = _public_url(product_url)
    with _connect(home, write=True) as conn:
        try:
            conn.execute(
                "INSERT INTO attempts (publication_id, campaign_id, revision, platform, product_url, product_key, mailbox, "
                "connected_account_id, claim_token, state, created_at, next_check_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'prepared', ?, ?)",
                (publication_id, campaign_id, revision, platform, product_url, product_key, mailbox, connected_account_id,
                 claim_token, now, now if next_check_at is None else next_check_at),
            )
        except sqlite3.IntegrityError:
            raise DirectoryConflict("A submission to this directory is already reserved for this product.") from None
        return _row(conn, publication_id)



def release_blocked(home: Path, publication_id: str) -> bool:
    """Forget a blocked attempt, so a listing a person unblocked is reserved and sent again."""
    with _connect(home, write=True) as conn:
        if conn is None:
            return False
        return conn.execute("DELETE FROM attempts WHERE publication_id = ? AND state = 'blocked'",
                            (publication_id,)).rowcount > 0


def holder(home: Path, platform: str, product_key: str) -> dict | None:
    """The attempt that holds a product's one reservation on a directory or launch board."""
    with _connect(home) as conn:
        if conn is None:
            return None
        row = conn.execute("SELECT publication_id FROM attempts WHERE platform = ? AND product_key = ?",
                           (platform, product_key)).fetchone()
        return _row(conn, row["publication_id"]) if row else None


def get(home: Path, publication_id: str, *, campaign_id: str | None = None) -> dict | None:
    """Read one internal attempt. Callers must exclude private columns from output."""
    with _connect(home) as conn:
        return _row(conn, publication_id, campaign_id) if conn is not None else None


def for_publications(home: Path, publication_ids: list[str], *, campaign_id: str) -> dict[str, dict]:
    """Read the saved attempts of several publications at once. Callers exclude private columns."""
    ids = [value for value in publication_ids if isinstance(value, str) and _ID.fullmatch(value)][:500]
    with _connect(home) as conn:
        if conn is None or not ids:
            return {}
        slots = ",".join("?" for _ in ids)
        return {row["publication_id"]: _attempt(row) for row in conn.execute(
            f"SELECT * FROM attempts WHERE campaign_id = ? AND publication_id IN ({slots})", (campaign_id, *ids),
        )}


def due(home: Path, now: int, limit: int = 25, *, campaign_id: str | None = None) -> list[dict]:
    """Read due attempts in order. A worker still has to acquire each row via update."""
    _tick(now)
    if type(limit) is not int or not 1 <= limit <= 100:
        raise ValueError("Read between 1 and 100 directory attempts at once.")
    with _connect(home) as conn:
        if conn is None:
            return []
        return [_attempt(row) for row in conn.execute(
            "SELECT * FROM attempts WHERE next_check_at <= ? AND (? IS NULL OR campaign_id = ?) "
            "ORDER BY next_check_at, publication_id LIMIT ?", (now, campaign_id, campaign_id, limit),
        )]


def update(home: Path, publication_id: str, *, expected_state: str, state: str, next_check_at: int | None,
           expected_version: int | None = None, clear_claim: bool = False,
           submission_started_at: int | None = None, restart: bool = False, **values) -> dict | None:
    """Advance a saved attempt once, returning None when another worker won the compare-and-swap."""
    if expected_state not in _STATES or state not in _STATES:
        raise ValueError("Unknown directory submission state.")
    _tick(next_check_at)
    _tick(submission_started_at)
    initial_write = (expected_state, state) == ("prepared", "submitting")
    listing_write = (expected_state, state) == ("ready-to-publish", "publishing-listing") or (
        state == "verifying" and expected_state in {"submitting", "queued", "unknown"}
    )
    if submission_started_at is not None and not (initial_write or listing_write):
        raise ValueError("The submission start time belongs to an initial provider write or a verified listing write.")
    if restart and ((expected_state, state) != ("submitting", "prepared") or submission_started_at is not None):
        raise ValueError("Only a send that wrote nothing returns to prepared.")
    validators = {"provider_id": _ACCOUNT, "message_id": _ACCOUNT, "detail": _DETAIL, "launch_date": _DAY}
    if values.keys() - (*validators, "listing_url"):
        raise ValueError("Unexpected directory receipt fields.")
    for key, pattern in validators.items():
        value = values.get(key)
        if value is not None and (not isinstance(value, str) or not pattern.fullmatch(value)):
            raise ValueError("Invalid directory receipt.")
    if values.get("launch_date") is not None:
        date.fromisoformat(values["launch_date"])
    if values.get("listing_url") is not None:
        values["listing_url"] = _public_url(values["listing_url"])
    if clear_claim:
        values["claim_token"] = None
    if submission_started_at is not None:
        values["submission_started_at"] = submission_started_at
    if restart:
        values["submission_started_at"] = None
    fields = {"state": state, "next_check_at": next_check_at, **values}
    assignments = ", ".join(f"{name} = ?" for name in fields)
    with _connect(home, write=True) as conn:
        result = conn.execute(
            f"UPDATE attempts SET {assignments}, version = version + 1 "
            "WHERE publication_id = ? AND state = ? AND (? IS NULL OR version = ?) "
            "AND (? IS NULL OR (created_at <= ? AND (submission_started_at IS NULL OR (? AND submission_started_at <= ?))))",
            (*fields.values(), publication_id, expected_state, expected_version, expected_version,
             submission_started_at, submission_started_at, listing_write, submission_started_at),
        )
        return _row(conn, publication_id) if result.rowcount else None
