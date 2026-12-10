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


def _board(handler, open_week=True):
    """Answer the public launch endpoint's open weeks, as OMA reads them before using the key."""
    def receive(request):
        if request.method == "GET" and request.url.path == "/api/agent/launch":
            return _response(200, {"weeks": [{"weekStart": "2027-02-15", "freeRemaining": int(open_week),
                                              "isOpen": open_week}]})
        return handler(request)
    return receive


def _response(code, data, headers=None):
    content = data.encode() if isinstance(data, str) else json.dumps(data).encode()
    return httpx2.Response(code, headers=headers, stream=httpx2.ByteStream(content))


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

    provider = SaasPageProvider(workspace, transport=httpx2.MockTransport(_board(receive)))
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
        if request.url.path == "/api/agent/launch":
            calls.append(json.loads(request.content))
            return _response(409, {"ok": False})
        return _sign_in(request)

    ticks = iter(range(0, 10_000, 50))
    provider = SaasPageProvider(workspace, transport=httpx2.MockTransport(_board(receive)),
                                read_mail=lambda *_: {"found": False}, sleep=lambda _: None,
                                clock=lambda: 1_800_000_000 + next(ticks))
    # The key saved for the approved inbox is never used for another one; OMA signs in for that inbox instead.
    with pytest.raises(DirectoryProviderError, match="has not reached the inbox"):
        provider.submit(URL, "other@example.com", TITLE, TEXT)
    assert not calls
    assert provider.submit(URL, EMAIL, TITLE, TEXT) == {"status": "existing"}
    assert len(calls) == 1 and calls[0]["dryRun"] is True


CSRF = "a" * 64
LINK = f"{ORIGIN}/api/auth/callback/email?callbackUrl=https%3A%2F%2Fwww.saaspa.ge%2Fagents&token=t0k&email=new%40example.com"
NEW_KEY = "sp_live_created_by_oma"


def _sign_in(request, seen=None):
    """SaaS Page's NextAuth email sign-in and its tRPC key route, as the live site answers them."""
    if seen is not None:
        seen.append((request.method, request.url.path))
    path = request.url.path
    if path == "/api/auth/csrf":
        return _response(200, {"csrfToken": CSRF},
                         {"set-cookie": f"__Host-next-auth.csrf-token={CSRF}%7Cx; Path=/; Secure"})
    if path == "/api/auth/signin/email":
        form = dict(httpx2.QueryParams(request.content.decode()))
        assert form["csrfToken"] == CSRF and form["json"] == "true" and "csrf-token" in request.headers["cookie"]
        return _response(200, {"url": f"{ORIGIN}/api/auth/verify-request?provider=email&type=email"})
    if path == "/api/auth/callback/email":
        return _response(302, "", {"location": f"{ORIGIN}/agents",
                                   "set-cookie": "__Secure-next-auth.session-token=session; Path=/; Secure; HttpOnly"})
    if path == "/api/trpc/apiKeys.create":
        assert "session-token=session" in request.headers["cookie"]
        assert json.loads(request.content) == {"0": {"name": "OMA"}}
        return _response(200, [{"result": {"data": {"id": "k1", "key": NEW_KEY}}}])
    raise AssertionError(path)


def test_oma_signs_in_with_the_mailed_link_and_creates_its_own_key(workspace):
    seen, launches = [], []

    def receive(request):
        if request.url.path == "/api/agent/launch":
            launches.append(request.headers["authorization"])
            return _response(200, {"ok": True})
        return _sign_in(request, seen)

    mail = iter([{"found": False}, {"found": True, "links": ["https://www.saaspa.ge/unsubscribe", LINK]}])
    provider = SaasPageProvider(workspace, transport=httpx2.MockTransport(_board(receive)),
                                read_mail=lambda *_: next(mail), sleep=lambda _: None, clock=lambda: 1_800_000_000)
    assert provider.status(URL, email="new@example.com", name=TITLE, description=TEXT) == {"status": "missing"}
    assert seen == [("GET", "/api/auth/csrf"), ("POST", "/api/auth/signin/email"),
                    ("GET", "/api/auth/callback/email"), ("POST", "/api/trpc/apiKeys.create")]
    assert launches == [f"Bearer {NEW_KEY}"]
    # The key is kept privately and reused: the next check signs in no more.
    assert provider._saved_key("new@example.com") == NEW_KEY
    provider.status(URL, email="new@example.com", name=TITLE, description=TEXT)
    assert len(seen) == 4 and launches == [f"Bearer {NEW_KEY}"] * 2


