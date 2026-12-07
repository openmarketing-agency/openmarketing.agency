"""Submit approved free listings and verify an existing badge on Awesome Tools.

Only private Workspace state retains the provider's badge verification token.
The adapter never chooses a paid plan or edits the product website.
"""

from hashlib import sha256
from html.parser import HTMLParser
import json
from pathlib import Path
import re
from urllib.parse import urljoin, urlsplit

import anyio
import httpx2

from hermes_cli.oma_workspace.external_mcp import _private_diagnostics
from hermes_cli.oma_workspace.integration_bindings import _read_private, private_directory
from tools.mcp_approved_http import ApprovedEndpoint, approved_http_client, approved_https_url
from tools.skill_usage import skill_file_lock
from utils import atomic_write_text

from .directory_another import _host, _listing_fields, _public_ipv4, on_product_host
from .directory_provider import DirectoryGmail, DirectoryProviderError

_ORIGIN = "https://awesome.tools"
_SUBMISSIONS = "/api/agent/submissions"
_MCP = "/mcp"
_SLUG = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*\Z")
_TOKEN = re.compile(r"[a-zA-Z0-9._~-]{12,512}\Z")
_FIELDS = {"tagline", "description", "submitter_name", "backlink_url", "categories"}
_MAX_BODY = 1024 * 1024


def validate_details(description: str, url: str) -> dict:
    """Validate exactly the product copy and existing badge page shown for approval."""
    try:
        fields = json.loads(description, object_pairs_hook=_listing_fields)
    except (ValueError, TypeError, RecursionError):
        raise ValueError("Awesome Tools needs the approved listing details as JSON.") from None
    if not isinstance(fields, dict) or fields.keys() - _FIELDS:
        raise ValueError("Awesome Tools needs reviewed listing details and optional categories or badge URL.")
    for name, limit in (("tagline", 160), ("description", 2000), ("submitter_name", 120)):
        value = fields.get(name)
        if not isinstance(value, str) or not value.strip() or len(value) > limit:
            raise ValueError(f"Awesome Tools needs {name} up to {limit} characters.")
    categories = fields.get("categories", [])
    if (not isinstance(categories, list) or len(categories) > 3
            or any(not isinstance(slug, str) or len(slug) > 80 or not _SLUG.fullmatch(slug) for slug in categories)
            or len(set(categories)) != len(categories)):
        raise ValueError("Awesome Tools accepts up to three distinct category slugs.")
    badge = fields.get("backlink_url", url)
    if not approved_https_url(badge, (badge,)) or _host(badge) != _host(url):
        raise ValueError("Awesome Tools needs a public badge URL on the verified product host.")
    return {**fields, "backlink_url": on_product_host(badge, url), "categories": categories}


def _absolute(url: str) -> str:
    parsed = urlsplit(url)
    return parsed._replace(fragment="", query="").geturl().rstrip("/")


