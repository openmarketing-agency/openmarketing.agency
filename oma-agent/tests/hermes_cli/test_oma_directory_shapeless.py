"""Check the Shapeless Directory submission, private claim, and badge follow-up offline."""

import json
import stat

import httpx2
import pytest

from hermes_cli.oma_campaigns import directory_shapeless as shapeless
from hermes_cli.oma_campaigns.directory_provider import DirectoryProviderError

_PRODUCT = "https://www.example.org/"
_EMAIL = "maker@example.org"
_NAME = "Example Notes"
_CLAIM = "slc_demo_claim_credential"
_SLUG = "example-notes"
_PAGE = f"https://shapelessai.com/ai-tools/{_SLUG}"
_COPY = {
    "tagline": "Turn meeting transcripts into next steps",
    "description": "Use this example product to draft useful notes from a meeting. The notes include key topics, decisions and next steps, so a team can pick up where it left off.",
    "categories": ["meetings-and-notes"],
    "pricing": "freemium",
}


def _json(status, payload):
    return httpx2.Response(status, stream=httpx2.ByteStream(json.dumps(payload).encode()))


@pytest.fixture
def setup(tmp_path, monkeypatch):
    private = tmp_path / "private"
    private.mkdir(mode=0o700)
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("OMA_CONNECTOR_PRIVATE_DIR", str(private))

    def mock(handler):
        def checked(request):
            assert request.url.host == "shapelessai.com"
            return handler(request)

        def client(origin):
            assert origin == "https://shapelessai.com"
            return httpx2.Client(base_url=origin, transport=httpx2.MockTransport(checked), follow_redirects=False)

        monkeypatch.setattr(shapeless, "_client", client)
        return shapeless.ShapelessDirectoryProvider(home)

    return mock, private


def test_shapeless_tracks_editorial_approval_and_verifies_an_existing_badge(setup):
    mock, private = setup
    live = False

    def handle(request):
        nonlocal live
        path = request.url.path
        if path == "/api/ai-tools":
            assert request.method == "GET" and "Authorization" not in request.headers
            return _json(200, {"count": 0, "tools": []})
        if path == "/api/ai-tools/submit":
            assert request.method == "POST" and "Authorization" not in request.headers
            assert json.loads(request.content) == {
                **_COPY, "homepage": _PRODUCT, "name": _NAME, "email": _EMAIL, "via": "api",
            }
            return _json(200, {"ok": True, "status": "pending", "page": _PAGE, "slug": _SLUG, "claimToken": _CLAIM})
        if path == f"/api/ai-tools/{_SLUG}/verify":
            assert request.method == "POST" and request.headers["Authorization"] == f"Bearer {_CLAIM}"
            live = True
            return _json(200, {"ok": True, "slug": _SLUG, "badge": {"verified": True}, "status": "live"})
        assert path == f"/api/ai-tools/{_SLUG}" and request.method == "GET"
        if "Authorization" in request.headers:
            assert request.headers["Authorization"] == f"Bearer {_CLAIM}"
            return _json(200, {"ok": True, "listing": {"slug": _SLUG, "homepage": _PRODUCT, "status": "approved"}})
        if live:
            return _json(200, {"ok": True, "listing": {"slug": _SLUG, "page": _PAGE, "homepage": _PRODUCT}})
        return _json(404, {"error": "No such listing."})

    provider = mock(handle)
    content = json.dumps(_COPY)
    assert provider.status(_PRODUCT) == {"status": "missing"}
    assert provider.submit(_PRODUCT, _EMAIL, _NAME, content) == {"status": "queued", "submission_id": _SLUG}
    claim_path, = private.glob("directory-shapeless-*.json")
    assert stat.S_IMODE(claim_path.stat().st_mode) == 0o600
    assert json.loads(claim_path.read_text()) == {"host": "example.org", "token": _CLAIM}
    assert provider.status(_PRODUCT, _SLUG) == {"status": "awaiting_badge", "submission_id": _SLUG}
    assert provider.verify_badge(_PRODUCT, _EMAIL, _NAME, content, _SLUG) == {"status": "queued", "submission_id": _SLUG}
    assert provider.status(_PRODUCT, _SLUG) == {"status": "live", "submission_id": _SLUG, "listing_url": _PAGE}


def test_shapeless_checks_an_exact_product_and_never_reports_duplicate_as_submitted(setup):
    mock, private = setup

    def handle(request):
        if request.method == "GET":
            return _json(200, {"count": 2, "tools": [
                {"slug": "other-notes", "page": "https://shapelessai.com/ai-tools/other-notes", "homepage": "https://other.example"},
                {"slug": _SLUG, "page": _PAGE, "homepage": _PRODUCT},
            ]})
        assert request.url.path == "/api/ai-tools/submit"
        return _json(409, {"existing": _PAGE})

    provider = mock(handle)
    assert provider.status(_PRODUCT) == {"status": "live", "submission_id": _SLUG, "listing_url": _PAGE}
    assert provider.submit(_PRODUCT, _EMAIL, _NAME, json.dumps(_COPY)) == {"status": "existing"}
    assert not list(private.iterdir())


def test_shapeless_never_uses_saved_token_with_a_different_product(setup):
    mock, private = setup
    claim_path = private / f"directory-shapeless-{_SLUG}.json"
    claim_path.touch(mode=0o600)
    claim_path.write_text(json.dumps({"host": "other.example", "token": _CLAIM}))
    provider = mock(lambda _: pytest.fail("the claim belongs to another product"))
    with pytest.raises(DirectoryProviderError, match="approved Shapeless Directory listing"):
        provider.verify_badge(_PRODUCT, _EMAIL, _NAME, json.dumps(_COPY), _SLUG)


def test_shapeless_rejects_fields_outside_the_approved_payload():
    with pytest.raises(ValueError, match="requires tagline"):
        shapeless.validate_details(json.dumps({**_COPY, "email": "other@example.org"}), _PRODUCT)
