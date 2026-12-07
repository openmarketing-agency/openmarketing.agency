"""Read the bundled directory research and find candidate listing venues.

The catalog records observations. Its URLs and access tiers do not authorize a submission.
"""

from copy import deepcopy
from functools import lru_cache
from importlib.resources import files
import json
import re


@lru_cache(maxsize=1)
def _catalog() -> dict:
    resource = files("hermes_cli.oma_campaigns").joinpath("schemas", "directory-catalog.json")
    return json.loads(resource.read_text(encoding="utf-8"))


def load_catalog() -> dict:
    """Return an independent copy of the bundled catalog and excluded venue IDs."""
    return deepcopy(_catalog())


def get_directory(directory_id: str) -> dict | None:
    """Look up an exact candidate ID. Excluded directories cannot be selected."""
    for directory in _catalog()["directories"]:
        if directory["id"] == directory_id:
            return deepcopy(directory)
    return None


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


def match_directories(query: str = "", *, niche: str | None = None, limit: int = 20,
                      automated_only: bool = False, no_captcha: bool = False,
                      skip_social_sign_in: bool = False) -> list[dict]:
    """Find candidates by name or audience, optionally scoped to an exact niche.

    All query words must occur in the name, niche, or accepted audience. Name
    matches come first, then directories with an automatic route or no CAPTCHA,
    so a campaign plans the listings that need no person first; remaining ties
    follow the order of the bundled catalog.
    """
    limit = max(0, min(limit, 100))
    query_words = set(_words(query))
    niche_words = _words(niche) if niche is not None else None
    matches = []
    for directory in _catalog()["directories"]:
        if automated_only and not directory.get("automation"):
            continue
        if no_captcha and not directory.get("automation") and has_captcha(directory):
            continue
        if skip_social_sign_in and not directory.get("automation") and social_sign_in_only(directory):
            continue
        candidate_niche = _words(directory["niche"])
        if niche_words is not None and niche_words != candidate_niche:
            continue
        name = set(_words(directory["name"]))
        audience = set(candidate_niche + _words(directory.get("accepts") or ""))
        if query_words <= name | audience:
            needs_person = not directory.get("automation") and has_captcha(directory)
            matches.append(((len(query_words & name), not needs_person), directory))
    matches.sort(key=lambda match: match[0], reverse=True)
    return deepcopy([directory for _, directory in matches[:limit]])