class _PublicLinks(HTMLParser):
    """Collect visible links and the page's indexing policy without executing site code."""

    def __init__(self, url):
        super().__init__()
        self.url = url
        self.links = set()
        self.outside = set()
        self.noindex = False
        self.badge = False
        self._hidden = []
        self._badge_anchor = False

    def handle_starttag(self, tag, attrs):
        fields = dict(attrs)
        if tag == "meta" and (fields.get("name") or "").lower() in {"robots", "googlebot"}:
            self.noindex |= _noindex(fields.get("content"))
        if tag in {"script", "style", "template"} or (
            tag not in {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"}
            and ("hidden" in fields or fields.get("aria-hidden") == "true"
                 or re.search(r"(?:display\s*:\s*none|visibility\s*:\s*hidden)", fields.get("style") or "", re.IGNORECASE))
        ):
            self._hidden.append(tag)
        if self._hidden:
            return
        if tag == "img" and self._badge_anchor and ("hidden" not in fields and fields.get("src")):
            self.badge = True
        if tag != "a":
            return
        self._badge_anchor = False
        href = fields.get("href")
        if not href:
            return
        try:
            absolute = urljoin(self.url, href)
            parsed = urlsplit(absolute)
        except ValueError:
            return
        if parsed.scheme not in {"http", "https"} or not parsed.hostname:
            return
        self.links.add(_absolute(absolute))
        if _host(absolute) != _host(self.url):
            self.outside.add(_host(absolute))
        relation = set((fields.get("rel") or "").lower().split())
        self._badge_anchor = (_absolute(absolute) in {_ORIGIN, "https://www.awesome.tools"}
                              and not {"nofollow", "sponsored", "ugc"} & relation)

    def handle_endtag(self, tag):
        if self._hidden and tag == self._hidden[-1]:
            self._hidden.pop()
        if tag == "a":
            self._badge_anchor = False

    def handle_data(self, data):
        if not self._hidden and self._badge_anchor and data.strip():
            self.badge = True


def _noindex(value: str | None) -> bool:
    return bool(re.search(r"\b(?:noindex|none)\b", value or "", re.IGNORECASE))


async def _site_links(url: str) -> _PublicLinks | None:
    hostname = urlsplit(url).hostname
    ip = await anyio.to_thread.run_sync(_public_ipv4, hostname, abandon_on_cancel=True)
    endpoint = ApprovedEndpoint("Awesome Tools badge page", url, ip)
    async with approved_http_client(httpx2, "directory-badge", endpoint, still_approved=lambda: True) as client:
        response = await client.get(url)
    if response.status_code != 200 or "text/html" not in response.headers.get("content-type", "").lower():
        return None
    parser = _PublicLinks(url)
    parser.feed(response.text)
    parser.close()
    parser.noindex |= _noindex(response.headers.get("x-robots-tag"))
    return parser


def _verify_badge(url: str, badge_url: str) -> bool:
    async def verify():
        with anyio.fail_after(15):
            links = await _site_links(badge_url)
            if links is None or links.noindex or not links.badge or len(links.outside) > 50:
                return False
            homepage_url = urlsplit(url)._replace(path="/", query="", fragment="").geturl()
            if _absolute(homepage_url) == _absolute(badge_url):
                return True
            homepage = await _site_links(homepage_url)
            return homepage is not None and _absolute(badge_url) in homepage.links

    try:
        return anyio.run(verify)
    except (OSError, ValueError, httpx2.HTTPError):
        raise DirectoryProviderError("OMA could not read the approved Awesome Tools badge page.") from None


def _credential_path(home: Path, url: str) -> Path:
    return private_directory(home) / ("directory-awesome-" + sha256(_host(url).encode()).hexdigest() + ".json")


def _read_receipt(path: Path) -> dict | None:
    raw = _read_private(path, limit=2048)
    if raw is None:
        return None
    try:
        result = json.loads(raw)
        if (not isinstance(result, dict) or not _valid_slug(result.get("slug"))
                or not isinstance(result.get("token"), str) or not _TOKEN.fullmatch(result["token"])
                or type(result.get("verification_attempted", False)) is not bool):
            raise ValueError
        return result
    except (ValueError, RecursionError):
        raise DirectoryProviderError("The Workspace could not read its Awesome Tools verification receipt.") from None


def _write_receipt(path: Path, value: dict) -> None:
    atomic_write_text(path, json.dumps(value), mode=0o600, fsync_dir=True)


def _valid_slug(value) -> bool:
    return isinstance(value, str) and len(value) <= 100 and bool(_SLUG.fullmatch(value))


def _public_listing(data: dict, product_url: str) -> dict | None:
    website = data.get("websiteUrl")
    slug = data.get("slug")
    if (not _valid_slug(slug) or data.get("listingUrl") != f"{_ORIGIN}/apps/{slug}"
            or not approved_https_url(website, (website,)) or _host(website) != _host(product_url)):
        return None
    return {"status": "live", "submission_id": slug, "listing_url": data["listingUrl"]}


class AwesomeToolsProvider(DirectoryGmail):
    """Use Awesome Tools' public agent routes with approval and an existing free badge."""

    def __init__(self, home: Path, *, transport=None, check_badge=None):
        super().__init__(home)
        self._transport = transport
        self._check_badge = _verify_badge if check_badge is None else check_badge

    def _request(self, method, path, payload=None, *, writes=False) -> tuple[int, dict]:
        try:
            with _private_diagnostics(), httpx2.Client(
                base_url=_ORIGIN, transport=self._transport, timeout=10, trust_env=False, follow_redirects=False,
                headers={"Accept-Encoding": "identity", "Accept": "application/json, text/event-stream"},
            ) as client:
                with client.stream(method, path, json=payload) as response:
                    if response.is_redirect or response.headers.get("content-encoding", "identity").lower() != "identity":
                        raise ValueError
                    body = bytearray()
                    for chunk in response.iter_raw():
                        body.extend(chunk)
                        if len(body) > _MAX_BODY:
                            raise ValueError
                    data = json.loads(body)
                    if not isinstance(data, dict):
                        raise ValueError
                    return response.status_code, data
        except (ValueError, OSError, RecursionError, httpx2.HTTPError):
            raise DirectoryProviderError("Awesome Tools did not return a usable response.",
                                         may_have_written=writes) from None

    def _mcp(self, action, arguments, *, writes=False) -> dict:
        status, response = self._request("POST", _MCP, {
            "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": action, "arguments": arguments},
        }, writes=writes)
        try:
            if status != 200 or response.get("jsonrpc") != "2.0" or response.get("id") != 1:
                raise ValueError
            result = response["result"]
            content, = result["content"]
            value = json.loads(content["text"])
            if result.get("isError") or not isinstance(value, dict):
                raise ValueError
            return value
        except (KeyError, ValueError, TypeError, RecursionError):
            raise DirectoryProviderError("Awesome Tools could not complete the directory step.",
                                         may_have_written=writes) from None

    def _find_existing(self, url, name) -> dict:
        for query in dict.fromkeys((name, _host(url))):
            result = self._mcp("search_tools", {"query": query, "limit": 50})
            tools = result.get("tools")
            if not isinstance(tools, list) or any(not isinstance(row, dict) for row in tools):
                raise DirectoryProviderError("Awesome Tools could not check its public listings.")
            for row in tools:
                if _public_listing(row, url):
                    return {"status": "existing"}
            if len(tools) >= 50:
                raise DirectoryProviderError("Awesome Tools could not narrow its existing listing search.")
        return {"status": "missing"}

    def _saved_status(self, url: str, saved: dict) -> dict:
        slug = saved["slug"]
        code, data = self._request("GET", f"{_SUBMISSIONS}/{slug}")
        if code != 200 or not isinstance(data.get("status"), str):
            raise DirectoryProviderError("Awesome Tools could not confirm the saved listing status.")
        if data["status"].lower() in {"live", "published"}:
            result = self._mcp("get_tool", {"slug": slug})
            state = result.get("status")
            if isinstance(state, str) and state.lower() == "published" and (live := _public_listing(result, url)):
                return live
        eligibility = data.get("eligibility")
        if eligibility in {"PaidOnly", "Rejected"}:
            raise DirectoryProviderError("Awesome Tools did not approve this site for a free listing.", needs_action=True)
        if eligibility == "Free" and not data.get("goLiveDate"):
            return {"status": "awaiting_badge", "submission_id": slug}
        return {"status": "queued", "submission_id": slug}

    def status(self, url, submission_id=None, *, email, name, description) -> dict:
        """Report public evidence or the private request's next free-route step."""
        validate_details(description, url)
        if saved := _read_receipt(_credential_path(self.home, url)):
            if submission_id is not None and saved["slug"] != submission_id:
                raise DirectoryProviderError("The saved Awesome Tools receipt does not match this listing.")
            return self._saved_status(url, saved)
        if submission_id:
            raise DirectoryProviderError("The Workspace has no saved Awesome Tools verification receipt.", needs_action=True)
        return self._find_existing(url, name)

    def submit(self, url, email, name, description) -> dict:
        """Submit the approved free request after validating its site badge and fields."""
        fields = validate_details(description, url)
        path = _credential_path(self.home, url)
        with skill_file_lock(path.with_suffix(".lock")):
            if _read_receipt(path) or self._find_existing(url, name)["status"] != "missing":
                return {"status": "existing"}
            if not self._check_badge(url, fields["backlink_url"]):
                raise DirectoryProviderError("The approved product site needs a visible, indexable Awesome Tools badge.",
                                             needs_action=True)
            common = {"name": name, "websiteUrl": url, "submitterName": fields["submitter_name"], "submitterEmail": email}
            status, preview = self._request("POST", _SUBMISSIONS, {
                **common, "dryRun": True, "isBot": True, "newsletterOptIn": False,
            })
            if status != 200 or preview.get("success") is not True or preview.get("dryRun") is not True:
                raise DirectoryProviderError("Awesome Tools could not validate the approved listing fields.",
                                             needs_action=status in {400, 422})
            result = self._mcp("submit_tool", {
                **common, "tagline": fields["tagline"], "description": fields["description"],
                "categories": fields["categories"], "plan": "free_backlink", "confirmPaymentSpend": False,
            }, writes=True)
            listing = result.get("listing", result)
            slug = listing.get("slug") if isinstance(listing, dict) else None
            token = result.get("verifyToken")
            if not _valid_slug(slug) or not isinstance(token, str) or not _TOKEN.fullmatch(token):
                raise DirectoryProviderError("Awesome Tools did not confirm the free submission receipt.", may_have_written=True)
            saved = {"slug": slug, "token": token}
            _write_receipt(path, saved)
            return self._saved_status(url, saved)

    def verify_badge(self, url, email, name, description, submission_id) -> dict:
        """Verify the approved existing badge once the venue marks the submission eligible."""
        fields = validate_details(description, url)
        path = _credential_path(self.home, url)
        with skill_file_lock(path.with_suffix(".lock")):
            saved = _read_receipt(path)
            if not saved or saved["slug"] != submission_id:
                raise DirectoryProviderError("The Workspace has no matching Awesome Tools verification receipt.", needs_action=True)
            current = self._saved_status(url, saved)
            if current["status"] != "awaiting_badge" or saved.get("verification_attempted"):
                return current
            if not self._check_badge(url, fields["backlink_url"]):
                raise DirectoryProviderError("The approved Awesome Tools badge needs to be visible before verification.",
                                             needs_action=True)
            saved["verification_attempted"] = True
            _write_receipt(path, saved)
            self._mcp("verify_my_backlink", {
                "slug": submission_id, "backlinkUrl": fields["backlink_url"], "token": saved["token"],
            }, writes=True)
            return self._saved_status(url, saved)
