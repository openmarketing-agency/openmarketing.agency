"""Deliver approved listings through supported directories and reconcile verification in the Workspace."""

from datetime import UTC, date, datetime
from hmac import compare_digest
import json
import logging
from pathlib import Path
import re
import sqlite3
from threading import Event, Thread
from time import time
from urllib.parse import urlsplit

from . import connection_state, directory_ledger as ledger, publications
from .directory_provider import DirectoryProviderError
from .directory_routes import DIRECTORY_ROUTES
from .launch_catalog import SUBMISSION_KINDS, check_platform, submission_label
from .source import _member, read_mapping
from .storage import connect_campaign_data

_LOG = logging.getLogger(__name__)
_PLATFORM = "toolfound-mcp"
_LEASE_SECONDS = 180
_SEND_CONFIRMATION_WINDOW = 3600
_EMAIL_WINDOW = 24 * 60 * 60
# A free badge listing goes live when the directory's own crawler finds the badge: up to 21 days after the form.
_BADGE_REVIEW_WINDOW = 21 * _EMAIL_WINDOW
_MAX_FOLLOWUP = 60 * _EMAIL_WINDOW
# A launch step that wrote nothing (a sign-in code not yet in the inbox, an image still processing) runs again.
_LAUNCH_RETRY = 15 * 60
_MAILBOX = re.compile(r"[a-zA-Z0-9.!#$%&'*+/=?^_\x60{|}~-]+@[a-zA-Z0-9.-]+")
_HOST = re.compile(r"[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+")


def _product_host(url: str) -> str:
    parts = urlsplit(url)
    host = (parts.hostname or "").lower().removeprefix("www.")
    if (parts.scheme != "https" or parts.username or parts.password or parts.port or parts.query or parts.fragment
            or not _HOST.fullmatch(host) or not host.rsplit(".", 1)[-1].isalpha()):
        raise ValueError("A directory listing needs a public HTTPS product URL without parameters or credentials.")
    return host


def _provider(home: Path, platform: str):
    return DIRECTORY_ROUTES[platform].connect(home)


def _listing_copy(draft: dict) -> tuple[str, str, dict]:
    title, text = draft["content"]["title"], draft["content"].get("text", "")
    route = DIRECTORY_ROUTES.get(draft["platform"])
    if route is None:
        from .directory_web import web_directory

        if web_directory(draft["platform"]) is None:
            raise ValueError("Use a directory ID from the catalog, one added with directory-add <url>, or a supported automatic route.")
        if not text.strip():
            raise ValueError("Add the approved listing copy in content.text.")
        return title, text, {}
    if route.copy == "structured":
        route.provider_module().validate_details(text, draft["target"]["url"])
    if route.copy != "tagline":
        return title, text, {}
    try:
        data = json.loads(text)
    except (ValueError, RecursionError):
        data = None
    low, high = route.tagline_length
    description_limit = 800 if route.verification == "maker-email" else 4000
    if (not isinstance(data, dict) or data.keys() - {"tagline", "description"}
            or not isinstance(data.get("tagline"), str) or not low <= len(data["tagline"].strip())
            or len(data["tagline"]) > high or "\n" in data["tagline"] or "\r" in data["tagline"]
            or not isinstance(data.get("description", ""), str) or len(data.get("description", "")) > description_limit
            or len(title) > 80):
        raise ValueError(f"{route.name} listing copy needs JSON with a {low}–{high} character tagline and optional description.")
    return title, data.get("description", ""), {"tagline": data["tagline"]}


def listing_destination(draft: dict) -> tuple[str, str, str]:
    """Validate the exact listing copy, product URL and inbox shown in approval."""
    check_platform(draft)
    url = draft["target"]["url"]
    host = _product_host(url)
    mailbox = draft["account"]["id"].lower()
    if len(mailbox) > 254 or not _MAILBOX.fullmatch(mailbox) or len(mailbox.rsplit("@", 1)[0]) > 64:
        raise ValueError("Choose the exact connected Gmail address for this listing.")
    if draft["platform"] == _PLATFORM and mailbox.rsplit("@", 1)[-1] != host:
        raise ValueError("Choose a connected Gmail inbox on the product domain for Toolfound email verification.")
    if draft["target"]["id"] != host:
        raise ValueError("The listing target ID must be the product hostname without www.")
    if draft["account"].get("name", mailbox) != mailbox or draft["account"].get("handle", mailbox) != mailbox:
        raise ValueError("The listing account label must match the exact approved Gmail address.")
    _listing_copy(draft)
    return url, host, mailbox


