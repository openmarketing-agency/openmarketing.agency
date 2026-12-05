"""Submit free listings through CurlShip and NowFound's first-party agent APIs.

CurlShip lists the product's current public website metadata. NowFound sends the
maker a confirmation email, which OMA opens from the connected inbox, and exposes a
read-only status check.
"""

import json
import re
from time import monotonic
from urllib.parse import urlsplit

import httpx2

from .directory_provider import DirectoryGmail, DirectoryProviderError

_CURLSHIP = "https://curlship.com"
_NOWFOUND = "https://nowfound.app"
_MAX_RESPONSE = 1024 * 1024
_LISTING_ID = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*\Z")


def _client(origin: str) -> httpx2.Client:
    return httpx2.Client(
        base_url=origin, timeout=10, follow_redirects=False, trust_env=False,
        headers={"Accept": "application/json", "Accept-Encoding": "identity", "User-Agent": "OpenMarketingAgency/1.0"},
    )


def _request(client, method, path, *, writes=False, **kwargs) -> tuple[int, dict]:
    deadline = monotonic() + 15
    try:
        with client.stream(method, path, **kwargs) as response:
            if response.is_redirect or response.headers.get("content-encoding", "identity").lower() != "identity":
                raise ValueError
            body = bytearray()
            for chunk in response.iter_raw():
                body.extend(chunk)
                if len(body) > _MAX_RESPONSE or monotonic() > deadline:
                    raise ValueError
            payload = json.loads(body)
            if not isinstance(payload, dict):
                raise ValueError
            return response.status_code, payload
    except (httpx2.HTTPError, ValueError, RecursionError):
        raise DirectoryProviderError("The directory did not return a usable API response.", may_have_written=writes) from None


def _product_host(url) -> str | None:
    if not isinstance(url, str):
        return None
    try:
        parsed = urlsplit(url)
        if parsed.scheme in {"https", "http"} and parsed.hostname and not parsed.username and not parsed.password:
            return parsed.hostname.lower().removeprefix("www.")
    except ValueError:
        pass
    return None


def _curlship_receipt(listing, host, *, require_free=False) -> dict:
    if (not isinstance(listing, dict) or _product_host(listing.get("url")) != host
            or type(listing.get("id")) is not int or not 0 < listing["id"] < 2**63
            or require_free and listing.get("tier") != "free"):
        raise DirectoryProviderError("CurlShip did not confirm the expected product listing.", may_have_written=require_free)
    identifier = str(listing["id"])
    return {"status": "live", "submission_id": identifier, "listing_url": f"{_CURLSHIP}/l/{identifier}"}


class CurlShipProvider(DirectoryGmail):
    """Auto-submit a free listing and confirm it through the public catalog."""

    def status(self, url: str, submission_id: str | None = None) -> dict:
        host = _product_host(url)
        if not host:
            raise DirectoryProviderError("CurlShip requires the approved product's website.", needs_action=True)
        with _client(_CURLSHIP) as client:
            for offset in range(0, 200, 50):
                status, data = _request(client, "GET", "/api/listings", params={"q": host, "limit": 50, "offset": offset})
                rows = data.get("listings")
                if status != 200 or data.get("ok") is not True or not isinstance(rows, list):
                    raise DirectoryProviderError("CurlShip could not check for a product listing.")
                for listing in rows:
                    if isinstance(listing, dict) and _product_host(listing.get("url")) == host:
                        receipt = _curlship_receipt(listing, host)
                        if submission_id is None or receipt["submission_id"] == submission_id:
                            return receipt
                if len(rows) < 50:
                    return {"status": "missing"}
        raise DirectoryProviderError("CurlShip's catalog search could not confirm whether this product is listed.")

    def submit(self, url: str, email: str, name: str, description: str) -> dict:
        """Submit the approved site and contact. CurlShip reads its own title and description."""
        host = _product_host(url)
        if not host:
            raise DirectoryProviderError("CurlShip requires the approved product's website.", needs_action=True)
        with _client(_CURLSHIP) as client:
            status, data = _request(client, "POST", "/api/submit", json={"url": url, "email": email}, writes=True)
        if status == 201 and data.get("ok") is True:
            return _curlship_receipt(data.get("listing"), host, require_free=True)
        if status in {200, 409}:
            return {"status": "existing"}
        if status in {400, 403}:
            raise DirectoryProviderError("CurlShip declined the approved free submission.", needs_action=True)
        raise DirectoryProviderError("CurlShip did not confirm the submission outcome.", may_have_written=status >= 500)


