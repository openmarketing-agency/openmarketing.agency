"""Exercise private directory storage, cross-campaign deduplication, and worker claims."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import sqlite3
from threading import Barrier

import pytest

from hermes_cli.oma_campaigns import directory_ledger as ledger


def _reserve(home, publication_id="a" * 32, campaign="brand-authority", product="example.com", **options):
    return ledger.reserve(
        home, campaign_id=campaign, publication_id=publication_id, revision=1, product_key=product,
        product_url=f"https://{product}/product?utm_source=preview#top",
        mailbox=f"listings@{product}", connected_account_id="ca_mailbox", claim_token="c" * 32,
        now=100, **options,
    )


def test_read_does_not_create_storage_and_workspace_reservations_are_isolated(tmp_path):
    second_home = tmp_path / "another"
    assert ledger.get(tmp_path, "a" * 32) is None
    assert ledger.due(second_home, 1_000) == []
    assert not (tmp_path / "oma").exists()
    assert not second_home.exists()

    first = _reserve(tmp_path)
    assert first["product_url"] == "https://example.com/product"
    assert first["state"] == "prepared"
    assert first["connected_account_id"] == "ca_mailbox"
    assert first["submission_started_at"] is None
    with pytest.raises(ledger.DirectoryConflict, match="already reserved"):
        _reserve(tmp_path, "b" * 32, "prelaunch")

    second_home.mkdir()
    assert _reserve(second_home, "b" * 32, "prelaunch")["campaign_id"] == "prelaunch"
    assert ledger.get(tmp_path, "a" * 32, campaign_id="prelaunch") is None


def test_reservations_are_unique_per_directory_and_allow_multistep_publishing(tmp_path):
    first = _reserve(tmp_path)
    second = _reserve(tmp_path, "b" * 32, "prelaunch", platform="azn8")
    third = _reserve(tmp_path, "d" * 32, platform="another-directory")
    assert [attempt["platform"] for attempt in (first, second, third)] == [
        "toolfound-mcp", "azn8", "another-directory",
    ]
    with pytest.raises(ledger.DirectoryConflict, match="already reserved"):
        _reserve(tmp_path, "e" * 32, platform="azn8")
    with pytest.raises(ValueError, match="Invalid directory reservation"):
        _reserve(tmp_path, "f" * 32, platform="unsupported")

    starting = ledger.update(tmp_path, second["publication_id"], expected_state="prepared", state="submitting",
                             submission_started_at=110, next_check_at=120)
    ready = ledger.update(tmp_path, second["publication_id"], expected_state=starting["state"], state="ready-to-publish",
                          next_check_at=120)
    assert ledger.update(tmp_path, second["publication_id"], expected_state=ready["state"], state="publishing-listing",
                         submission_started_at=109, next_check_at=180) is None
    publishing = ledger.update(tmp_path, second["publication_id"], expected_state=ready["state"],
                               state="publishing-listing", expected_version=ready["version"], next_check_at=180,
                               submission_started_at=120)
    assert publishing["state"] == "publishing-listing"
    assert publishing["submission_started_at"] == 120


def test_legacy_toolfound_attempts_keep_claim_and_schedule_on_upgrade(tmp_path):
    directory = tmp_path / "oma" / "directory-submissions"
    directory.mkdir(mode=0o700, parents=True)
    database = directory / "data.sqlite3"
    database.touch(mode=0o600)
    with closing(sqlite3.connect(database)) as conn, conn:
        conn.execute("""
            CREATE TABLE attempts (
                publication_id TEXT PRIMARY KEY, campaign_id TEXT, revision INTEGER,
                product_url TEXT, product_key TEXT UNIQUE, mailbox TEXT, connected_account_id TEXT,
                claim_token TEXT, state TEXT, version INTEGER, created_at INTEGER, submission_started_at INTEGER,
                next_check_at INTEGER, provider_id TEXT, listing_url TEXT, message_id TEXT, detail TEXT
            )
        """)
        conn.execute("CREATE INDEX attempts_due ON attempts(next_check_at, publication_id)")
        conn.execute(
            "INSERT INTO attempts VALUES (?, ?, 3, ?, ?, ?, ?, ?, ?, 5, 100, 120, 600, ?, NULL, NULL, ?)",
            ("a" * 32, "brand-authority", "https://example.com/product", "example.com", "listings@example.com",
             "ca_mailbox", "c" * 32, "awaiting-verification", "submission-9", "mail-pending"),
        )

    old = ledger.get(tmp_path, "a" * 32)
    assert old["platform"] == "toolfound-mcp"
    assert old["submission_started_at"] == 120
    assert old["claim_token"] == "c" * 32
    assert ledger.due(tmp_path, 600) == [old]

    assert _reserve(tmp_path, "b" * 32, platform="azn8")["state"] == "prepared"
    assert ledger.get(tmp_path, "a" * 32) == old
    with pytest.raises(ledger.DirectoryConflict, match="already reserved"):
        _reserve(tmp_path, "d" * 32)

    updated = ledger.update(tmp_path, "a" * 32, expected_state=old["state"], expected_version=old["version"],
                            state="verifying", next_check_at=650)
    assert updated["state"] == "verifying"
    assert updated["provider_id"] == old["provider_id"]


def test_three_provider_database_accepts_new_routes_and_preserves_existing_rows(tmp_path):
    directory = tmp_path / "oma" / "directory-submissions"
    directory.mkdir(mode=0o700, parents=True)
    database = directory / "data.sqlite3"
    database.touch(mode=0o600)
    old_constraint = "platform TEXT NOT NULL DEFAULT 'toolfound-mcp' CHECK (platform IN ('toolfound-mcp', 'azn8', 'another-directory'))"
    with closing(sqlite3.connect(database)) as conn, conn:
        conn.execute(ledger._SCHEMA.replace("platform TEXT NOT NULL DEFAULT 'toolfound-mcp'", old_constraint))
        conn.execute(ledger._DUE_INDEX)
        conn.execute(
            "INSERT INTO attempts (publication_id,campaign_id,revision,platform,product_url,product_key,mailbox,state,created_at) "
            "VALUES (?,?,1,'azn8','https://example.com/product','example.com','listings@example.com','queued',100)",
            ("a" * 32, "brand-authority"),
        )
    old = ledger.get(tmp_path, "a" * 32)
    assert _reserve(tmp_path, "b" * 32, platform="curlship")["state"] == "prepared"
    assert ledger.get(tmp_path, "a" * 32) == old and old["platform"] == "azn8"


def test_worker_reschedules_and_claims_using_the_row_version(tmp_path):
    first = _reserve(tmp_path, next_check_at=300)
    assert ledger.due(tmp_path, 299) == []
    assert ledger.due(tmp_path, 300, campaign_id="prelaunch") == []
    assert ledger.due(tmp_path, 300, campaign_id="brand-authority") == [first]

    rescheduled = ledger.update(tmp_path, first["publication_id"], expected_state="prepared", state="prepared",
                                expected_version=first["version"], next_check_at=330)
    assert rescheduled["version"] == first["version"] + 1
    assert ledger.update(tmp_path, first["publication_id"], expected_state="prepared", state="submitting",
                         expected_version=first["version"], next_check_at=400) is None
    assert ledger.due(tmp_path, 300) == []

    sending = ledger.update(tmp_path, first["publication_id"], expected_state="prepared", state="submitting",
                            expected_version=rescheduled["version"], next_check_at=400, submission_started_at=330)
    assert sending["state"] == "submitting"
    assert sending["submission_started_at"] == 330
    assert ledger.update(tmp_path, first["publication_id"], expected_state="prepared", state="submitting",
                         next_check_at=400) is None
    with pytest.raises(ValueError, match="initial provider write"):
        ledger.update(tmp_path, first["publication_id"], expected_state="submitting", state="submitting",
                      next_check_at=600, submission_started_at=420)
    resumed = ledger.update(tmp_path, first["publication_id"], expected_state="submitting", state="unknown",
                            expected_version=sending["version"], next_check_at=600)
    assert resumed["submission_started_at"] == 330


def test_receipt_stores_only_identifiers_and_a_sanitized_public_url(tmp_path):
    attempt = _reserve(tmp_path)
    publication_id = attempt["publication_id"]
    with pytest.raises(ValueError, match="Unexpected"):
        ledger.update(tmp_path, publication_id, expected_state="prepared", state="live", next_check_at=None,
                      verification_token="fixture-secret")
    with pytest.raises(ValueError, match="Invalid directory receipt"):
        ledger.update(tmp_path, publication_id, expected_state="prepared", state="failed", next_check_at=None,
                      detail="Provider returned a raw verification email with a token")

    receipt = ledger.update(tmp_path, publication_id, expected_state="prepared", state="live", next_check_at=None,
                            clear_claim=True, provider_id="listing-42",
                            listing_url="https://toolfound.com/tools/example?token=fixture-secret#verify",
                            detail="verified-live")
    assert receipt["claim_token"] is None
    assert receipt["listing_url"] == "https://toolfound.com/tools/example"
    assert ledger.due(tmp_path, 10_000) == []


def test_concurrent_first_writers_cannot_reserve_the_same_product(tmp_path):
    start = Barrier(2)

    def attempt(publication_id, campaign):
        start.wait(timeout=5)
        try:
            _reserve(tmp_path, publication_id, campaign)
        except ledger.DirectoryConflict:
            return "duplicate"
        return "saved"

    with ThreadPoolExecutor(max_workers=2) as workers:
        first = workers.submit(attempt, "a" * 32, "brand-authority")
        second = workers.submit(attempt, "b" * 32, "prelaunch")
        assert sorted(future.result(timeout=10) for future in (first, second)) == ["duplicate", "saved"]
    assert len(ledger.due(tmp_path, 100)) == 1


@pytest.mark.platforms("linux", "macos")
def test_attempt_storage_is_private(tmp_path):
    _reserve(tmp_path)
    directory = tmp_path / "oma" / "directory-submissions"
    assert directory.stat().st_mode & 0o777 == 0o700
    assert (directory / "data.sqlite3").stat().st_mode & 0o777 == 0o600
