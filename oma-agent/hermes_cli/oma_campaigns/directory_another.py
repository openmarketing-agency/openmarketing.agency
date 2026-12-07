"""Submit reviewed free listings through Another Directory's public agent API.

Delivery requires a backlink badge already present on the approved product site.
Only public listing receipts leave the adapter.
"""

from html.parser import HTMLParser
from ipaddress import IPv4Address
import json
import re
import socket
from urllib.parse import urlsplit, urlunsplit

import anyio
import httpx

from tools.mcp_approved_http import ApprovedEndpoint, approved_http_client, approved_https_url
from .directory_provider import DirectoryGmail, DirectoryProviderError

_ORIGIN = "https://another.directory"
_LISTING = re.compile(r"/tools/([a-z0-9]+(?:-[a-z0-9]+)*)/?\Z")
_CATEGORY = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*\Z")
_FIELDS = {"tagline", "summary", "what_it_does", "who_its_for", "highlights", "pricing_model", "category", "tags"}
_MODELS = {"free", "freemium", "free_trial", "paid", "open_source", "unknown"}
_MAX_BODY = 1024 * 1024


def _host(url: str) -> str:
    return (urlsplit(url).hostname or "").removeprefix("www.")


def on_product_host(page: str, url: str) -> str:
    """The badge page on the product URL's exact host.

    A draft can name ``precertly.site`` while the site answers on ``www.precertly.site``, or the reverse. The other
    form only redirects, and badge checks follow no redirects, so they would fail on every follow-up.
    """
    return urlunsplit(urlsplit(page)._replace(netloc=urlsplit(url).netloc))


def _listing_fields(pairs):
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("Duplicate listing fields.")
    return fields


def validate_details(description: str, url: str) -> dict:
    """Return validated vendor fields for the exact reviewed listing description."""
    try:
        fields = json.loads(description, object_pairs_hook=_listing_fields)
    except (TypeError, ValueError, RecursionError):
        raise ValueError("Another Directory needs the reviewed listing details as JSON.") from None
    if not isinstance(fields, dict) or not _FIELDS <= fields.keys() <= _FIELDS | {"badge_url"}:
        raise ValueError("Another Directory needs the reviewed listing details and an optional badge URL.")
    limits = {"tagline": (20, 90), "summary": (120, 320), "what_it_does": (280, 1400), "who_its_for": (100, 700)}
    for name, (minimum, maximum) in limits.items():
        value = fields[name]
        if not isinstance(value, str) or not minimum <= len(value.strip()) <= maximum:
            raise ValueError(f"Another Directory requires {name} to be {minimum} to {maximum} characters.")
    if "\n" in fields["tagline"] or "\r" in fields["tagline"]:
        raise ValueError("Another Directory requires a single-line tagline.")
    for name, bounds in {"highlights": (3, 6, 6, 120), "tags": (2, 6, 2, 24)}.items():
        count_min, count_max, text_min, text_max = bounds
        values = fields[name]
        if (not isinstance(values, list) or not count_min <= len(values) <= count_max
                or any(not isinstance(value, str) or not text_min <= len(value.strip()) <= text_max
                       or (name == "tags" and value != value.lower()) for value in values)):
            raise ValueError(f"Another Directory requires valid {name}.")
    if not isinstance(fields["pricing_model"], str) or fields["pricing_model"] not in _MODELS:
        raise ValueError("Another Directory needs a supported product pricing model.")
    if not isinstance(fields["category"], str) or not _CATEGORY.fullmatch(fields["category"]):
        raise ValueError("Another Directory needs a category slug from its category list.")
    badge_url = fields.get("badge_url", url)
    if not approved_https_url(badge_url, (badge_url,)) or _host(badge_url) != _host(url):
        raise ValueError("Another Directory needs a public HTTPS badge URL on the verified product host.")
    return {**fields, "badge_url": on_product_host(badge_url, url)}


def _listing_slug(url: object) -> str | None:
    if not isinstance(url, str) or not url.startswith(_ORIGIN + "/"):
        return None
    parsed = urlsplit(url)
    match = _LISTING.fullmatch(parsed.path)
    return match[1] if match and len(match[1]) <= 100 and not parsed.query and not parsed.fragment else None


class _BadgeLink(HTMLParser):
    """Read badge anchors from HTML without running scripts or loading assets."""

    def __init__(self, listing_url: str):
        super().__init__()
        self.slug = _listing_slug(listing_url)
        self.found = False

    def handle_starttag(self, tag, attrs):
        attributes = dict(attrs)
        relationship = set((attributes.get("rel") or "").lower().split())
        self.found |= bool(tag == "a" and self.slug and _listing_slug(attributes.get("href")) == self.slug
                           and not {"nofollow", "sponsored", "ugc"} & relationship)


def _public_ipv4(hostname: str) -> str:
    # The outbound connection uses this validated address directly, retaining TLS SNI and Host.
    addresses = {IPv4Address(item[4][0]) for item in socket.getaddrinfo(hostname, 443, socket.AF_INET, socket.SOCK_STREAM)}
    if not addresses or any(not address.is_global or address.is_multicast or address.is_reserved for address in addresses):
        raise ValueError("The approved badge page does not resolve exclusively to public IPv4.")
    return str(min(addresses))


