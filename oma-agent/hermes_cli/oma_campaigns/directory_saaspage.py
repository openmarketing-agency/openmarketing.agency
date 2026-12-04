"""Submit approved free SaaS Page listings through its documented Agent API.

An operator provisions a venue key for the approved mailbox once. Pending submissions
remain queued until the exact public product page confirms the launch.
"""

from datetime import date
from html.parser import HTMLParser
import json
from pathlib import Path
import re
from urllib.parse import urlsplit

import httpx2

from hermes_cli.oma_workspace.external_mcp import _private_diagnostics
from hermes_cli.oma_workspace.integration_bindings import _read_private, private_directory
from tools.mcp_approved_http import approved_https_url
from utils import atomic_write_text

from .directory_provider import DirectoryGmail, DirectoryProviderError

_ORIGIN = "https://www.saaspa.ge"
_AGENT_PATH = "/api/agent/launch"
_PRODUCT_PATH = "/product/"
_PUBLIC_ID = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}\Z")
_KEY = re.compile(r"sp_live_[a-zA-Z0-9_-]{8,200}\Z")
_EMAIL = re.compile(r"[^@\s<>\x00-\x1f]{1,64}@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,63}\Z")
_TEXT_LIMITS = {"tagline": (10, 180), "description": (50, 500), "longDescription": (200, 5000)}
_ENUMS = {
    "productType": ("Web App", "Mobile App", "Desktop App", "API/SDK", "Browser Extension", "CLI Tool",
                    "Plugin", "Theme", "Template", "Library", "Framework", "Other"),
    "pricingModel": ("Free", "Freemium", "One-time purchase", "Subscription", "Enterprise", "Open Source", "Other"),
    "developmentStage": ("Idea/Concept", "In Development", "Beta", "MVP", "Live", "Growing", "Established"),
}
_REQUIRED = set(_TEXT_LIMITS) | _ENUMS.keys() | {"logo", "images", "category", "tags", "hasFreePlan", "weekStart"}
_OPTIONAL = {"alternatives", "promoCode", "makerCountry"}
_MAX_RESPONSE = 2 * 1024 * 1024


def _key_path(home: Path) -> Path:
    return private_directory(home) / "directory-saaspage.json"


def save_api_key(home: Path, key: str, email: str) -> None:
    """Save an operator-created Agent API key for the stated Gmail address."""
    if (not isinstance(key, str) or not _KEY.fullmatch(key)
            or not isinstance(email, str) or len(email) > 254 or not _EMAIL.fullmatch(email)):
        raise ValueError("Enter a SaaS Page Agent API key and the Gmail address used to create it.")
    atomic_write_text(_key_path(home), json.dumps({"email": email.lower(), "key": key}), mode=0o600, fsync_dir=True)


def _listing_fields(pairs):
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("Duplicate listing fields.")
    return fields


def _text(value: object, minimum: int, maximum: int) -> bool:
    return isinstance(value, str) and minimum <= len(value.strip()) <= len(value) <= maximum


def _string_list(value: object, minimum: int, maximum: int, text_min: int, text_max: int) -> bool:
    return isinstance(value, list) and minimum <= len(value) <= maximum and all(
        _text(item, text_min, text_max) for item in value
    )


def _day(value: object) -> date | None:
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        return None
    try:
        return date.fromisoformat(value)
    except ValueError:
        return None


