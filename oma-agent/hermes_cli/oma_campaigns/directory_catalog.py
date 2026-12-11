"""Read the bundled directory research and find candidate listing venues.

The catalog records observations. Its URLs and access tiers do not authorize a submission.
A campaign can also add any other directory that accepts the product (one that is missing
from the catalog, or one the catalog left out); an added directory is delivered through the
browser like a catalog entry.
"""

from copy import deepcopy
from datetime import datetime, timezone
from functools import lru_cache
from importlib.resources import files
import json
import os
from pathlib import Path
import re
from urllib.parse import urlsplit
from uuid import uuid4

from hermes_constants import get_default_hermes_root

ADDED_DIRECTORIES = "directory-additions.json"


@lru_cache(maxsize=1)
def _catalog() -> dict:
    resource = files("hermes_cli.oma_campaigns").joinpath("schemas", "directory-catalog.json")
    return json.loads(resource.read_text(encoding="utf-8"))


def load_catalog() -> dict:
    """Return an independent copy of the bundled catalog and excluded venue IDs."""
    return deepcopy(_catalog())


def get_directory(directory_id: str) -> dict | None:
    """Look up an exact candidate ID: a catalog entry, or a directory a campaign added."""
    for directory in _catalog()["directories"]:
        if directory["id"] == directory_id:
            return deepcopy(directory)
    return added_directories().get(directory_id)


def excluded(directory_id: str) -> bool:
    """Whether the catalog left this directory out and no campaign has added it back."""
    return (directory_id in {item.get("id") for item in _catalog().get("excluded", [])}
            and directory_id not in added_directories())


def _added_path() -> Path:
    return get_default_hermes_root() / "oma" / ADDED_DIRECTORIES


def added_directories() -> dict[str, dict]:
    """Directories campaigns added beyond the catalog, by ID."""
    try:
        data = json.loads(_added_path().read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}
    except (OSError, ValueError):
        raise ValueError("The added directories could not be read.") from None
    return {key: value for key, value in data.items() if isinstance(value, dict)} if isinstance(data, dict) else {}


def _https(url: object, what: str) -> tuple[str, str]:
    try:
        parts = urlsplit(url) if isinstance(url, str) and len(url) <= 500 and url.isprintable() else None
    except ValueError:
        parts = None
    host = (parts.hostname or "") if parts else ""
    if (not parts or parts.scheme != "https" or "." not in host or parts.username or parts.password
            or parts.port not in (None, 443) or any(char.isspace() for char in url)):
        raise ValueError(f"Give the {what} as a public https:// address.")
    return url, host.removeprefix("www.")


def add_directory(url: str, *, name: str | None = None, submission_url: str | None = None,
                  notes: str | None = None, domain_rating: int | None = None, cost: str = "unknown") -> dict:
    """Add a directory that is not in the catalog, or one the catalog left out, so OMA can list there."""
    url, host = _https(url, "directory's address")
    submit = _https(submission_url, "submit page")[0] if submission_url else url
    directory_id = re.sub(r"[^a-z0-9]+", "-", host.lower()).strip("-")
    for directory in _catalog()["directories"]:
        if directory["id"] == directory_id:
            return deepcopy(directory)
    label = (name or host).strip()
    if not label or len(label) > 120 or not label.isprintable():
        raise ValueError("Give the directory's name in at most 120 characters.")
    if notes is not None and (len(notes) > 500 or not notes.isprintable()):
        raise ValueError("Keep the notes to one line of at most 500 characters.")
    if domain_rating is not None and (type(domain_rating) is not int or not 0 <= domain_rating <= 100):
        raise ValueError("Give the Domain Rating as a whole number from 0 to 100.")
    if cost not in COSTS:
        raise ValueError(f"Give the cost as one of: {', '.join(COSTS)}.")
    entry = {"id": directory_id, "name": label, "website": f"https://{urlsplit(url).hostname}/",
             "submission_url": submit, "niche": "Added by a campaign", "accepts": "", "access_tier": "public",
             "cost": cost, "domain_rating": domain_rating, "sign_in": [], "captcha": "Not checked",
             "account_requirements": [],
             "agent_api": None, "notes": notes or "", "added": True,
             "evidence": {"checked_on": datetime.now(timezone.utc).date().isoformat(), "url": submit,
                          "source": "added by a campaign"}}
    path = _added_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    additions = added_directories()
    additions[directory_id] = {**additions.get(directory_id, {}), **entry}
    temporary = path.with_name(f".{path.name}.{uuid4().hex}")
    temporary.write_text(json.dumps(additions, indent=2, sort_keys=True), encoding="utf-8")
    os.replace(temporary, path)
    return deepcopy(additions[directory_id])


