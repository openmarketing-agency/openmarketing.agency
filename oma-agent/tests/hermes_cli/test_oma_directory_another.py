"""Exercise Another Directory's free route without real network requests or listing writes."""

import json
import socket

import httpx
import pytest

from hermes_cli.oma_campaigns.directory_another import (
    AnotherDirectoryProvider,
    _BadgeLink,
    _public_ipv4,
    validate_details,
)
from hermes_cli.oma_campaigns.directory_provider import DirectoryProviderError

_URL = "https://product.example"
_PAGE = "https://another.directory/tools/example"
_MAIL = "approved-inbox@example.com"
_NAME = "Example"
_DETAILS = {
    "tagline": "A useful toolkit for writing",
    "summary": "Writing and sharing internal product documentation. " * 3,
    "what_it_does": "Authors can produce guides and share each resource with their teams. " * 5,
    "who_its_for": "Product teams, reliability teams, project teams and editorial teams. " * 2,
    "highlights": ["Write clear guides", "Share guides internally", "Edit guides together"],
    "pricing_model": "free",
    "category": "writing",
    "tags": ["writing", "guides"],
    "badge_url": _URL + "/credits",
}
_TEXT = json.dumps(_DETAILS)
_CHECK = {"ok": True, "page_url": _PAGE}
_LIVE = {
    "status": "live",
    "plan": "free",
    "listing": {"website": _URL, "page_url": _PAGE},
    "status_url": "https://another.directory/api/submissions/opaque-private-status-credential",
}


def _response(status, data):
    return httpx.Response(status, stream=httpx.ByteStream(json.dumps(data).encode()))


def test_another_publishes_the_exact_approved_free_fields_after_badge_check(tmp_path):
    calls = []

    def receive(request):
        assert request.method == "POST" and request.url.host == "another.directory"
        calls.append(request.url.path)
        assert json.loads(request.content) == {**_DETAILS, "plan": "free", "url": _URL, "name": _NAME, "email": _MAIL}
        return _response(200, _CHECK) if request.url.path.endswith("/check") else _response(201, _LIVE)

    def badge(url, listing_url):
        assert (url, listing_url) == (_DETAILS["badge_url"], _PAGE)
        return True

    provider = AnotherDirectoryProvider(tmp_path, transport=httpx.MockTransport(receive), check_badge=badge)
    assert provider.status(_URL, email=_MAIL, name=_NAME, description=_TEXT) == {"status": "missing"}
    assert provider.submit(_URL, _MAIL, _NAME, _TEXT) == {
        "status": "live", "submission_id": "example", "listing_url": _PAGE,
    }
    assert calls == ["/api/submissions/check", "/api/submissions/check", "/api/submissions"]


def test_preflight_rejects_a_missing_badge_and_an_existing_submission(tmp_path):
    calls = []
    responses = iter([_response(200, _CHECK), _response(409, {"error": "already_listed", "submission": _LIVE})])

    def receive(request):
        calls.append(request.url.path)
        return next(responses)

    provider = AnotherDirectoryProvider(tmp_path, transport=httpx.MockTransport(receive), check_badge=lambda *_: False)
    with pytest.raises(DirectoryProviderError, match="missing its .* badge") as error:
        provider.submit(_URL, _MAIL, _NAME, _TEXT)
    assert error.value.needs_action and not error.value.may_have_written
    with pytest.raises(DirectoryProviderError, match="already has an entry"):
        provider.submit(_URL, _MAIL, _NAME, _TEXT)
    assert calls == ["/api/submissions/check"] * 2


def test_uncertain_write_does_not_expose_provider_response(tmp_path):
    responses = iter([
        _response(200, _CHECK),
        _response(201, {"status": "awaiting_badge", "plan_error": "badge_not_verified", "status_url": _LIVE["status_url"]}),
    ])
    provider = AnotherDirectoryProvider(tmp_path,
        transport=httpx.MockTransport(lambda _: next(responses)), check_badge=lambda *_: True,
    )
    with pytest.raises(DirectoryProviderError, match="still needs its badge") as error:
        provider.submit(_URL, _MAIL, _NAME, _TEXT)
    assert error.value.needs_action and error.value.may_have_written
    assert "opaque-private" not in str(error.value)


@pytest.mark.parametrize("badge", ["https://wrong.example/foo", "http://product.example/", "https://product.example/?token=bad"])
def test_details_reject_badge_pages_outside_the_exact_approved_scope(badge):
    with pytest.raises(ValueError, match="verified product host"):
        validate_details(json.dumps({**_DETAILS, "badge_url": badge}), _URL)



def test_details_check_the_badge_page_on_the_product_urls_exact_host():
    # The bare domain only redirects to www, and badge checks follow no redirects.
    details = validate_details(json.dumps({**_DETAILS, "badge_url": "https://product.example/credits"}),
                               "https://www.product.example/")
    assert details["badge_url"] == "https://www.product.example/credits"

def test_badge_anchor_requires_the_expected_public_listing_and_eligible_relationship():
    parser = _BadgeLink(_PAGE)
    parser.feed(f'<a href="{_PAGE}" rel="ugc nofollow">Badge</a>')
    parser.feed(f'<script>const anchor = \'<a href="{_PAGE}">Badge</a>\'</script>')
    parser.feed('<a href="https://another.directory/tools/different">Badge</a>')
    assert not parser.found
    parser.feed(f'<a href="{_PAGE}" rel="noopener"><img alt="listed"></a>')
    assert parser.found


def test_badge_dns_rejects_mixed_public_and_private_addresses(monkeypatch):
    def resolve(_hostname, port, family, sock_type):
        assert (port, family, sock_type) == (443, socket.AF_INET, socket.SOCK_STREAM)
        return [(family, sock_type, 6, "", (ip, port)) for ip in ("1.1.1.1", "127.0.0.1")]

    monkeypatch.setattr("hermes_cli.oma_campaigns.directory_another.socket.getaddrinfo", resolve)
    with pytest.raises(ValueError, match="public IPv4"):
        _public_ipv4("product.example")