def _check_brand(home: Path, host: str) -> None:
    brand = read_mapping(_member(_member(_member(home, "oma"), "brand"), "config.yaml"))
    website = brand.get("website")
    if (not isinstance(website, dict) or website.get("status") != "verified"
            or not isinstance(website.get("url"), str)
            or (urlsplit(website["url"]).hostname or "").lower().removeprefix("www.") != host):
        raise ValueError("The product hostname must match the verified site in the workspace brand.")


def _check_tools(home: Path, config: dict, publisher: str, platform: str) -> None:
    path = _member(_member(_member(_member(home, "oma"), "agents"), publisher), "config.yaml")
    record = read_mapping(path)
    effective = connection_state.effective_sources(connection_state._role_connections(config, record))
    required = (_PLATFORM, "gmail") if platform == _PLATFORM else ("gmail",)
    if DIRECTORY_ROUTES[platform].toolkits is not None:
        required = DIRECTORY_ROUTES[platform].toolkits
        if not required:
            # The route confirms its own connection, such as Product Hunt's OAuth sign-in.
            return
    if not connection_state.routing_applied(config) or any(effective.get(toolkit) != "composio" for toolkit in required):
        names = "Toolfound MCP and Gmail" if platform == _PLATFORM else "Gmail"
        raise ValueError(f"Connect and sync {names} through Composio for the publisher.")


def _public(attempt: dict) -> dict:
    keys = ("publication_id", "platform", "state", "product_url", "provider_id", "listing_url", "launch_date", "detail",
            "next_check_at")
    return {key: attempt[key] for key in keys if attempt.get(key) is not None}


def _release_refused(home: Path, platform: str, product_key: str) -> bool:
    """Free a product's reservation held by an attempt the board refused for its copy before booking anything.

    That publication failed and can't be edited, so a corrected draft is a new publication; without this its own
    earlier refusal would read as "already sent". Anything the board may hold (an ID or a page) keeps the slot.
    """
    held = ledger.holder(home, platform, product_key)
    if held is None or held["state"] != "blocked" or held.get("provider_id") or held.get("listing_url"):
        return False
    try:
        directory, _config = publications._campaign(home, held["campaign_id"])
        with connect_campaign_data(directory) as conn:
            row = publications._row(conn, held["publication_id"])
    except (OSError, ValueError):
        return False
    try:
        result = json.loads(row["result"] or "{}")
    except ValueError:
        result = {}
    if row["status"] != "failed" or not isinstance(result, dict) or result.get("next_step") != "revise":
        return False
    return ledger.release_blocked(home, held["publication_id"])


def start_submission(home: Path, campaign_id: str, agent_id: str, publication_id: str, revision: int,
                     *, provider=None, now: int | None = None) -> dict:
    """Reserve approved work from the assigned publisher task without sending yet."""
    _, config = publications._campaign(home, campaign_id)
    if agent_id != publications._publisher(home, config)[0]:
        raise ValueError("Run listing delivery from the campaign publisher.")
    draft = publications.get_publication(home, campaign_id, agent_id, publication_id)
    if draft["kind"] not in SUBMISSION_KINDS or draft["revision"] != revision:
        raise ValueError("Use the approved directory listing or product launch revision.")
    platform = draft["platform"]
    if platform not in DIRECTORY_ROUTES:
        raise ValueError(f"This {submission_label(draft['kind'])} is delivered through the browser. Follow the steps "
                         "in this task with publications claim and finish.")
    attempt = ledger.get(home, publication_id, campaign_id=campaign_id)
    if attempt is not None:
        return _public(attempt)
    if draft["status"] not in {"approved", "publishing"}:
        raise ValueError(f"The {submission_label(draft['kind'])} must be approved before it can be delivered.")
    url, host, mailbox = listing_destination(draft)
    _check_brand(home, host)
    _check_tools(home, config, agent_id, platform)
    provider = _provider(home, platform) if provider is None else provider
    connected = provider.mailbox(mailbox)
    claim = publications.claim_publication(home, campaign_id, agent_id, publication_id, revision, directory_listing=True)
    reservation = {"campaign_id": campaign_id, "publication_id": publication_id, "revision": revision, "product_url": url,
                   "product_key": host, "mailbox": mailbox, "claim_token": claim["claim_token"],
                   "connected_account_id": connected, "now": int(time()) if now is None else now, "platform": platform}
    try:
        try:
            attempt = ledger.reserve(home, **reservation)
        except ledger.DirectoryConflict:
            if not _release_refused(home, platform, host):
                raise
            attempt = ledger.reserve(home, **reservation)
    except ledger.DirectoryConflict:
        attempt = ledger.get(home, publication_id, campaign_id=campaign_id)
        if attempt is None:
            message = (f"OMA already sent this product to {DIRECTORY_ROUTES[platform].name}, as a directory listing or "
                       "a launch. It is not sent twice.")
            publications.finish_publication(home, campaign_id, agent_id, publication_id, revision, claim["claim_token"],
                                            {"error": message})
            raise ValueError(message) from None
    return _public(attempt)


