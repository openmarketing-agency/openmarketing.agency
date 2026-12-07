"""Read the bundled product launch boards OMA launches on.

Launches are kept apart from directory listings: a launch goes live on a launch day and
gets its own public launch page. Some boards have an API route shared with directory
delivery (Toolfound, SaaS Page); the rest are delivered in the publisher's browser.
"""

from copy import deepcopy
from functools import lru_cache
from importlib.resources import files
import json

LAUNCH_KIND = "product-launch"
LISTING_KIND = "directory-listing"
# Publication kinds delivered through directory routes or the publisher's browser.
SUBMISSION_KINDS = frozenset((LISTING_KIND, LAUNCH_KIND))


@lru_cache(maxsize=1)
def _catalog() -> dict:
    resource = files("hermes_cli.oma_campaigns").joinpath("schemas", "launch-catalog.json")
    return json.loads(resource.read_text(encoding="utf-8"))


def launches() -> list[dict]:
    """Every launch board, in the order a campaign plans them."""
    return deepcopy(_catalog()["launches"])


def get_launch(platform: str) -> dict | None:
    for entry in _catalog()["launches"]:
        if entry["id"] == platform:
            return deepcopy(entry)
    return None


def is_launch(platform: object) -> bool:
    return isinstance(platform, str) and any(entry["id"] == platform for entry in _catalog()["launches"])


def browser_launch(platform: object) -> dict | None:
    """The catalog entry for a launch board the publisher delivers in its browser."""
    entry = get_launch(platform) if isinstance(platform, str) else None
    return entry if entry is not None and entry["route"] == "browser" else None


def is_submission(draft: dict) -> bool:
    """A directory listing or a product launch, which share the directory delivery path."""
    return isinstance(draft, dict) and draft.get("kind") in SUBMISSION_KINDS


def submission_label(kind: object) -> str:
    return "product launch" if kind == LAUNCH_KIND else "directory listing"


def check_platform(draft: dict) -> None:
    """Keep launches and directory listings apart: each kind names a platform of its own catalog."""
    platform = draft.get("platform")
    if draft.get("kind") == LAUNCH_KIND and not is_launch(platform):
        raise ValueError("Launch on a board from the launch catalog (hermes --run-module hermes_cli.oma_campaigns "
                         "launches).")
    if draft.get("kind") == LISTING_KIND and browser_launch(platform) is not None:
        raise ValueError(f"{get_launch(platform)['name']} is a launch board. Save it as kind product-launch.")


def match_launches(*, no_person: bool = False) -> list[dict]:
    """The launch boards with what each needs, the ones that need no person first."""
    rows = []
    for entry in _catalog()["launches"]:
        if no_person and entry["person_steps"]:
            continue
        rows.append({key: entry[key] for key in (
            "id", "name", "route", "delivery", "connect", "cost", "captcha", "account_requirements", "launch_day",
            "launch_url", "person_steps", "copy", "rules",
        ) if key in entry})
    rows.sort(key=lambda row: (bool(row["person_steps"]), row["route"] != "api"))
    return deepcopy(rows)