def validate_details(description: str, url: str) -> dict:
    """Decode the exact reviewed Agent API fields and reject any billing or dry-run overrides."""
    try:
        data = json.loads(description, object_pairs_hook=_listing_fields)
    except (TypeError, ValueError, RecursionError):
        raise ValueError("SaaS Page requires the reviewed Agent API listing fields as JSON.") from None
    if not isinstance(data, dict) or not _REQUIRED <= data.keys() <= _REQUIRED | _OPTIONAL:
        raise ValueError("SaaS Page needs the documented listing fields without routing or billing overrides.")
    for field, bounds in _TEXT_LIMITS.items():
        if not _text(data[field], *bounds):
            raise ValueError(f"SaaS Page requires a valid {field}.")
    if "\n" in data["tagline"] or "\r" in data["tagline"]:
        raise ValueError("SaaS Page requires a one-line tagline.")
    if not isinstance(data["images"], list) or not 1 <= len(data["images"]) <= 5 or any(
        not approved_https_url(value, (value,)) for value in (url, data["logo"], *data["images"])
    ):
        raise ValueError("SaaS Page requires HTTPS URLs for the product, logo, and one to five screenshots.")
    if not _text(data["category"], 1, 80) or not _string_list(data["tags"], 3, 10, 2, 30):
        raise ValueError("SaaS Page requires a category and three to ten tags.")
    if type(data["hasFreePlan"]) is not bool or any(data[field] not in values for field, values in _ENUMS.items()):
        raise ValueError("SaaS Page requires its supported product type, pricing model, and development stage.")
    if data["weekStart"] != "next-open":
        week = _day(data["weekStart"])
        if week is None or week.weekday() != 0:
            raise ValueError("SaaS Page requires the next open week or an explicit Monday date.")
    if ("alternatives" in data and not _string_list(data["alternatives"], 0, 5, 1, 60)
            or any(field in data and not _text(data[field], 1, 100) for field in ("promoCode", "makerCountry"))):
        raise ValueError("SaaS Page received invalid optional listing fields.")
    return data


def _receipt_id(public_url: object) -> str | None:
    if not isinstance(public_url, str):
        return None
    for prefix in (_ORIGIN + _PRODUCT_PATH, "https://saaspa.ge" + _PRODUCT_PATH, _PRODUCT_PATH):
        if public_url.startswith(prefix):
            identifier = public_url.removeprefix(prefix)
            return identifier if _PUBLIC_ID.fullmatch(identifier) else None
    return None


def _create_receipt(data: dict) -> dict:
    created = data.get("data") if isinstance(data.get("data"), dict) else data
    product = created.get("product") if isinstance(created.get("product"), dict) else {}
    identifier = next((value for value in (
        _receipt_id(created.get("productUrl")), _receipt_id(created.get("url")), _receipt_id(product.get("url")),
        created.get("productId"), product.get("id"), created.get("id"),
    ) if isinstance(value, str) and _PUBLIC_ID.fullmatch(value)), None)
    if identifier is None:
        raise DirectoryProviderError("SaaS Page accepted the request without a verifiable listing receipt.",
                                     may_have_written=True)
    launch = next((day for value in (created.get("weekStart"), created.get("launchWeek"), product.get("weekStart"))
                   if (day := _day(value)) is not None), None)
    return {"status": "queued", "submission_id": identifier,
            **({"launch_date": launch.isoformat()} if launch else {})}


class _PublicListing(HTMLParser):
    """Match the provider's canonical page, launched marker, and approved product website."""

    def __init__(self, canonical: str, product_url: str):
        super().__init__()
        self.requested_url = canonical
        self.hostname = (urlsplit(product_url).hostname or "").removeprefix("www.")
        self.canonical = self.launched = self.product_link = False

    def handle_starttag(self, tag, attrs):
        data = dict(attrs)
        if tag == "link" and data.get("rel") == "canonical":
            self.canonical |= data.get("href") == self.requested_url
        if tag == "meta" and data.get("name") == "description":
            self.launched |= (data.get("content") or "").endswith("Launched on Saaspa.ge.")
        if tag == "a" and (href := data.get("href", "")):
            try:
                parsed = urlsplit(href)
                self.product_link |= (parsed.scheme == "https" and not parsed.username and not parsed.password
                                      and (parsed.hostname or "").removeprefix("www.") == self.hostname)
            except ValueError:
                pass