def _verify_badge(url: str, listing_url: str) -> bool:
    async def check():
        hostname = urlsplit(url).hostname
        ip = await anyio.to_thread.run_sync(_public_ipv4, hostname)
        endpoint = ApprovedEndpoint("Another Directory badge page", url, ip)
        # This endpoint is scoped to the approved listing copy and carries no credentials.
        async with approved_http_client(httpx, "directory-badge", endpoint, still_approved=lambda: True) as client:
            response = await client.get(url)
        if response.status_code != 200 or "text/html" not in response.headers.get("content-type", "").lower():
            return False
        parser = _BadgeLink(listing_url)
        parser.feed(response.text)
        parser.close()
        return parser.found

    try:
        return anyio.run(check)
    except (OSError, ValueError, httpx.HTTPError):
        raise DirectoryProviderError("OMA could not read the approved Another Directory badge page.") from None


def _public_receipt(payload: dict, url: str) -> dict:
    status = payload.get("status")
    if status in ("draft", "awaiting_badge", "awaiting_payment"):
        return {"status": "submitted"}
    listing = payload.get("listing")
    if status != "live" or payload.get("plan") not in (None, "free") or not isinstance(listing, dict):
        return {"status": "unknown"}
    target = listing.get("website")
    page_url = listing.get("page_url")
    slug = _listing_slug(page_url)
    if not slug or not approved_https_url(target, (target,)) or _host(target) != _host(url):
        return {"status": "unknown"}
    return {"status": "live", "submission_id": slug, "listing_url": page_url}


class AnotherDirectoryProvider(DirectoryGmail):
    """Preflight and publish only the free badge-backed Another Directory listing."""

    def __init__(self, home, *, transport=None, check_badge=None):
        super().__init__(home)
        self._transport = transport
        self._check_badge = _verify_badge if check_badge is None else check_badge

    def _request(self, path: str, payload: dict) -> tuple[int, dict]:
        may_have_written = path == "/api/submissions"
        try:
            with httpx.Client(transport=self._transport, timeout=10, follow_redirects=False, trust_env=False,
                              headers={"Accept-Encoding": "identity"}) as client:
                with client.stream("POST", _ORIGIN + path, json=payload) as response:
                    if response.headers.get("content-encoding", "identity").lower() != "identity":
                        raise ValueError("Unexpected response encoding.")
                    body = bytearray()
                    for chunk in response.iter_raw():
                        if len(body) + len(chunk) > _MAX_BODY:
                            raise ValueError("Large directory response.")
                        body.extend(chunk)
                    parsed = json.loads(body)
                    if not isinstance(parsed, dict):
                        raise ValueError("Unexpected directory response.")
                    return response.status_code, parsed
        except (OSError, ValueError, RecursionError, httpx.HTTPError):
            raise DirectoryProviderError("Another Directory did not return a usable response.",
                                         may_have_written=may_have_written) from None

    @staticmethod
    def _payload(url: str, email: str, name: str, description: str) -> dict:
        if not isinstance(name, str) or not 2 <= len(name.strip()) <= 60:
            raise DirectoryProviderError("Another Directory requires a product name of 2 to 60 characters.",
                                         needs_action=True)
        return {**validate_details(description, url), "url": url, "email": email, "name": name, "plan": "free"}

    def _preflight(self, payload: dict) -> dict:
        status, data = self._request("/api/submissions/check", payload)
        if status == 409 and data.get("error") in ("already_listed", "recently_submitted"):
            receipt = data.get("submission")
            if isinstance(receipt, dict) and (public := _public_receipt(receipt, payload["url"]))["status"] == "live":
                return public
            return {"status": "submitted"}
        if status == 422 and data.get("error") == "invalid":
            raise DirectoryProviderError("Another Directory rejected the approved listing fields.", needs_action=True)
        if status != 200 or data.get("ok") is not True or not _listing_slug(page_url := data.get("page_url")):
            raise DirectoryProviderError("Another Directory could not validate the approved listing.")
        if not self._check_badge(payload["badge_url"], page_url):
            raise DirectoryProviderError("The approved product page is missing its Another Directory badge.",
                                         needs_action=True)
        return {"status": "missing"}

    def status(self, url, submission_id=None, *, email, name, description) -> dict:
        """Check for a duplicate and verify the existing badge without submitting."""
        return self._preflight(self._payload(url, email, name, description))

    def submit(self, url, email, name, description) -> dict:
        """Send the reviewed free listing after confirming its badge is still present."""
        payload = self._payload(url, email, name, description)
        if self._preflight(payload)["status"] != "missing":
            raise DirectoryProviderError("Another Directory already has an entry for this product.", needs_action=True)
        status, data = self._request("/api/submissions", payload)
        if status == 201:
            receipt = _public_receipt(data, url)
            if receipt["status"] == "live":
                return receipt
            if data.get("plan_error") == "badge_not_verified":
                raise DirectoryProviderError("Another Directory saved the listing and still needs its badge confirmed.",
                                             may_have_written=True, needs_action=True)
        if status == 409 and data.get("error") in ("already_listed", "recently_submitted"):
            raise DirectoryProviderError("Another Directory already has an entry for this product.", needs_action=True)
        if status == 422 and data.get("error") == "invalid":
            raise DirectoryProviderError("Another Directory rejected the approved listing fields.", needs_action=True)
        raise DirectoryProviderError("The outcome of the Another Directory submission is uncertain.", may_have_written=True)