def submission_status(home: Path, campaign_id: str, publication_id: str) -> dict:
    attempt = ledger.get(home, publication_id, campaign_id=campaign_id)
    if attempt is None:
        raise ValueError("No directory submission is recorded for this publication.")
    return _public(attempt)


def _advance(home: Path, attempt: dict, state: str, next_check_at: int | None, **values) -> dict | None:
    return ledger.update(home, attempt["publication_id"], expected_state=attempt["state"],
                         expected_version=attempt["version"], state=state, next_check_at=next_check_at, **values)


def _approved_claim(home: Path, attempt: dict) -> tuple[str, dict]:
    directory, config = publications._campaign(home, attempt["campaign_id"])
    publisher, _ = publications._publisher(home, config)
    with connect_campaign_data(directory) as conn:
        row = publications._row(conn, attempt["publication_id"])
        publications._check_revision(row, attempt["revision"])
        draft = publications._view(row)
        if draft["kind"] not in SUBMISSION_KINDS or draft["platform"] != attempt["platform"]:
            raise ValueError("The directory on the saved publication changed.")
        if row["status"] in {"published", "failed"}:
            return publisher, draft
        if row["status"] != "publishing" or not compare_digest(row["claim_token"] or "", attempt["claim_token"] or ""):
            raise ValueError("This directory submission no longer holds its publication claim.")
        publications._validate_publish_authority(config, row)
    if listing_destination(draft) != (attempt["product_url"], attempt["product_key"], attempt["mailbox"]):
        raise ValueError("The approved directory destination changed.")
    _check_brand(home, attempt["product_key"])
    _check_tools(home, config, publisher, draft["platform"])
    return publisher, draft


def _settled(home: Path, attempt: dict, draft: dict) -> None:
    if draft["status"] == "published":
        result = draft["result"]
        _advance(home, attempt, "live", None, provider_id=result["provider_id"], listing_url=result["url"],
                 detail=None, clear_claim=True)
    else:
        _advance(home, attempt, "failed", None, detail="publication-failed", clear_claim=True)


def _record_receipt(home: Path, attempt: dict, publisher: str, receipt: dict, now: int) -> bool:
    """Persist known queued or live outcomes. Pending email and ambiguity are handled by the caller."""
    status = receipt["status"]
    values = {"provider_id": receipt["submission_id"]} if receipt.get("submission_id") else {}
    if status == "live" and receipt.get("listing_url") and (receipt.get("submission_id") or attempt.get("provider_id")):
        result = {"provider_id": receipt.get("submission_id") or attempt["provider_id"], "url": receipt["listing_url"]}
        finished = publications.finish_publication(home, attempt["campaign_id"], publisher, attempt["publication_id"],
                                                  attempt["revision"], attempt["claim_token"], result)
        _settled(home, attempt, finished)
        return True
    if status == "queued":
        cadence = _EMAIL_WINDOW if DIRECTORY_ROUTES[attempt["platform"]].verification == "editorial-email" else 3600
        check_at = now + cadence
        if receipt.get("launch_date"):
            launch_day = date.fromisoformat(receipt["launch_date"])
            launch_at = int(datetime(launch_day.year, launch_day.month, launch_day.day, tzinfo=UTC).timestamp())
            check_at = min(max(check_at, launch_at), now + 7 * _EMAIL_WINDOW)
            values["launch_date"] = launch_day.isoformat()
        if receipt.get("listing_url"):
            # A scheduled launch already has its page; keep it so the person gets the link.
            try:
                values["listing_url"] = ledger._public_url(receipt["listing_url"])
            except ValueError:
                pass
        _advance(home, attempt, "queued", check_at, detail=None, **values)
        return True
    return False


