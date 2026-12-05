"""Pick the connected account a social publication goes out from.

The agent lists every account connected to the campaign on the platform as ``account_options``. One account
is used whatever its name; among several, the one that matches the brand's name or its verified profile on
that platform is used; otherwise the reviewer chooses in Approvals.
"""

from pathlib import Path
import re
from urllib.parse import urlsplit

from hermes_cli.oma_campaigns.source import read_mapping

CHOICES = ("only", "brand", "choose", "chosen")
_PLATFORM_ALIASES = {"x": {"x", "twitter"}, "google-business-profile": {"google-business-profile", "business_profile"}}


def _plain(value: object) -> str:
    return re.sub(r"[^a-z0-9]", "", value.lower()) if isinstance(value, str) else ""


def _handle(url: object) -> str:
    """The profile name in a profile link, for example ``clozva`` in instagram.com/clozva/."""
    if not isinstance(url, str):
        return ""
    parts = [part for part in urlsplit(url).path.split("/") if part and part not in ("u", "user", "c", "r", "in", "company")]
    return _plain(parts[0].lstrip("@")) if parts else ""


def brand_terms(home: Path, platform: str) -> tuple[set[str], set[str]]:
    """The brand's name, and its verified profile names on this platform, in plain lowercase."""
    try:
        brand = read_mapping(home / "oma" / "brand" / "config.yaml")
    except (OSError, ValueError):
        return set(), set()
    names = {_plain(brand.get("name"))}
    platforms = _PLATFORM_ALIASES.get(platform, {platform})
    handles = {_handle(entry.get("url")) for entry in brand.get("social") or []
               if isinstance(entry, dict) and entry.get("platform") in platforms and entry.get("status") == "verified"}
    return {name for name in names if len(name) >= 3}, {handle for handle in handles if len(handle) >= 3}


def _labels(account: dict) -> set[str]:
    return {label for label in (_plain(account.get("handle")), _plain(account.get("name"))) if label}


def pick(options: list[dict], names: set[str], handles: set[str]) -> tuple[dict | None, str]:
    """The account to use and how it was chosen: ``only``, ``brand``, or ``choose`` when a person must pick."""
    if len(options) == 1:
        return options[0], "only"
    exact = [account for account in options if _labels(account) & (names | handles)]
    if len(exact) == 1:
        return exact[0], "brand"
    if not exact:
        close = [account for account in options
                 if any(term in label for label in _labels(account) for term in names | handles)]
        if len(close) == 1:
            return close[0], "brand"
    return None, "choose"


def resolve(home: Path, draft: object) -> object:
    """Settle ``account`` from ``account_options``; only OMA sets ``account_choice``."""
    if not isinstance(draft, dict):
        return draft
    draft = {key: value for key, value in draft.items() if key != "account_choice"}
    options = draft.get("account_options")
    if not isinstance(options, list) or not options or not all(isinstance(item, dict) for item in options):
        return draft  # The schema reports a malformed list.
    unique = list({item.get("id"): item for item in options}.values())
    account, choice = pick(unique, *brand_terms(home, str(draft.get("platform", ""))))
    draft = {key: value for key, value in draft.items() if key not in ("account", "account_options")}
    if account is None:
        return {**draft, "account_options": unique, "account_choice": choice}
    return {**draft, "account": account, "account_choice": choice}
