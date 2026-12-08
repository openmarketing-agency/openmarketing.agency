"""Find where the product is already listed before a campaign drafts anything for a directory.

A fresh campaign knows nothing about listings made earlier, by hand or by another tool. Before a batch is drafted,
each candidate directory is checked: first against every submission OMA already made for the product, in any
campaign; then by the directory's own lookup where its route has one; otherwise by the researcher searching the
directory and recording what it found. A directory that already lists the product gets no new draft. It waits in the
update queue, which the campaign works through once every new listing is done.

Directories OMA does not list on are recorded too: paid-only listings, kept for one question once every free listing
is done, and directories that sign in only with Google or GitHub, which OMA's own inbox account cannot use.
"""

from __future__ import annotations

from datetime import UTC, datetime
import json
import os
import sqlite3
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4

from . import directory_ledger as ledger
from .directory_catalog import get_directory, known_captcha, social_sign_in_only
from .directory_provider import DirectoryProviderError
from .directory_routes import DIRECTORY_ROUTES
from .source import _member, read_mapping

EXISTING = "existing-listings.json"
# Routes whose lookup needs only the product URL, so they can answer before any copy is written.
_URL_LOOKUPS = {"curlship", "shapeless-directory", "toolfound-mcp", "azn8"}
_LISTED = {"live", "queued", "existing", "submitted", "awaiting_email", "awaiting_badge"}
_MAX_RECORDS = 2000
SKIP_REASONS = {"paid": "paid listing only", "sign_in": "signs in only with Google or GitHub",
                "broken": "its own submission form doesn't work",
                "captcha": "needs a person for its CAPTCHA (OMA asks about these once the others are done)"}
_SUBMITTED_STATES = {"submitting", "awaiting-verification", "verifying", "ready-to-publish", "publishing-listing",
                     "queued", "live", "unknown"}
# A blocked attempt counts only when the form went out or the directory already held the product.
_SENT_BLOCKS = {"submission-outcome-uncertain", "existing-provider-record", "badge-review-expired"}


class ExistingListingError(ValueError):
    pass


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def _path(home: Path, campaign_id: str) -> Path:
    from .publications import _campaign

    directory, _config = _campaign(home, campaign_id)
    return directory / EXISTING


def product(home: Path) -> tuple[str, str, str]:
    """The verified product URL, its host, and the brand name a directory would list it under."""
    brand = read_mapping(_member(_member(_member(home, "oma"), "brand"), "config.yaml"))
    website = brand.get("website")
    if not isinstance(website, dict) or website.get("status") != "verified" or not isinstance(website.get("url"), str):
        raise ExistingListingError("Verify the brand's website before checking directories.")
    url = website["url"]
    host = (urlsplit(url).hostname or "").lower().removeprefix("www.")
    return url, host, str(brand.get("name") or host)


def load(home: Path, campaign_id: str) -> dict[str, dict]:
    """Every directory checked so far, keyed by directory id."""
    try:
        records = json.loads(_path(home, campaign_id).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}
    except (OSError, ValueError):
        raise ExistingListingError("The saved listing checks could not be read.") from None
    return {key: value for key, value in records.items() if isinstance(value, dict)} if isinstance(records, dict) else {}


def _save(home: Path, campaign_id: str, records: dict) -> None:
    path = _path(home, campaign_id)
    temporary = path.with_name(f".{path.name}.{uuid4().hex}")
    temporary.write_text(json.dumps(records, indent=2, sort_keys=True), encoding="utf-8")
    os.replace(temporary, path)


def _known(directory_id: str) -> str:
    if directory_id in DIRECTORY_ROUTES:
        return DIRECTORY_ROUTES[directory_id].name
    entry = get_directory(directory_id)
    if entry is None:
        raise ExistingListingError(f"{directory_id} is not a known directory. Add it first with directory-add <url>.")
    return entry["name"]


