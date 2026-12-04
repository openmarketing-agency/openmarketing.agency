"""Exercise the SaaS Page Agent API and its public receipt checks with offline responses."""

import json
import stat

import httpx2
import pytest

from hermes_cli.oma_campaigns.directory_provider import DirectoryProviderError
from hermes_cli.oma_campaigns.directory_saaspage import SaasPageProvider, save_api_key, validate_details

URL = "https://example.com/"
EMAIL = "approved@example.com"
TITLE = "Example Notes"
KEY = "sp_live_fixture_only"
PUBLIC_ID = "cmrexample"
ORIGIN = "https://www.saaspa.ge"
PAGE = f"{ORIGIN}/product/{PUBLIC_ID}"
DETAILS = {
    "tagline": "Collaborative notes with category organization",
    "description": "Organize collaborative notes into categories and share them with teammates.",
    "longDescription": "Organize collaborative notes into categories and share them with teammates. " * 3,
    "logo": URL + "logo.png",
    "images": [URL + "screenshot.png"],
    "category": "productivity",
    "tags": ["notes", "teamwork", "editor"],
    "productType": "Web App",
    "pricingModel": "Freemium",
    "hasFreePlan": True,
    "developmentStage": "Live",
    "weekStart": "next-open",
}
TEXT = json.dumps(DETAILS)


@pytest.fixture
def workspace(tmp_path, monkeypatch):
    home, private = tmp_path / "hermes", tmp_path / "private"
    home.mkdir()
    private.mkdir(mode=0o700)
    monkeypatch.setenv("OMA_CONNECTOR_PRIVATE_DIR", str(private))
    save_api_key(home, KEY, EMAIL)
    assert stat.S_IMODE((private / "directory-saaspage.json").stat().st_mode) == 0o600
    return home


def _response(code, data):
    content = data.encode() if isinstance(data, str) else json.dumps(data).encode()
    return httpx2.Response(code, stream=httpx2.ByteStream(content))


def test_free_submission_is_validated_and_stays_queued(workspace):
    calls = []

    def receive(request):
        assert request.url.path == "/api/agent/launch"
        assert request.url.host == "www.saaspa.ge"
        assert request.headers["authorization"] == f"Bearer {KEY}"
        payload = json.loads(request.content)
        calls.append(payload)
        if payload.get("dryRun"):
            return _response(200, {"ok": True})
        return _response(201, {"ok": True, "productUrl": PAGE, "weekStart": "2027-02-15", "status": "PENDING"})

    provider = SaasPageProvider(workspace, transport=httpx2.MockTransport(receive))
    assert provider.status(URL, email=EMAIL, name=TITLE, description=TEXT) == {"status": "missing"}
    assert provider.submit(URL, EMAIL, TITLE, TEXT) == {
        "status": "queued", "submission_id": PUBLIC_ID, "launch_date": "2027-02-15",
    }
    exact = {"url": URL, "name": TITLE, **DETAILS}
    assert calls == [{**exact, "dryRun": True}, {**exact, "dryRun": True}, exact]


def test_public_confirmation_checks_the_receipt_and_target_without_sending_key(workspace):
    public = (
        f'<link rel="canonical" href="{PAGE}">'
        '<meta name="description" content="Example Notes. Launched on Saaspa.ge.">'
        f'<a href="{URL}">Visit Website</a>'
    )
    responses = iter([_response(404, ""), _response(200, public.replace(URL, "https://other.example/")),
                      _response(200, public)])

    def receive(request):
        assert request.method == "GET"
        assert request.url.path == "/product/" + PUBLIC_ID
        assert "authorization" not in request.headers
        return next(responses)

    provider = SaasPageProvider(workspace, transport=httpx2.MockTransport(receive))
    fields = {"email": EMAIL, "name": TITLE, "description": TEXT}
    assert provider.status(URL, PUBLIC_ID, **fields)["status"] == "queued"
    assert provider.status(URL, PUBLIC_ID, **fields)["status"] == "queued"
    assert provider.status(URL, PUBLIC_ID, **fields) == {
        "status": "live", "submission_id": PUBLIC_ID, "listing_url": PAGE,
    }


def test_duplicate_and_wrong_mailbox_never_submit(workspace):
    calls = []

    def receive(request):
        calls.append(json.loads(request.content))
        return _response(409, {"ok": False})

    provider = SaasPageProvider(workspace, transport=httpx2.MockTransport(receive))
    with pytest.raises(DirectoryProviderError, match="approved Gmail address"):
        provider.submit(URL, "other@example.com", TITLE, TEXT)
    assert not calls
    assert provider.submit(URL, EMAIL, TITLE, TEXT) == {"status": "existing"}
    assert len(calls) == 1 and calls[0]["dryRun"] is True


def test_ambiguous_write_without_an_id_fails_closed(workspace):
    replies = iter([_response(200, {"ok": True}), _response(201, {"ok": True, "productUrl": "https://other.example/product/x"})])
    provider = SaasPageProvider(workspace, transport=httpx2.MockTransport(lambda _: next(replies)))
    with pytest.raises(DirectoryProviderError, match="without a verifiable listing receipt") as exc:
        provider.submit(URL, EMAIL, TITLE, TEXT)
    assert exc.value.may_have_written


def test_created_receipt_accepts_a_relative_product_url_and_stays_queued(workspace):
    replies = iter([_response(200, {"ok": True}), _response(201, {"data": {"url": "/product/" + PUBLIC_ID}})])
    provider = SaasPageProvider(workspace, transport=httpx2.MockTransport(lambda _: next(replies)))
    assert provider.submit(URL, EMAIL, TITLE, TEXT) == {"status": "queued", "submission_id": PUBLIC_ID}


@pytest.mark.parametrize("overrides", [
    {"dryRun": False}, {"plan": "paid"}, {"weekStart": "2027-02-16"},
    {"logo": "https://127.0.0.1/file.png"}, {"images": []}, {"hasFreePlan": 1},
])
def test_fields_require_valid_approved_and_free_route_inputs(overrides):
    with pytest.raises(ValueError, match="SaaS Page"):
        validate_details(json.dumps({**DETAILS, **overrides}), URL)
