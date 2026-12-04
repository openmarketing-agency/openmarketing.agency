"""Exercise Awesome Tools' free submission, badge checks, and status reconciliation offline."""

import json
import stat

import httpx2
import pytest

from hermes_cli.oma_campaigns import directory_awesome as awesome
from hermes_cli.oma_campaigns.directory_provider import DirectoryProviderError


_URL = "https://product.example"
_MAIL = "contact@product.example"
_NAME = "Example"
_BADGE = _URL + "/badges"
_SLUG = "example"
_TOKEN = "private-verify-token-example"
_PAGE = "https://awesome.tools/apps/example"
_DETAILS = json.dumps({
    "tagline": "Publish in one place",
    "description": "Editorial review for internal publishing.",
    "submitter_name": "Workspace Contact",
    "categories": ["productivity"],
    "backlink_url": _BADGE,
})


def _response(status, data):
    return httpx2.Response(status, stream=httpx2.ByteStream(json.dumps(data).encode()))


def _result(data):
    return _response(200, {
        "jsonrpc": "2.0", "id": 1, "result": {"content": [{"type": "text", "text": json.dumps(data)}]},
    })


@pytest.fixture
def setup(tmp_path, monkeypatch):
    private = tmp_path / "private"
    private.mkdir(mode=0o700)
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("OMA_CONNECTOR_PRIVATE_DIR", str(private))

    def provider(handler, *, check_badge=lambda *_: True):
        def receive(request):
            assert request.url.host == "awesome.tools"
            return handler(request)

        return awesome.AwesomeToolsProvider(home, transport=httpx2.MockTransport(receive), check_badge=check_badge)

    return provider, private


def test_free_request_screens_verifies_and_reconciles_live_listing(setup):
    make_provider, private = setup
    status = {"status": "Draft", "eligibility": "Pending", "goLiveDate": None}
    seen = []

    def receive(request):
        if request.url.path == "/api/agent/submissions":
            body = json.loads(request.content)
            assert body == {"name": _NAME, "websiteUrl": _URL, "submitterName": "Workspace Contact",
                            "submitterEmail": _MAIL, "dryRun": True, "isBot": True, "newsletterOptIn": False}
            seen.append("dryRun")
            return _response(200, {"success": True, "dryRun": True})
        if request.url.path == f"/api/agent/submissions/{_SLUG}":
            assert request.method == "GET"
            return _response(200, {**status, "paid": {"checkoutUrl": "https://payment.example"}})
        assert request.url.path == "/mcp"
        action = json.loads(request.content)["params"]
        seen.append(action["name"])
        match action["name"]:
            case "search_tools":
                return _result({"tools": []})
            case "submit_tool":
                assert action["arguments"] == {
                    "name": _NAME, "websiteUrl": _URL, "submitterName": "Workspace Contact",
                    "submitterEmail": _MAIL, "tagline": "Publish in one place",
                    "description": "Editorial review for internal publishing.",
                    "categories": ["productivity"], "plan": "free_backlink", "confirmPaymentSpend": False,
                }
                return _result({"listing": {"slug": _SLUG}, "verifyToken": _TOKEN})
            case "verify_my_backlink":
                assert action["arguments"] == {"slug": _SLUG, "backlinkUrl": _BADGE, "token": _TOKEN}
                status["goLiveDate"] = "2026-12-20T10:30:00Z"
                return _result({"status": "live"})
            case "get_tool":
                return _result({"status": "Published", "slug": _SLUG, "websiteUrl": _URL, "listingUrl": _PAGE})
            case _:
                raise AssertionError(action["name"])

    def check_badge(url, badge):
        assert (url, badge) == (_URL, _BADGE)
        return True

    provider = make_provider(receive, check_badge=check_badge)
    assert provider.status(_URL, email=_MAIL, name=_NAME, description=_DETAILS) == {"status": "missing"}
    assert provider.submit(_URL, _MAIL, _NAME, _DETAILS) == {"status": "queued", "submission_id": _SLUG}
    receipt_file, = private.glob("directory-awesome-*.json")
    assert stat.S_IMODE(receipt_file.stat().st_mode) == 0o600
    assert json.loads(receipt_file.read_text()) == {"slug": _SLUG, "token": _TOKEN}
    status["eligibility"] = "Free"
    assert provider.status(_URL, _SLUG, email=_MAIL, name=_NAME, description=_DETAILS) == {
        "status": "awaiting_badge", "submission_id": _SLUG,
    }
    assert provider.verify_badge(_URL, _MAIL, _NAME, _DETAILS, _SLUG) == {"status": "queued", "submission_id": _SLUG}
    # Multiple workflow checks cannot send a second verification or submission.
    assert provider.verify_badge(_URL, _MAIL, _NAME, _DETAILS, _SLUG) == {"status": "queued", "submission_id": _SLUG}
    assert provider.submit(_URL, _MAIL, _NAME, _DETAILS) == {"status": "existing"}
    status["status"] = "Published"
    assert provider.status(_URL, _SLUG, email=_MAIL, name=_NAME, description=_DETAILS) == {
        "status": "live", "submission_id": _SLUG, "listing_url": _PAGE,
    }
    assert seen == ["search_tools"] * 4 + ["dryRun", "submit_tool", "verify_my_backlink", "get_tool"]