class SaasPageProvider(DirectoryGmail):
    """Use the approved SaaS Page account key without exposing it to the campaign agent."""

    def __init__(self, home: Path, *, transport=None):
        super().__init__(home)
        self._transport = transport

    def _headers(self, email: str) -> dict:
        try:
            data = json.loads(_read_private(_key_path(self.home), limit=1024) or "{}")
        except (OSError, ValueError, RecursionError):
            data = {}
        if (not isinstance(data, dict) or data.get("email") != email.lower()
                or not isinstance(data.get("key"), str) or not _KEY.fullmatch(data["key"])):
            raise DirectoryProviderError("Set a SaaS Page Agent API key for this approved Gmail address.",
                                         needs_action=True)
        return {"Authorization": "Bearer " + data["key"]}

    def _request(self, method: str, path: str, *, headers=None, payload=None) -> tuple[int, bytes]:
        may_write = method == "POST" and not (payload or {}).get("dryRun")
        try:
            with _private_diagnostics(), httpx2.Client(
                base_url=_ORIGIN, timeout=12, trust_env=False, follow_redirects=False, transport=self._transport,
                headers={"Accept-Encoding": "identity"},
            ) as client, client.stream(method, path, headers=headers, json=payload) as response:
                if response.is_redirect or response.headers.get("content-encoding", "identity").lower() != "identity":
                    raise ValueError("Unexpected SaaS Page response.")
                data = bytearray()
                for part in response.iter_raw():
                    if len(data) + len(part) > _MAX_RESPONSE:
                        raise ValueError("Large SaaS Page response.")
                    data.extend(part)
                return response.status_code, bytes(data)
        except (httpx2.HTTPError, OSError, ValueError):
            raise DirectoryProviderError("SaaS Page did not return a usable response.", may_have_written=may_write) from None

    @staticmethod
    def _payload(url: str, name: str, description: str) -> dict:
        if not _text(name, 2, 60):
            raise DirectoryProviderError("SaaS Page requires a product name of 2 to 60 characters.", needs_action=True)
        return {"name": name, "url": url, **validate_details(description, url)}

    def _launch(self, payload: dict, email: str, *, dry_run: bool) -> dict:
        code, raw = self._request("POST", _AGENT_PATH, headers=self._headers(email),
                                  payload={**payload, "dryRun": True} if dry_run else payload)
        if code in (401, 403):
            raise DirectoryProviderError("SaaS Page rejected the saved Agent API key.", needs_action=True)
        if code == 429:
            raise DirectoryProviderError("SaaS Page is temporarily rate limited.")
        try:
            data = json.loads(raw)
        except (ValueError, RecursionError):
            data = {}
        if not isinstance(data, dict):
            data = {}
        errors = data.get("fieldErrors")
        if code == 409 or (isinstance(errors, dict) and "already listed" in str(errors.get("url", "")).lower()):
            return {"status": "existing"}
        if code in (400, 422) or (dry_run and errors):
            raise DirectoryProviderError("SaaS Page rejected the reviewed fields or free launch week.", needs_action=True)
        if dry_run:
            if code == 200 and data.get("ok") is True:
                return {"status": "missing"}
        elif (code in (200, 201, 202) and data.get("ok") is not False and data.get("success") is not False
              and (data.get("ok") is True or data.get("success") is True or code in (201, 202))):
            return _create_receipt(data)
        raise DirectoryProviderError("SaaS Page did not confirm the request.", may_have_written=not dry_run)

    def status(self, url, submission_id=None, *, email, name, description) -> dict:
        """Use a nonmutating dry run before submission or verify a known public receipt."""
        if submission_id is None:
            return self._launch(self._payload(url, name, description), email, dry_run=True)
        if not isinstance(submission_id, str) or not _PUBLIC_ID.fullmatch(submission_id):
            raise DirectoryProviderError("The SaaS Page listing identifier is invalid.", needs_action=True)
        path = _PRODUCT_PATH + submission_id
        code, raw = self._request("GET", path)
        if code in (404, 410):
            return {"status": "queued", "submission_id": submission_id}
        if code != 200:
            raise DirectoryProviderError("SaaS Page did not return the public listing.")
        page = _PublicListing(_ORIGIN + path, url)
        page.feed(raw.decode(errors="replace"))
        page.close()
        if page.canonical and page.launched and page.product_link:
            return {"status": "live", "submission_id": submission_id, "listing_url": _ORIGIN + path}
        return {"status": "queued", "submission_id": submission_id}

    def submit(self, url, email, name, description) -> dict:
        """Create a free review submission after current server-side validation."""
        payload = self._payload(url, name, description)
        if self._launch(payload, email, dry_run=True)["status"] != "missing":
            return {"status": "existing"}
        return self._launch(payload, email, dry_run=False)