def record(home: Path, campaign_id: str, directory_id: str, *, listed: bool, url: str | None = None,
           how: str = "searched") -> dict:
    """Save whether a directory already lists the product, and where."""
    name = _known(directory_id)
    if type(listed) is not bool:
        raise ExistingListingError("Say whether the product is listed.")
    if url is not None:
        parsed = urlsplit(url)
        if parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.username or parsed.password:
            raise ExistingListingError("Give the listing's public link.")
    if not listed and url:
        raise ExistingListingError("A directory without the product has no listing link.")
    records = load(home, campaign_id)
    if directory_id not in records and len(records) >= _MAX_RECORDS:
        raise ExistingListingError("Too many listing checks saved.")
    previous = records.get(directory_id) or {}
    entry = {"directory": directory_id, "name": name, "listed": listed, "checked_at": _now(), "how": how}
    if url:
        entry["url"] = url
    if not listed and previous.get("skipped"):
        entry.update({key: previous[key] for key in ("skipped", "detail") if key in previous})
    if previous.get("reviewed_at") and listed:
        entry["reviewed_at"] = previous["reviewed_at"]
    records[directory_id] = entry
    _save(home, campaign_id, records)
    return entry


def skip(home: Path, campaign_id: str, directory_id: str, reason: str, *, detail: str | None = None,
         how: str = "publisher") -> dict:
    """Record that OMA does not list on this directory: paid-only, or Google/GitHub sign-in only."""
    name = _known(directory_id)
    if reason not in SKIP_REASONS:
        raise ExistingListingError("The reason is " + ", ".join(SKIP_REASONS) + ".")
    if detail is not None and (not isinstance(detail, str) or len(detail) > 500 or not detail.isprintable()):
        raise ExistingListingError("Keep the detail to one short line.")
    records = load(home, campaign_id)
    if records.get(directory_id, {}).get("listed"):
        return records[directory_id]
    if directory_id not in records and len(records) >= _MAX_RECORDS:
        raise ExistingListingError("Too many listing checks saved.")
    entry = {"directory": directory_id, "name": name, "listed": False, "skipped": reason, "checked_at": _now(),
             "how": how}
    if detail and detail.strip():
        entry["detail"] = detail.strip()
    records[directory_id] = entry
    _save(home, campaign_id, records)
    return entry


def unskip(home: Path, campaign_id: str, reason: str) -> list[str]:
    """Forget every skip for this reason (the person opted in to those directories), so they can be drafted."""
    records = load(home, campaign_id)
    cleared = [key for key, entry in records.items() if entry.get("skipped") == reason and not entry.get("listed")]
    for key in cleared:
        records.pop(key)
    if cleared:
        _save(home, campaign_id, records)
    return cleared


def mark_reviewed(home: Path, campaign_id: str, directory_id: str, *, outcome: str) -> dict:
    """After the new listings are done: note that an existing listing was checked against the approved copy."""
    if outcome not in ("accurate", "updated", "needs_person"):
        raise ExistingListingError("The outcome is accurate, updated or needs_person.")
    records = load(home, campaign_id)
    entry = records.get(directory_id)
    if not entry or not entry.get("listed"):
        raise ExistingListingError(f"{directory_id} is not recorded as already listing the product.")
    entry.update(reviewed_at=_now(), review=outcome)
    _save(home, campaign_id, records)
    return entry


def submitted(home: Path, campaign_id: str, host: str) -> dict[str, str | None]:
    """Directories OMA already sent this product to, in any campaign, with the listing link when known."""
    found: dict[str, str | None] = {}
    try:
        with ledger._connect(home) as conn:
            rows = conn.execute("SELECT platform, state, detail, listing_url FROM attempts WHERE product_key = ?",
                                (host,)).fetchall() if conn is not None else []
    except (OSError, ValueError, sqlite3.Error):
        rows = []
    for row in rows:
        if row["state"] in _SUBMITTED_STATES or (row["state"] == "blocked" and row["detail"] in _SENT_BLOCKS):
            found[row["platform"]] = row["listing_url"] or found.get(row["platform"])
    from .publications import _campaign
    from .storage import connect_campaign_data

    campaigns = _campaign(home, campaign_id)[0].parent
    for directory in sorted(campaigns.iterdir()) if campaigns.is_dir() else []:
        if not directory.is_dir() or directory.is_symlink():
            continue
        try:
            with connect_campaign_data(directory) as conn:
                rows = conn.execute(
                    "SELECT r.draft, p.result FROM publications p JOIN publication_revisions r "
                    "ON r.publication_id = p.id AND r.revision = p.revision WHERE p.status = 'published'"
                ).fetchall() if conn is not None else []
        except (OSError, ValueError, sqlite3.Error):
            continue
        for row in rows:
            try:
                draft, result = json.loads(row["draft"]), json.loads(row["result"] or "{}")
            except (TypeError, ValueError):
                continue
            if (isinstance(draft, dict) and draft.get("kind") == "directory-listing"
                    and (draft.get("target") or {}).get("id") == host and isinstance(draft.get("platform"), str)):
                url = result.get("url") if isinstance(result, dict) and isinstance(result.get("url"), str) else None
                found[draft["platform"]] = url or found.get(draft["platform"])
    return found