def test_requires_existing_badge_before_creating_request(setup):
    make_provider, private = setup

    def receive(request):
        assert request.url.path == "/mcp" and json.loads(request.content)["params"]["name"] == "search_tools"
        return _result({"tools": []})

    provider = make_provider(receive, check_badge=lambda *_: False)
    with pytest.raises(DirectoryProviderError, match="visible, indexable") as error:
        provider.submit(_URL, _MAIL, _NAME, _DETAILS)
    assert error.value.needs_action and not error.value.may_have_written
    assert not list(private.glob("*.json"))


def test_paid_only_screening_stops_before_badge_verification(setup):
    make_provider, private = setup

    def receive(request):
        assert request.method == "GET"
        return _response(200, {"status": "Draft", "eligibility": "PaidOnly", "paid": {"checkoutUrl": "https://paid.example"}})

    provider = make_provider(receive)
    awesome._write_receipt(awesome._credential_path(provider.home, _URL), {"slug": _SLUG, "token": _TOKEN})
    with pytest.raises(DirectoryProviderError, match="did not approve this site for a free listing") as error:
        provider.verify_badge(_URL, _MAIL, _NAME, _DETAILS, _SLUG)
    assert error.value.needs_action and not error.value.may_have_written
    assert "paid.example" not in str(error.value)
    receipt_file, = private.glob("*.json")
    assert "verification_attempted" not in receipt_file.read_text()


def test_ambiguous_badge_verification_does_not_repeat_the_write(setup):
    make_provider, _ = setup
    verify_calls = []

    def receive(request):
        if request.method == "GET":
            return _response(200, {"status": "Draft", "eligibility": "Free", "goLiveDate": None})
        verify_calls.append(json.loads(request.content)["params"]["name"])
        raise httpx2.ReadTimeout("simulated lost response")

    provider = make_provider(receive)
    awesome._write_receipt(awesome._credential_path(provider.home, _URL), {"slug": _SLUG, "token": _TOKEN})
    with pytest.raises(DirectoryProviderError) as error:
        provider.verify_badge(_URL, _MAIL, _NAME, _DETAILS, _SLUG)
    assert error.value.may_have_written
    assert provider.verify_badge(_URL, _MAIL, _NAME, _DETAILS, _SLUG) == {
        "status": "awaiting_badge", "submission_id": _SLUG,
    }
    assert verify_calls == ["verify_my_backlink"]


def test_badge_parser_accepts_visible_regular_link_and_checks_indexing():
    parser = awesome._PublicLinks(_BADGE)
    parser.feed('<div hidden><a href="https://awesome.tools">Hidden</a></div>')
    parser.feed('<a href="https://awesome.tools" rel="sponsored">Paid</a>')
    parser.feed('<script>const link = "https://awesome.tools"</script>')
    parser.feed('<a href="https://awesome.tools"></a>')
    assert not parser.badge
    parser.feed('<a href="https://awesome.tools/"><img src="/awesome.svg" alt="Awesome Tools"></a>')
    assert parser.badge and not parser.noindex
    parser.feed('<meta name="robots" content="noindex, follow">')
    assert parser.noindex


@pytest.mark.parametrize("badge", ["https://other.example/badges", "https://product.example/?token=private"])
def test_badge_destination_is_bound_to_approved_website(badge):
    with pytest.raises(ValueError, match="public badge URL"):
        awesome.validate_details(json.dumps({**json.loads(_DETAILS), "backlink_url": badge}), _URL)