def _nowfound_receipt(page, status: str) -> dict:
    if isinstance(page, str) and page.startswith("/launch/"):
        page = _NOWFOUND + page
    try:
        parsed = urlsplit(page) if isinstance(page, str) else None
    except ValueError:
        parsed = None
    slug = parsed.path.removeprefix("/launch/") if parsed and parsed.path.startswith("/launch/") else ""
    if (not parsed or parsed.scheme != "https" or parsed.netloc != "nowfound.app" or parsed.query or parsed.fragment
            or len(slug) > 100 or not _LISTING_ID.fullmatch(slug)):
        raise DirectoryProviderError("NowFound did not return a valid public listing address.")
    if status == "live":
        return {"status": status, "submission_id": slug, "listing_url": f"{_NOWFOUND}/launch/{slug}"}
    return {"status": status, "submission_id": slug}


def _open_confirmation(link: str) -> bool:
    """Open a NowFound confirmation link, following redirects only on nowfound.app."""
    with httpx2.Client(timeout=10, follow_redirects=False, trust_env=False,
                       headers={"Accept": "text/html,application/json", "Accept-Encoding": "identity",
                                "User-Agent": "OpenMarketingAgency/1.0"}) as client:
        for _ in range(5):
            try:
                response = client.get(link)
            except httpx2.HTTPError:
                raise DirectoryProviderError("NowFound confirmation returned an uncertain result.",
                                             may_have_written=True) from None
            if not response.is_redirect:
                return response.status_code < 400
            location = response.headers.get("location", "")
            link = str(response.url.join(location))
            if urlsplit(link).scheme != "https" or urlsplit(link).hostname not in {"nowfound.app", "www.nowfound.app"}:
                # The confirmation has been accepted; the venue sends the browser elsewhere.
                return True
    return True


class NowFoundProvider(DirectoryGmail):
    """Auto-submit a free listing with the pinned inbox as the maker's address and confirm it."""

    def verify_from_inbox(self, account_id: str, address: str, url: str, started_at: int,
                          submission_id: str | None = None) -> bool:
        """Open the single confirmation link NowFound mailed to the pinned inbox for this product."""
        host = _product_host(url)
        if not host:
            raise DirectoryProviderError("NowFound requires the approved product's website.", needs_action=True)
        link = self.find_confirmation_url(account_id, address, started_at, venue="nowfound.app",
                                          correlation=(host, submission_id))
        if link is None:
            return False
        if not _open_confirmation(link):
            raise DirectoryProviderError("NowFound did not accept the confirmation. Check the listing status.",
                                         may_have_written=True)
        return True

    def status(self, url: str, submission_id: str | None = None, *, email: str) -> dict:
        # The public tool list documents check_listing as a read-only operation.
        with _client(_NOWFOUND) as client:
            code, data = _request(client, "POST", "/mcp", headers={"Accept": "application/json, text/event-stream"}, json={
                "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                "params": {"name": "check_listing", "arguments": {"url": url, "email": email}},
            })
        result = data.get("result")
        try:
            if code != 200 or data.get("id") != 1 or not isinstance(result, dict) or result.get("isError"):
                raise ValueError
            rows = result["content"]
            if not isinstance(rows, list) or len(rows) != 1 or rows[0].get("type") != "text":
                raise ValueError
            payload = json.loads(rows[0]["text"])
            if not isinstance(payload, dict):
                raise ValueError
        except (KeyError, AttributeError, TypeError, ValueError, RecursionError):
            raise DirectoryProviderError("NowFound did not confirm the listing status.") from None
        status = payload.get("status")
        if status == "live":
            return _nowfound_receipt(payload.get("page"), status)
        if status == "not_found":
            return {"status": "missing"}
        if status == "waiting_for_email":
            return {"status": "awaiting_email"}
        if status == "link_expired":
            raise DirectoryProviderError("The NowFound confirmation expired. Review the maker's inbox.", needs_action=True)
        raise DirectoryProviderError("NowFound did not confirm the listing status.")

    def submit(self, url: str, email: str, name: str, description: str, *, tagline: str) -> dict:
        """Send the free listing and let NowFound request the maker's email confirmation."""
        if not 2 <= len(name.strip()) <= 80 or not 10 <= len(tagline.strip()) <= 140 or len(description) > 800:
            raise DirectoryProviderError(
                "NowFound requires a name of 2–80 characters, a tagline of 10–140, and a description up to 800.",
                needs_action=True,
            )
        fields = {"name": name, "url": url, "tagline": tagline, "email": email, "agent": "Open Marketing Agency"}
        if description:
            fields["description"] = description
        with _client(_NOWFOUND) as client:
            code, result = _request(client, "POST", "/api/v1/products", json=fields, writes=True)
        if code == 202 and result.get("status") == "pending_confirmation":
            return _nowfound_receipt(result.get("page_after_confirmation"), "awaiting_email")
        if code == 200 and result.get("status") == "already_listed":
            return {"status": "existing"}
        if code == 400:
            raise DirectoryProviderError("NowFound declined the approved free submission.", needs_action=True)
        raise DirectoryProviderError("NowFound did not confirm the submission outcome.", may_have_written=code >= 500)