def _block_delivery(home: Path, attempt: dict, publisher: str, reason: str, message: str, *,
                    next_step: str | None = None, **values) -> None:
    result = {"error": message, "next_step": next_step} if next_step else {"error": message}
    publications.finish_publication(home, attempt["campaign_id"], publisher, attempt["publication_id"],
                                    attempt["revision"], attempt["claim_token"], result)
    _advance(home, attempt, "blocked", None, detail=reason, clear_claim=True, **values)


def _block_existing(home: Path, attempt: dict, publisher: str, receipt: dict | None = None) -> None:
    """Skip a directory that already lists or holds this product, and say where."""
    name = DIRECTORY_ROUTES[attempt["platform"]].name
    try:
        url = ledger._public_url((receipt or {}).get("listing_url"))
    except ValueError:
        url = None
    where = f": {url}." if url else "."
    values = {"listing_url": url} if url else {}
    _block_delivery(home, attempt, publisher, "existing-provider-record",
                    f"Already listed on {name}{where} OMA skipped this directory and did not submit again.",
                    next_step="already_listed", **values)


def _initial_submit(home: Path, attempt: dict, publisher: str, draft: dict, provider, receipt: dict, now: int) -> None:
    if receipt["status"] != "missing":
        if receipt["status"] in {"submitted", "awaiting_email", "awaiting_badge", "queued", "live", "existing"}:
            _block_existing(home, attempt, publisher, receipt)
        else:
            _advance(home, attempt, "prepared", now + 300, detail="provider-status-uncertain")
        return
    provider.mailbox(attempt["mailbox"], attempt["connected_account_id"])
    attempt = _advance(home, attempt, "submitting", now + _LEASE_SECONDS, detail=None, submission_started_at=now)
    if attempt is None:
        return
    title, text, options = _listing_copy(draft)
    scope = DIRECTORY_ROUTES[attempt["platform"]].status_scope
    if scope == "pinned-content":
        options["account_id"] = attempt["connected_account_id"]
    if scope == "launch":
        options["key"] = attempt["publication_id"]
    try:
        receipt = provider.submit(attempt["product_url"], attempt["mailbox"], title, text, **options)
    except DirectoryProviderError as error:
        if scope == "launch" and not error.needs_action and not error.may_have_written:
            # Nothing public was written: run the launch again later instead of guessing at its outcome.
            _advance(home, attempt, "prepared", now + _LAUNCH_RETRY, detail="launch-retry", restart=True)
            return
        if not error.needs_action:
            raise
        _block_delivery(home, attempt, publisher, "directory-requirement", str(error), next_step=error.next_step)
        return
    verification = DIRECTORY_ROUTES[attempt["platform"]].verification
    if receipt["status"] == "existing":
        _block_existing(home, attempt, publisher, receipt)
        return
    if receipt["status"] == "ready" and verification == "account-email":
        _advance(home, attempt, "ready-to-publish", now)
        return
    if not _record_receipt(home, attempt, publisher, receipt, now) and receipt["status"] in {
        "submitted", "awaiting_email", "awaiting_badge",
    }:
        values = {"provider_id": receipt["submission_id"]} if receipt.get("submission_id") else {}
        if verification in {"account-email", "domain-email", "maker-email"}:
            _advance(home, attempt, "awaiting-verification", now + 20, **values)
        else:
            _advance(home, attempt, "queued", now + 3600, **values)


def _check_email(home: Path, attempt: dict, publisher: str, provider, now: int) -> None:
    attempt = _advance(home, attempt, "verifying", now + _LEASE_SECONDS)
    if attempt is None:
        return
    try:
        verified = provider.verify_from_inbox(
            attempt["connected_account_id"], attempt["mailbox"], attempt["product_url"],
            attempt["submission_started_at"], attempt["provider_id"],
        )
    except DirectoryProviderError as error:
        if error.needs_action:
            _block_delivery(home, attempt, publisher, "directory-requirement", str(error), next_step=error.next_step)
        elif not error.may_have_written:
            _advance(home, attempt, "awaiting-verification", now + 120, detail="mailbox-check-unavailable")
        return
    account_verified = verified and DIRECTORY_ROUTES[attempt["platform"]].verification == "account-email"
    state = "ready-to-publish" if account_verified else "verifying" if verified else "awaiting-verification"
    _advance(home, attempt, state, now if state == "ready-to-publish" else now + 45, detail=None)