def has_captcha(directory: dict) -> bool:
    """Whether the research saw a CAPTCHA or bot check, or could not rule one out, on the way to submitting."""
    return str(directory.get("captcha") or "None seen").strip().casefold() not in ("none seen", "none", "")


_SOCIAL_SIGN_IN = {"google", "github"}


def social_sign_in_only(directory: dict) -> bool:
    """Whether the research saw only Google or GitHub sign-in, which OMA's own inbox account cannot use."""
    methods = {str(method).strip().casefold() for method in directory.get("sign_in") or []}
    return bool(methods) and methods <= _SOCIAL_SIGN_IN


def _words(value: str) -> list[str]:
    return re.findall(r"[^\W_]+", value.casefold())


# Listing groups in the order a plan works through them: a free listing with no badge goes through on its own; one
# whose cost isn't confirmed yet is checked on its live page; a badge listing waits for a pull request on the site.
LISTING_GROUPS = {"free": (0, "Free, no badge"), "unknown": (1, "Free tier not confirmed"),
                  "free_with_badge": (2, "Free with a badge")}
COSTS = tuple(LISTING_GROUPS)


def listing_group(directory: dict) -> tuple[int, str]:
    return LISTING_GROUPS.get(directory.get("cost"), LISTING_GROUPS["unknown"])


# Domain Rating bands a plan groups directories by, highest first.
DR_TIERS = ((70, "DR 70+"), (50, "DR 50-69"), (30, "DR 30-49"), (0, "DR under 30"))


def domain_rating(directory: dict) -> int | None:
    rating = directory.get("domain_rating")
    return rating if type(rating) is int and 0 <= rating <= 100 else None


def dr_tier(directory: dict) -> str:
    """The Domain Rating band a plan groups this directory in; a directory with no known rating comes last."""
    rating = domain_rating(directory)
    if rating is None:
        return "DR unknown"
    return next(label for floor, label in DR_TIERS if rating >= floor)


def match_directories(query: str = "", *, niche: str | None = None, limit: int = 20,
                      automated_only: bool = False, min_dr: int | None = None,
                      skip_social_sign_in: bool = False) -> list[dict]:
    """Find candidates by name or audience, optionally scoped to an exact niche.

    Searches the bundled catalog and the directories campaigns added. All query words must occur in the
    name, niche, or accepted audience. Name matches come first, then the listing group (free with no badge,
    then free tier not confirmed, then free with a badge), then the highest Domain Rating; a directory with no
    known rating comes last in its group. A CAPTCHA does not change the order: the publisher clears it in
    Camofox. Each result carries its ``listing_group`` and ``dr_tier``.
    """
    limit = max(0, min(limit, 100))
    query_words = set(_words(query))
    niche_words = _words(niche) if niche is not None else None
    catalog_ids = {directory["id"] for directory in _catalog()["directories"]}
    added = [entry for key, entry in added_directories().items() if key not in catalog_ids]
    matches = []
    for directory in [*_catalog()["directories"], *added]:
        if automated_only and not directory.get("automation"):
            continue
        rating = domain_rating(directory)
        if min_dr is not None and (rating is None or rating < min_dr):
            continue
        if skip_social_sign_in and not directory.get("automation") and social_sign_in_only(directory):
            continue
        candidate_niche = _words(directory.get("niche") or "")
        if niche_words is not None and niche_words != candidate_niche:
            continue
        name = set(_words(directory.get("name") or ""))
        audience = set(candidate_niche + _words(directory.get("accepts") or ""))
        if query_words <= name | audience:
            group = listing_group(directory)[0]
            matches.append(((-len(query_words & name), group, -(rating if rating is not None else -1)), directory))
    matches.sort(key=lambda match: match[0])
    return deepcopy([{**directory, "listing_group": listing_group(directory)[1], "dr_tier": dr_tier(directory)}
                     for _, directory in matches[:limit]])
