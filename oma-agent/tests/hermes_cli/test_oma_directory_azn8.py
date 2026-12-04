"""Exercise AZN8 registration, shared Gmail verification, and duplicate-safe publishing offline."""

from base64 import urlsafe_b64encode
import json
import stat

import httpx2
import pytest

from hermes_cli.oma_campaigns import directory_azn8 as azn8
from hermes_cli.oma_campaigns.directory_provider import DirectoryProviderError


_ADDRESS = "maker@example.org"
_PRODUCT = "https://example.org/product"
_SUBMISSION = (_PRODUCT, _ADDRESS, "Example Tools", "Tools for testing a directory provider.")
_TAGLINE = {"tagline": "Test a directory provider"}
_KEY = "azn8_example_test_key"


def _link(address=_ADDRESS, **extra):
    payload = urlsafe_b64encode(json.dumps({"email": address, **extra}).encode()).decode().rstrip("=")
    return f"https://azn8.com/api/auth/verify-email?token=header.{payload}.signature&callbackURL=https%3A%2F%2Felsewhere.example"


def _json(status, data):
    return httpx2.Response(status, headers={"Content-Type": "application/json"}, stream=httpx2.ByteStream(json.dumps(data).encode()))


def _search(*rows):
    return _json(200, {"listings": rows, "limit": 50, "total": len(rows)})


@pytest.fixture
def setup(tmp_path, monkeypatch):
    private = tmp_path / "private"
    private.mkdir(mode=0o700)
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("OMA_CONNECTOR_PRIVATE_DIR", str(private))
    monkeypatch.setattr(azn8, "time", lambda: 10_000)

    def setup_client(handler):
        def checked(request):
            assert request.url.host == "azn8.com"
            return handler(request)

        monkeypatch.setattr(azn8, "_client", lambda: httpx2.Client(
            base_url="https://azn8.com", transport=httpx2.MockTransport(checked), follow_redirects=False,
        ))
        return azn8.AZN8Provider(home)

    return setup_client, private


def test_register_verify_and_publish_free_listing_on_one_pinned_mailbox(setup, monkeypatch):
    create_client, private = setup
    calls = []
    password = None

    def handle(request):
        nonlocal password
        path = request.url.path
        calls.append(path)
        if path == "/api/v1/agents/register":
            body = json.loads(request.content)
            assert body["email"] == _ADDRESS and body["name"] == _SUBMISSION[2]
            password = body["password"]
            account, = private.glob("directory-azn8-*.json")
            assert json.loads(account.read_text())["password"] == password
            assert stat.S_IMODE(account.stat().st_mode) == 0o600
            return _json(202, {"verification_required": True, "api_key": None})
        if path == "/api/auth/verify-email":
            assert set(request.url.params) == {"token"}
            return _json(200, {"status": True})
        if path == "/api/auth/sign-in/email":
            assert json.loads(request.content) == {"email": _ADDRESS, "password": password}
            response = _json(200, {"user": {"email": _ADDRESS, "emailVerified": True}})
            response.headers["Set-Cookie"] = "better-auth.session_token=temporary; Path=/; Secure"
            return response
        if path == "/api/v1/api-keys":
            assert "better-auth.session_token=temporary" in request.headers["Cookie"]
            return _json(201, {"key": _KEY})
        if path == "/api/v1/listings":
            assert request.headers["Authorization"] == f"Bearer {_KEY}"
            if request.method == "GET":
                assert request.url.params["mine"] == "1"
                return _search()
            assert json.loads(request.content) == {
                "website_url": _PRODUCT, "name": _SUBMISSION[2], "description": _SUBMISSION[3], **_TAGLINE,
            }
            return _json(201, {"url": "https://azn8.com/listing/example-tools", "status": "live"})
        raise AssertionError(path)

    provider = create_client(handle)

    def gmail(account_id, address, started_at, *, venue, paths):
        assert (account_id, address, started_at, venue, paths) == (
            "connected-gmail", _ADDRESS, 10_000, "azn8.com", ("/api/auth/verify-email",),
        )
        return _link()

    monkeypatch.setattr(provider.gmail, "find_verification_url", gmail)
    assert provider.submit(*_SUBMISSION, **_TAGLINE) == {"status": "awaiting_email"}
    assert provider.verify_from_inbox("connected-gmail", _ADDRESS, _PRODUCT, 10_000)
    assert provider.verify_from_inbox("connected-gmail", _ADDRESS, _PRODUCT, 10_000)
    assert provider.publish(*_SUBMISSION, **_TAGLINE) == {
        "status": "live", "submission_id": "example-tools", "listing_url": "https://azn8.com/listing/example-tools",
    }
    assert calls == ["/api/v1/agents/register", "/api/auth/verify-email", "/api/auth/sign-in/email", "/api/v1/api-keys",
                     "/api/v1/listings", "/api/v1/listings"]