def _publish_after_email(home: Path, attempt: dict, publisher: str, draft: dict, provider, receipt: dict, now: int) -> None:
    if receipt["status"] != "missing":
        if receipt["status"] in {"live", "queued", "existing"}:
            _block_existing(home, attempt, publisher, receipt)
        else:
            _advance(home, attempt, "ready-to-publish", now + 300, detail="provider-status-uncertain")
        return
    provider.mailbox(attempt["mailbox"], attempt["connected_account_id"])
    attempt = _advance(home, attempt, "publishing-listing", now + _LEASE_SECONDS, submission_started_at=now)
    if attempt is None:
        return
    title, text, options = _listing_copy(draft)
    try:
        result = provider.publish(attempt["product_url"], attempt["mailbox"], title, text, **options)
    except DirectoryProviderError as error:
        if not error.needs_action:
            raise
        _block_delivery(home, attempt, publisher, "directory-requirement", str(error), next_step=error.next_step)
        return
    if result["status"] == "existing":
        _block_existing(home, attempt, publisher, result)
    else:
        _record_receipt(home, attempt, publisher, result, now)


def _read_status(attempt: dict, draft: dict, provider) -> dict:
    scope = DIRECTORY_ROUTES[attempt["platform"]].status_scope
    state = attempt["state"]
    options = {}
    if scope == "contact" or (scope == "account" and state in {"publishing-listing", "queued"}):
        options = {"email": attempt["mailbox"]}
    elif scope in {"content", "pinned-content", "launch"}:
        options = {"email": attempt["mailbox"], "name": draft["content"]["title"], "description": draft["content"]["text"]}
        if scope == "pinned-content":
            options["account_id"] = attempt["connected_account_id"]
        if scope == "launch":
            options["launch_date"] = attempt.get("launch_date")
    return provider.status(attempt["product_url"], attempt["provider_id"], **options)


def _verify_badge_after_screening(home: Path, attempt: dict, publisher: str, draft: dict, provider, receipt: dict, now: int) -> None:
    if attempt["state"] == "verifying":
        if now - attempt["submission_started_at"] >= _EMAIL_WINDOW:
            _block_delivery(home, attempt, publisher, "badge-verification-uncertain",
                            "The directory has not confirmed the badge. Check the existing submission.")
        else:
            _advance(home, attempt, "verifying", now + 300, detail="waiting-for-badge-verification")
        return
    provider_id = receipt.get("submission_id")
    if not provider_id:
        _advance(home, attempt, "queued", now + 300, detail="awaiting-provider-status")
        return
    attempt = _advance(home, attempt, "verifying", now + _LEASE_SECONDS,
                       provider_id=provider_id, submission_started_at=now)
    if attempt is None:
        return
    try:
        result = provider.verify_badge(attempt["product_url"], attempt["mailbox"],
                                       draft["content"]["title"], draft["content"]["text"], provider_id)
    except DirectoryProviderError as error:
        if error.needs_action:
            _block_delivery(home, attempt, publisher, "directory-requirement", str(error), next_step=error.next_step)
        elif not error.may_have_written:
            _advance(home, attempt, "queued", now + 300, detail="badge-check-unavailable")
        return
    _record_receipt(home, attempt, publisher, result, now)


