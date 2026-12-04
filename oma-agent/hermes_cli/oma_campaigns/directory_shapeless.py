"""Submit free Shapeless Directory listings and reconcile their editorial and badge review.

The directory's claim credential remains in private Workspace storage. This
adapter checks listing status without editing or deploying the product website.
"""

import json
import re

from hermes_cli.oma_workspace.external_mcp import _private_diagnostics
from hermes_cli.oma_workspace.integration_bindings import _read_private, private_directory
from utils import atomic_write_text

from .directory_provider import DirectoryGmail, DirectoryProviderError
from .directory_public_api import _client, _product_host, _request

_ORIGIN = "https://shapelessai.com"
_API = "/api/ai-tools"
_FIELDS = {"tagline", "description", "categories", "pricing"}
_OPTIONAL = {"tags", "surfaces", "hosts", "priceNote"}
_SLUG = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*\Z")
_CLAIM = re.compile(r"slc_[A-Za-z0-9_-]{8,250}\Z")
_PRICING = {"free", "freemium", "trial", "paid"}


def _slug(value) -> bool:
    return isinstance(value, str) and len(value) <= 100 and bool(_SLUG.fullmatch(value))


def validate_details(description: str, url: str) -> dict:
    """Validate the exact approved payload fields against the vendor's public submission rules."""
    if not _product_host(url):
        raise ValueError("Shapeless Directory needs the approved product's website.")
    try:
        fields = json.loads(description)
    except (TypeError, ValueError, RecursionError):
        raise ValueError("Shapeless Directory requires the approved listing details as JSON.") from None
    if not isinstance(fields, dict) or not _FIELDS <= fields.keys() <= _FIELDS | _OPTIONAL:
        raise ValueError("Shapeless Directory requires tagline, description, categories, and pricing.")
    for name, low, high in (("tagline", 10, 120), ("description", 120, 1200)):
        value = fields.get(name)
        if not isinstance(value, str) or not low <= len(value.strip()) <= high or len(value) > high:
            raise ValueError(f"Shapeless Directory requires {name} from {low} to {high} characters.")
    categories, pricing = fields["categories"], fields["pricing"]
    if (not isinstance(categories, list) or not 1 <= len(categories) <= 3 or not all(_slug(item) for item in categories)
            or not isinstance(pricing, str) or pricing not in _PRICING or "\n" in fields["tagline"] or "\r" in fields["tagline"]):
        raise ValueError("Shapeless Directory requires listed category slugs, a pricing model, and a single-line tagline.")
    for name, limit in (("tags", 6), ("surfaces", 3), ("hosts", 20)):
        if name not in fields:
            continue
        values = fields[name]
        if not isinstance(values, list) or len(values) > limit or not all(
            isinstance(value, str) and 0 < len(value.strip()) <= 80 for value in values
        ):
            raise ValueError(f"Shapeless Directory requires valid {name}.")
    if "surfaces" in fields and set(fields["surfaces"]) - {"mcp", "api", "cli"}:
        raise ValueError("Shapeless Directory accepts only proven MCP, API, or CLI surfaces.")
    if "priceNote" in fields and fields["priceNote"] is not None and (
        not isinstance(fields["priceNote"], str) or len(fields["priceNote"]) > 80
    ):
        raise ValueError("Shapeless Directory requires a pricing note of up to 80 characters.")
    return fields


def _receipt(row: dict, host: str) -> dict | None:
    slug = row.get("slug")
    if _slug(slug) and _product_host(row.get("homepage")) == host:
        page = f"{_ORIGIN}/ai-tools/{slug}"
        if row.get("page") == page:
            return {"status": "live", "submission_id": slug, "listing_url": page}
    return None


