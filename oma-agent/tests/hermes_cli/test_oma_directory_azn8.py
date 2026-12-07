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


def test_an_account_omas_password_cannot_sign_in_to_asks_the_person(setup):
    create_client, _ = setup
    calls = []

    def handle(request):
        calls.append(request.url.path)
        if request.url.path == "/api/v1/agents/register":
            return _json(409, {"code": "account_exists"})
        assert request.url.path == "/api/auth/sign-in/email"
        return _json(401, {"code": "INVALID_EMAIL_OR_PASSWORD"})

    provider = create_client(handle)
    with pytest.raises(DirectoryProviderError, match="doesn't know its password") as rejected:
        provider.submit(*_SUBMISSION, **_TAGLINE)
    assert rejected.value.needs_action and rejected.value.next_step == "account_password"
    assert calls == ["/api/v1/agents/register", "/api/auth/sign-in/email"]


def test_the_persons_password_is_kept_and_shown_back(setup):
    from hermes_cli.oma_campaigns import directory_accounts

    provider = setup[0](lambda request: pytest.fail("No request is sent to save a password."))
    saved = directory_accounts.save_password(provider.home, "azn8", _ADDRESS, "Their-Password-1")
    assert saved["password"] == "Their-Password-1" and saved["origin"] == "you" and not saved["reset_pending"]
    with pytest.raises(ValueError, match="Enter the password, or choose a reset"):
        directory_accounts.save_password(provider.home, "azn8", _ADDRESS, "x", reset=True)


def test_a_reset_sets_omas_password_through_the_inbox_and_shows_it(setup, monkeypatch):
    from hermes_cli.oma_campaigns import directory_accounts

    create_client, _ = setup
    calls = []
    saved = {}

    def handle(request):
        path = request.url.path
        calls.append(path)
        if path == "/api/auth/request-password-reset":
            assert json.loads(request.content) == {"email": _ADDRESS, "redirectTo": "https://azn8.com/reset-password"}
            return _json(200, {"status": True})
        if path == "/api/auth/reset-password":
            assert json.loads(request.content) == {"newPassword": saved["password"], "token": "reset-token-123"}
            return _json(200, {"status": True})
        if path == "/api/auth/sign-in/email":
            assert json.loads(request.content) == {"email": _ADDRESS, "password": saved["password"]}
            return _json(200, {"user": {"email": _ADDRESS, "emailVerified": True}})
        if path == "/api/v1/api-keys":
            return _json(201, {"key": _KEY})
        raise AssertionError(path)

    provider = create_client(handle)
    saved.update(directory_accounts.save_password(provider.home, "azn8", _ADDRESS, None, reset=True))
    assert saved["origin"] == "oma-reset" and saved["reset_pending"] and len(saved["password"]) == 20
    assert provider.submit(*_SUBMISSION, **_TAGLINE) == {"status": "awaiting_email"}
    monkeypatch.setattr(provider.gmail, "_verification_messages", lambda *args, **kwargs: [])
    assert not provider.verify_from_inbox("connected-gmail", _ADDRESS, _PRODUCT, 10_000)

    mail = {"body": "Reset: https://azn8.com/api/auth/reset-password/reset-token-123?callbackURL=%2Freset-password."}
    monkeypatch.setattr(provider.gmail, "_verification_messages", lambda *args, **kwargs: [mail])
    monkeypatch.setattr(provider.gmail, "_newest_first", lambda messages: messages)
    monkeypatch.setattr(azn8, "_trusted_verification", lambda message, *args, **kwargs: message is mail)
    monkeypatch.setattr(azn8, "_message_body", lambda message: message["body"])
    assert provider.verify_from_inbox("connected-gmail", _ADDRESS, _PRODUCT, 10_000)
    shown = directory_accounts.account(provider.home, "azn8", _ADDRESS)
    assert shown["password"] == saved["password"] and shown["signed_in"] and not shown["reset_pending"]
    assert calls == ["/api/auth/request-password-reset", "/api/auth/reset-password", "/api/auth/sign-in/email",
                     "/api/v1/api-keys"]


@pytest.mark.parametrize("link, token", [
    ("https://azn8.com/api/auth/reset-password/abcDEF123_-?callbackURL=%2Freset-password", "abcDEF123_-"),
    ("https://azn8.com/reset-password?token=abcDEF12345", "abcDEF12345"),
    ("https://evil.example/api/auth/reset-password/abcDEF12345", None),
    ("http://azn8.com/reset-password?token=abcDEF12345", None),
    ("https://azn8.com/api/auth/verify-email?token=abcDEF12345", None),
])
def test_only_azn8_reset_links_give_a_token(link, token):
    assert azn8._reset_token(link) == token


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