def reconcile_attempt(home: Path, attempt: dict, *, provider=None, now: int) -> None:
    """Claim due work before calling providers. A started write is followed by status reads."""
    attempt = _advance(home, attempt, attempt["state"], now + _LEASE_SECONDS)
    if attempt is None:
        return
    publisher, draft = _approved_claim(home, attempt)
    if draft["status"] in {"published", "failed"}:
        _settled(home, attempt, draft)
        return
    platform, state = attempt["platform"], attempt["state"]
    route = DIRECTORY_ROUTES[platform]
    if state != "queued" and now - attempt["created_at"] >= _MAX_FOLLOWUP:
        _block_delivery(home, attempt, publisher, "provider-followup-expired",
                        f"{route.name} did not confirm the listing within the follow-up window.")
        return
    provider = _provider(home, platform) if provider is None else provider
    try:
        receipt = _read_status(attempt, draft, provider)
    except DirectoryProviderError as error:
        if not error.needs_action:
            raise
        _block_delivery(home, attempt, publisher, "directory-requirement", str(error), next_step=error.next_step)
        return
    if state == "prepared":
        _initial_submit(home, attempt, publisher, draft, provider, receipt, now)
        return
    if state == "ready-to-publish":
        _publish_after_email(home, attempt, publisher, draft, provider, receipt, now)
        return
    if route.verification == "account-email" and state in {"submitting", "awaiting-verification", "verifying"}:
        if receipt["status"] in {"live", "queued", "existing"}:
            _block_existing(home, attempt, publisher, receipt)
        elif now - attempt["submission_started_at"] >= _EMAIL_WINDOW:
            _block_delivery(home, attempt, publisher, "email-verification-expired", f"{route.name} did not confirm email verification.")
        else:
            _check_email(home, attempt, publisher, provider, now)
        return
    if _record_receipt(home, attempt, publisher, receipt, now):
        return
    if route.verifies_badge and receipt["status"] == "awaiting_badge":
        _verify_badge_after_screening(home, attempt, publisher, draft, provider, receipt, now)
        return
    elapsed = now - attempt["submission_started_at"]
    pending = receipt["status"] in {"submitted", "awaiting_email"}
    if (route.verification == "badge" and state == "unknown" and receipt["status"] == "missing"
            and elapsed < _BADGE_REVIEW_WINDOW):
        # The sent form sits in the directory's badge queue. Check hourly on the first day, then daily.
        _advance(home, attempt, "unknown", now + (3600 if elapsed < _EMAIL_WINDOW else _EMAIL_WINDOW),
                 detail="awaiting-directory-badge-check")
        return
    if (route.verification == "badge" and state == "unknown" and receipt["status"] == "missing"):
        _block_delivery(home, attempt, publisher, "badge-review-expired",
                        f"{route.name} did not publish the listing within 21 days of the form. Check the badge on the "
                        "site and the directory before sending again.", next_step="manual")
        return
    if (state in {"submitting", "unknown", "publishing-listing"} and elapsed >= _SEND_CONFIRMATION_WINDOW
            and (not pending or route.verification not in {"domain-email", "maker-email"})):
        _block_delivery(home, attempt, publisher, "submission-outcome-uncertain",
                        f"{route.name} did not confirm the submission. Check the directory before sending again.")
    elif state in {"submitting", "unknown", "awaiting-verification", "verifying"} and elapsed >= _EMAIL_WINDOW:
        _block_delivery(home, attempt, publisher, "email-verification-expired",
                        f"{route.name} did not confirm email verification. Check the listing in the directory.")
    elif (route.verification in {"domain-email", "maker-email"} and state in {"submitting", "awaiting-verification", "unknown"}
          and pending):
        _check_email(home, attempt, publisher, provider, now)
    elif state == "verifying":
        _advance(home, attempt, "verifying", now + 300, detail="waiting-for-provider-verification")
    else:
        _advance(home, attempt, "unknown" if state == "submitting" else state, now + 300, detail="awaiting-provider-status")



def note_failed_check(home: Path, publication_id: str) -> None:
    """Count failed follow-ups in a row, so Approvals can say OMA is retrying instead of looking quietly stalled."""
    try:
        current = ledger.get(home, publication_id)
        if current and current["state"] not in {"live", "blocked", "failed"}:
            failures = re.fullmatch(r"check-failed-(\d+)", current.get("detail") or "")
            count = min(int(failures.group(1)) + 1 if failures else 1, 9999)
            ledger.update(home, publication_id, expected_state=current["state"], expected_version=current["version"],
                          state=current["state"], next_check_at=current["next_check_at"], detail=f"check-failed-{count}")
    except (OSError, ValueError, sqlite3.Error):
        pass

class DirectoryRecoveryWorker:
    """Resume approved submissions and Gmail checks without a running chat or browser."""

    def __init__(self, home: Path):
        self._stop = Event()
        self._thread = Thread(target=self._loop, args=(home,), name="oma-directory-recovery", daemon=True)
        self._thread.start()

    def _loop(self, home: Path) -> None:
        while not self._stop.is_set():
            try:
                for attempt in ledger.due(home, int(time()), limit=5):
                    if self._stop.is_set():
                        return
                    try:
                        reconcile_attempt(home, attempt, now=int(time()))
                    except (DirectoryProviderError, OSError, ValueError, sqlite3.Error):
                        # The durable check lease expires. Provider error text may contain private URLs or codes.
                        _LOG.debug("Directory follow-up remains pending for %s.", attempt["publication_id"])
                        note_failed_check(home, attempt["publication_id"])
            except (OSError, ValueError, sqlite3.Error):
                _LOG.warning("Directory follow-up could not read workspace state.")
            self._stop.wait(20)

    def stop(self) -> None:
        self._stop.set()
        self._thread.join()
