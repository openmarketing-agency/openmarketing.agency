"""Exercise CurlShip and NowFound submission and status contracts without network access."""

import json

import httpx2
import pytest

from hermes_cli.oma_campaigns import directory_public_api as api
from hermes_cli.oma_campaigns.directory_provider import DirectoryProviderError

_URL = "https://www.example.org/"
_EMAIL = "maker@example.org"
_NAME = "Example Tools"
_TAGLINE = "Approve a directory submission"
_DESCRIPTION = "A product for testing directory submissions."


def _json(status, payload):
    return httpx2.Response(status, stream=httpx2.ByteStream(json.dumps(payload).encode()))


@pytest.fixture
def setup(tmp_path, monkeypatch):
    def mock(cls, domain, handler):
        def checked(request):
            assert request.url.host == domain
            return handler(request)

        def client(origin):
            assert origin == f"https://{domain}"
            return httpx2.Client(
                base_url=origin, transport=httpx2.MockTransport(checked), follow_redirects=False,
            )

        monkeypatch.setattr(api, "_client", client)
        return cls(tmp_path)

    return mock


def test_curlship_submits_free_and_recovers_only_the_matching_public_listing(setup):
    listing = {"id": 92, "url": "https://example.org/", "tier": "free"}

    def handle(request):
        if request.method == "POST":
            assert request.url.path == "/api/submit"
            assert json.loads(request.content) == {"url": _URL, "email": _EMAIL}
            return _json(201, {"ok": True, "listing": listing, "badge_html": "unneeded"})
        assert request.url.path == "/api/listings"
        assert request.url.params == httpx2.QueryParams(q="example.org", limit=50, offset=0)
        return _json(200, {"ok": True, "listings": [{"id": 41, "url": "https://bogus-example.org/"}, listing]})

    provider = setup(api.CurlShipProvider, "curlship.com", handle)
    receipt = {"status": "live", "submission_id": "92", "listing_url": "https://curlship.com/l/92"}
    assert provider.submit(_URL, _EMAIL, _NAME, _DESCRIPTION) == receipt
    assert provider.status(_URL, "92") == receipt
    assert provider.status(_URL, "93") == {"status": "missing"}


@pytest.mark.parametrize("status", [200, 409])
def test_curlship_does_not_claim_an_existing_submission(setup, status):
    provider = setup(api.CurlShipProvider, "curlship.com", lambda _: _json(status, {}))
    assert provider.submit(_URL, _EMAIL, _NAME, _DESCRIPTION) == {"status": "existing"}


def test_curlship_does_not_credit_a_different_product_or_paid_receipt(setup):
    provider = setup(api.CurlShipProvider, "curlship.com", lambda _: _json(201, {
        "ok": True, "listing": {"id": 91, "url": _URL, "tier": "silver"},
    }))
    with pytest.raises(DirectoryProviderError, match="expected product listing") as caught:
        provider.submit(_URL, _EMAIL, _NAME, _DESCRIPTION)
    assert caught.value.may_have_written is True


def test_nowfound_uses_the_pinned_address_and_polls_maker_confirmation(setup):
    check = [{"status": "waiting_for_email"}, {"status": "live", "page": "https://nowfound.app/launch/example-tools"}]

    def handle(request):
        payload = json.loads(request.content)
        if request.url.path == "/api/v1/products":
            assert payload == {
                "url": _URL, "email": _EMAIL, "name": _NAME, "tagline": _TAGLINE,
                "description": _DESCRIPTION, "agent": "Open Marketing Agency",
            }
            return _json(202, {"status": "pending_confirmation", "page_after_confirmation": "/launch/example-tools"})
        assert request.url.path == "/mcp"
        assert payload == {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {
            "name": "check_listing", "arguments": {"url": _URL, "email": _EMAIL},
        }}
        return _json(200, {"jsonrpc": "2.0", "id": 1, "result": {
            "content": [{"type": "text", "text": json.dumps(check.pop(0))}], "isError": False,
        }})

    provider = setup(api.NowFoundProvider, "nowfound.app", handle)
    assert provider.submit(_URL, _EMAIL, _NAME, _DESCRIPTION, tagline=_TAGLINE) == {
        "status": "awaiting_email", "submission_id": "example-tools",
    }
    assert provider.status(_URL, email=_EMAIL) == {"status": "awaiting_email"}
    assert provider.status(_URL, email=_EMAIL) == {
        "status": "live", "submission_id": "example-tools", "listing_url": "https://nowfound.app/launch/example-tools",
    }


def test_nowfound_checks_only_a_provider_owned_listing(setup):
    def handle(request):
        return _json(202, {
            "status": "pending_confirmation", "page_after_confirmation": "https://nowfound.app.evil.example/launch/product",
        })

    provider = setup(api.NowFoundProvider, "nowfound.app", handle)
    with pytest.raises(DirectoryProviderError, match="valid public listing address"):
        provider.submit(_URL, _EMAIL, _NAME, _DESCRIPTION, tagline=_TAGLINE)


def test_nowfound_opens_the_mailed_confirmation_link(setup, monkeypatch):
    provider = setup(api.NowFoundProvider, "nowfound.app", lambda _: _json(500, {}))
    found = []

    def find(account_id, address, started_at, *, venue, correlation):
        found.append((account_id, address, started_at, venue, correlation))
        return "https://nowfound.app/confirm?token=abc123def456"

    opened = []

    def transport(request):
        opened.append(str(request.url))
        if request.url.path == "/confirm":
            return httpx2.Response(302, headers={"location": "/launch/example-tools"})
        return httpx2.Response(200, text="Live")

    real = httpx2.Client
    monkeypatch.setattr(api.httpx2, "Client", lambda **kw: real(**kw, transport=httpx2.MockTransport(transport)))
    monkeypatch.setattr(provider, "find_confirmation_url", find)
    assert provider.verify_from_inbox("ca_work", _EMAIL, _URL, 100, "example-tools") is True
    assert found == [("ca_work", _EMAIL, 100, "nowfound.app", ("example.org", "example-tools"))]
    assert opened == ["https://nowfound.app/confirm?token=abc123def456", "https://nowfound.app/launch/example-tools"]

    monkeypatch.setattr(provider, "find_confirmation_url", lambda *a, **k: None)
    assert provider.verify_from_inbox("ca_work", _EMAIL, _URL, 100, "example-tools") is False