class ShapelessDirectoryProvider(DirectoryGmail):
    """Start an approved directory submission and read its published or owner-only status."""

    def _claim_path(self, slug):
        return private_directory(self.home) / f"directory-shapeless-{slug}.json"

    def _claim(self, slug, host):
        raw = _read_private(self._claim_path(slug), limit=1024)
        if raw is None:
            return None
        try:
            record = json.loads(raw)
            token = record.get("token")
            if record.get("host") == host and isinstance(token, str) and _CLAIM.fullmatch(token):
                return {"Authorization": f"Bearer {token}"}
        except (ValueError, AttributeError):
            pass
        raise DirectoryProviderError("Workspace could not read the claim credential for the approved Shapeless Directory listing.")

    def status(self, url: str, submission_id: str | None = None) -> dict:
        host = _product_host(url)
        if not host:
            raise DirectoryProviderError("Shapeless Directory requires the approved product's website.", needs_action=True)
        if submission_id is None:
            with _client(_ORIGIN) as client:
                code, data = _request(client, "GET", _API)
            rows, count = data.get("tools"), data.get("count")
            if code != 200 or not isinstance(rows, list) or type(count) is not int or count != len(rows):
                raise DirectoryProviderError("Shapeless Directory could not confirm whether the product is listed.")
            for row in rows:
                if isinstance(row, dict) and (receipt := _receipt(row, host)):
                    return receipt
            return {"status": "missing"}
        if not _slug(submission_id):
            raise DirectoryProviderError("Shapeless Directory returned an invalid listing identifier.")
        # /{slug} without credentials only exposes a live listing.
        with _client(_ORIGIN) as client:
            code, data = _request(client, "GET", f"{_API}/{submission_id}")
            if code == 200 and data.get("ok") is True and isinstance(row := data.get("listing"), dict) and (receipt := _receipt(row, host)):
                return receipt
            if code != 404:
                raise DirectoryProviderError("Shapeless Directory did not confirm the expected listing.")
            headers = self._claim(submission_id, host)
            if headers is not None:
                with _private_diagnostics():
                    code, data = _request(client, "GET", f"{_API}/{submission_id}", headers=headers)
                if code in {401, 403}:
                    raise DirectoryProviderError("Shapeless Directory rejected the saved claim credential.", needs_action=True)
                if code == 200 and data.get("ok") is True and isinstance(row := data.get("listing"), dict):
                    if _product_host(row.get("homepage")) != host or row.get("slug") != submission_id:
                        raise DirectoryProviderError("Shapeless Directory did not confirm the expected product.")
                    state = row.get("status", data.get("status"))
                    if state == "rejected":
                        raise DirectoryProviderError("Shapeless Directory rejected the submission in review.", needs_action=True)
                    if state == "approved":
                        return {"status": "awaiting_badge", "submission_id": submission_id}
                else:
                    raise DirectoryProviderError("Shapeless Directory did not confirm its editorial review status.")
            return {"status": "queued", "submission_id": submission_id}

    def submit(self, url: str, email: str, name: str, description: str) -> dict:
        """Send the approved copy after the maker has seen the directory's terms."""
        if not 2 <= len(name.strip()) <= 60 or len(name) > 60:
            raise DirectoryProviderError("Shapeless Directory requires a product name of 2 to 60 characters.", needs_action=True)
        fields = {**validate_details(description, url), "homepage": url, "email": email, "name": name, "via": "api"}
        private_directory(self.home)
        with _client(_ORIGIN) as client:
            code, data = _request(client, "POST", f"{_API}/submit", json=fields, writes=True)
        if code == 409:
            return {"status": "existing"}
        if code == 400:
            raise DirectoryProviderError("Shapeless Directory did not accept the approved listing fields.", needs_action=True)
        slug, token = data.get("slug"), data.get("claimToken")
        if (code != 200 or data.get("ok") is not True or not _slug(slug) or not isinstance(token, str)
                or not _CLAIM.fullmatch(token) or data.get("page") != f"{_ORIGIN}/ai-tools/{slug}"):
            raise DirectoryProviderError("Shapeless Directory did not confirm the submission outcome.", may_have_written=True)
        atomic_write_text(self._claim_path(slug), json.dumps({"host": _product_host(url), "token": token}),
                          mode=0o600, fsync_dir=True)
        # Confirm a newly live record through the public endpoint, just as with editorial approval.
        return {"status": "queued", "submission_id": slug}

    def verify_badge(self, url: str, email: str, name: str, description: str, provider_id: str) -> dict:
        """Ask the directory to check an existing badge. No site content is changed."""
        host = _product_host(url)
        if not host or not _slug(provider_id) or (headers := self._claim(provider_id, host)) is None:
            raise DirectoryProviderError("A saved claim credential is required to check the Shapeless Directory badge.",
                                         needs_action=True)
        with _client(_ORIGIN) as client, _private_diagnostics():
            code, data = _request(client, "POST", f"{_API}/{provider_id}/verify", headers=headers, writes=True)
        if code in {401, 403}:
            raise DirectoryProviderError("Shapeless Directory rejected the saved claim credential.", needs_action=True)
        if code == 200 and data.get("ok") is True and data.get("slug") == provider_id:
            return {"status": "queued", "submission_id": provider_id}
        raise DirectoryProviderError("Shapeless Directory did not confirm the badge check.", may_have_written=code >= 500)