def test_existing_account_is_left_alone_when_saved_password_cannot_sign_in(setup):
    create_client, _ = setup
    calls = []

    def handle(request):
        calls.append(request.url.path)
        if request.url.path == "/api/v1/agents/register":
            return _json(409, {"code": "account_exists"})
        assert request.url.path == "/api/auth/sign-in/email"
        return _json(401, {"code": "INVALID_EMAIL_OR_PASSWORD"})

    provider = create_client(handle)
    with pytest.raises(DirectoryProviderError, match="saved sign-in did not match") as rejected:
        provider.submit(*_SUBMISSION, **_TAGLINE)
    assert rejected.value.needs_action
    assert calls == ["/api/v1/agents/register", "/api/auth/sign-in/email"]


def test_recovery_uses_owned_listing_inventory_and_does_not_overwrite_a_match(setup):
    create_client, _ = setup
    calls = []

    def handle(request):
        calls.append((request.method, request.url.path))
        if request.url.path == "/api/v1/agents/register":
            return _json(201, {"api_key": {"key": _KEY}})
        assert request.method == "GET" and request.url.path == "/api/v1/listings"
        assert request.headers["Authorization"] == f"Bearer {_KEY}"
        return _search({"website_url": "https://www.example.org/old-path", "slug": "example-tools", "status": "pending"})

    provider = create_client(handle)
    assert provider.submit(*_SUBMISSION, **_TAGLINE) == {"status": "ready"}
    assert provider.status(_PRODUCT, email=_ADDRESS) == {"status": "queued", "submission_id": "example-tools"}
    assert provider.publish(*_SUBMISSION, **_TAGLINE) == {"status": "existing", "submission_id": "example-tools"}
    assert calls == [("POST", "/api/v1/agents/register"), ("GET", "/api/v1/listings"), ("GET", "/api/v1/listings")]


def test_unconfirmed_public_duplicate_is_not_reported_as_our_listing(setup):
    create_client, _ = setup

    def handle(request):
        if request.url.path == "/api/v1/agents/register":
            return _json(201, {"api_key": {"key": _KEY}})
        if request.method == "GET":
            return _search()
        return _json(200, {"url": "https://azn8.com/listing/someone-elses-listing", "status": "live"})

    provider = create_client(handle)
    assert provider.submit(*_SUBMISSION, **_TAGLINE) == {"status": "ready"}
    assert provider.publish(*_SUBMISSION, **_TAGLINE) == {"status": "existing"}


@pytest.mark.parametrize("verification_link", [
    _link("other@example.org"), _link(updateTo="new@example.org"),
    _link().replace("https://azn8.com/", "https://azn8.com.evil.example/"),
    _link().replace("verify-email", "reset-password"),
])
def test_wrong_account_or_unexpected_verification_route_is_never_opened(setup, monkeypatch, verification_link):
    create_client, _ = setup

    def handle(request):
        assert request.url.path == "/api/v1/agents/register"
        return _json(202, {"verification_required": True})

    provider = create_client(handle)
    monkeypatch.setattr(provider.gmail, "find_verification_url", lambda *args, **kwargs: verification_link)
    assert provider.submit(*_SUBMISSION, **_TAGLINE) == {"status": "awaiting_email"}
    with pytest.raises(DirectoryProviderError, match="matching account verification link"):
        provider.verify_from_inbox("connected-gmail", _ADDRESS, _PRODUCT, 10_000)
