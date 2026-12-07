"""Find where the product is already listed before a campaign drafts anything for a directory.

A fresh campaign knows nothing about listings made earlier, by hand or by another tool. Before a batch is drafted,
each candidate directory is checked: by the directory's own lookup where its route has one, otherwise by the
researcher searching the directory and recording what it found. A directory that already lists the product gets no
new draft. It waits in the update queue, which the campaign works through once every new listing is done.
"""

from __future__ import annotations

from datetime import UTC, datetime
import json
import os
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4

from .directory_catalog import get_directory
from .directory_provider import DirectoryProviderError
from .directory_routes import DIRECTORY_ROUTES
from .source import _member, read_mapping

EXISTING = "existing-listings.json"
# Routes whose lookup needs only the product URL, so they can answer before any copy is written.
_URL_LOOKUPS = {"curlship", "shapeless-directory", "toolfound-mcp", "azn8"}
_LISTED = {"live", "queued", "existing", "submitted", "awaiting_email", "awaiting_badge"}
_MAX_RECORDS = 2000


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
        raise ExistingListingError(f"{directory_id} is not a catalog directory.")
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
    entry = {"directory": directory_id, "name": name, "listed": listed, "checked_at": _now(), "how": how}
    if url:
        entry["url"] = url
    previous = records.get(directory_id) or {}
    if previous.get("reviewed_at") and listed:
        entry["reviewed_at"] = previous["reviewed_at"]
    records[directory_id] = entry
    _save(home, campaign_id, records)
    return entry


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


def check(home: Path, campaign_id: str, directory_ids: list[str], *, inbox: str | None = None) -> list[dict]:
    """Ask each directory whose route can look the product up by its URL; list the rest for a manual search."""
    url, host, brand = product(home)
    records = load(home, campaign_id)
    results = []
    for directory_id in dict.fromkeys(directory_ids):
        name = _known(directory_id)
        if directory_id in records:
            results.append({**records[directory_id], "saved": True})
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


def already_listed(home: Path, campaign_id: str, directory_id: str) -> dict | None:
    """The saved record when this directory already lists the product, else None."""
    try:
        entry = load(home, campaign_id).get(directory_id)
    except ExistingListingError:
        return None
    return entry if entry and entry.get("listed") else None