def test_a_rejected_key_is_dropped_so_the_next_check_makes_a_new_one(workspace):
    provider = SaasPageProvider(workspace, transport=httpx2.MockTransport(_board(lambda _: _response(401, {"ok": False}))))
    with pytest.raises(DirectoryProviderError, match="creates a new one") as exc:
        provider.submit(URL, EMAIL, TITLE, TEXT)
    assert not exc.value.needs_action
    assert provider._saved_key(EMAIL) is None


def test_a_full_board_waits_without_signing_in_or_blocking(workspace):
    seen = []

    def receive(request):
        seen.append(request.url.path)
        return _response(422, {"ok": False, "fieldErrors": {"weekStart": ["No free launch spots in the next 12 weeks."]}})

    provider = SaasPageProvider(workspace, transport=httpx2.MockTransport(_board(receive, open_week=False)))
    with pytest.raises(DirectoryProviderError, match="no free launch week open") as exc:
        provider.submit(URL, "new@example.com", TITLE, TEXT)
    assert not exc.value.needs_action and not seen
    # The same answer from a dry run (a week filled up in between) is also a wait, not a blocker.
    provider = SaasPageProvider(workspace, transport=httpx2.MockTransport(_board(receive)))
    with pytest.raises(DirectoryProviderError, match="no free launch week open") as exc:
        provider.submit(URL, EMAIL, TITLE, TEXT)
    assert not exc.value.needs_action and seen == ["/api/agent/launch"]


def test_a_refused_sign_in_link_saves_no_key(workspace):
    def receive(request):
        if request.url.path == "/api/auth/callback/email":
            return _response(302, "", {"location": f"{ORIGIN}/api/auth/error?error=Verification"})
        return _sign_in(request)

    provider = SaasPageProvider(workspace, transport=httpx2.MockTransport(_board(receive)),
                                read_mail=lambda *_: {"found": True, "links": [LINK]}, sleep=lambda _: None,
                                clock=lambda: 1_800_000_000)
    with pytest.raises(DirectoryProviderError, match="did not accept the sign-in link"):
        provider.submit(URL, "new@example.com", TITLE, TEXT)
    assert provider._saved_key("new@example.com") is None and provider._saved_key(EMAIL) == KEY


def test_ambiguous_write_without_an_id_fails_closed(workspace):
    replies = iter([_response(200, {"ok": True}), _response(201, {"ok": True, "productUrl": "https://other.example/product/x"})])
    provider = SaasPageProvider(workspace, transport=httpx2.MockTransport(_board(lambda _: next(replies))))
    with pytest.raises(DirectoryProviderError, match="without a verifiable listing receipt") as exc:
        provider.submit(URL, EMAIL, TITLE, TEXT)
    assert exc.value.may_have_written


def test_created_receipt_accepts_a_relative_product_url_and_stays_queued(workspace):
    replies = iter([_response(200, {"ok": True}), _response(201, {"data": {"url": "/product/" + PUBLIC_ID}})])
    provider = SaasPageProvider(workspace, transport=httpx2.MockTransport(_board(lambda _: next(replies))))
    assert provider.submit(URL, EMAIL, TITLE, TEXT) == {"status": "queued", "submission_id": PUBLIC_ID}


@pytest.mark.parametrize("overrides", [
    {"dryRun": False}, {"plan": "paid"}, {"weekStart": "2027-02-16"},
    {"logo": "https://127.0.0.1/file.png"}, {"images": []}, {"hasFreePlan": 1},
])
def test_fields_require_valid_approved_and_free_route_inputs(overrides):
    with pytest.raises(ValueError, match="SaaS Page"):
        validate_details(json.dumps({**DETAILS, **overrides}), URL)