def _captcha_directories(home: Path, campaign_id: str) -> str:
    from .publications import captcha_directories

    return captcha_directories(home, campaign_id)


def check(home: Path, campaign_id: str, directory_ids: list[str], *, inbox: str | None = None) -> list[dict]:
    """Ask each directory whose route can look the product up by its URL; list the rest for a manual search."""
    url, host, brand = product(home)
    skip_captcha = _captcha_directories(home, campaign_id) == "skip"
    records = load(home, campaign_id)
    sent = submitted(home, campaign_id, host)
    results = []
    for directory_id in dict.fromkeys(directory_ids):
        name = _known(directory_id)
        if directory_id in records and (records[directory_id].get("listed") or directory_id not in sent):
            results.append({**records[directory_id], "saved": True})
            continue
        if directory_id in sent:
            link = sent[directory_id]
            results.append(record(home, campaign_id, directory_id, listed=True,
                                  url=link if link and link.startswith(("http://", "https://")) else None,
                                  how="OMA already submitted"))
            continue
        catalog = get_directory(directory_id) or {}
        if directory_id not in DIRECTORY_ROUTES and social_sign_in_only(catalog):
            results.append(skip(home, campaign_id, directory_id, "sign_in", how="catalog",
                                detail="Sign-in: " + ", ".join(catalog.get("sign_in") or [])))
            continue
        if directory_id not in DIRECTORY_ROUTES and skip_captcha and known_captcha(catalog):
            results.append(skip(home, campaign_id, directory_id, "captcha", how="catalog",
                                detail="CAPTCHA: " + str(catalog.get("captcha"))))
            continue
        lookup = directory_id in _URL_LOOKUPS or (directory_id == "nowfound" and inbox)
        if lookup:
            try:
                provider = DIRECTORY_ROUTES[directory_id].connect(home)
                receipt = provider.status(url, email=inbox) if directory_id == "nowfound" else provider.status(url)
            except (DirectoryProviderError, OSError, ValueError):
                receipt = None
            if receipt and receipt.get("status") in _LISTED | {"missing"}:
                listed = receipt["status"] != "missing"
                results.append(record(home, campaign_id, directory_id, listed=listed,
                                      url=receipt.get("listing_url") if listed else None, how="directory lookup"))
                continue
        entry = get_directory(directory_id) or {}
        results.append({"directory": directory_id, "name": name, "listed": None,
                        "search": f"Search {entry.get('website') or name} for {host} and \"{brand}\" (its own search, "
                                  f"then a web search limited to its site). Record what you find."})
    return results


def skipped(home: Path, campaign_id: str, directory_id: str) -> dict | None:
    """The saved record when OMA does not list on this directory, else None."""
    try:
        entry = load(home, campaign_id).get(directory_id)
    except ExistingListingError:
        return None
    return entry if entry and entry.get("skipped") and not entry.get("listed") else None


def sync_submitted(home: Path, campaign_id: str) -> list[dict]:
    """Record every directory OMA already sent the product to as listed, so a fresh start never drafts it again."""
    _url, host, _brand = product(home)
    records = load(home, campaign_id)
    saved = []
    for directory_id, link in submitted(home, campaign_id, host).items():
        if records.get(directory_id, {}).get("listed"):
            continue
        try:
            saved.append(record(home, campaign_id, directory_id, listed=True,
                                url=link if link and link.startswith(("http://", "https://")) else None,
                                how="OMA already submitted"))
        except ExistingListingError:
            continue
    return saved


def already_listed(home: Path, campaign_id: str, directory_id: str) -> dict | None:
    """The saved record when this directory already lists the product, else None."""
    try:
        entry = load(home, campaign_id).get(directory_id)
    except ExistingListingError:
        return None
    return entry if entry and entry.get("listed") else None
