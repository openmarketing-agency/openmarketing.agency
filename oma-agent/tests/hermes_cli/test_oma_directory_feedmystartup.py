"""Check FeedMyStartup's pinned Gmail send, attachments, and reconciliation offline."""

from base64 import urlsafe_b64decode
from email import policy
from email.parser import BytesParser
import json

import httpx2
import pytest

from hermes_cli.oma_campaigns import directory_feedmystartup as feed
from hermes_cli.oma_campaigns.directory_provider import DirectoryProviderError

URL = "https://example.com/"
EMAIL = "founder@example.com"
ACCOUNT = "ca_pinned"
TITLE = "Example Notes"
DETAILS = {"article": "Product notes describe the startup and its collaborators. " * 100,
           "images": [URL + "image1.png", URL + "image2.jpeg"]}
DESCRIPTION = json.dumps(DETAILS)
PNG = b"\x89PNG\r\n\x1a\nfixture"
JPEG = b"\xff\xd8\xfffixture"


def _reply(data, *, code=200, status=200):
    return httpx2.Response(code, stream=httpx2.ByteStream(json.dumps({"status": status, "data": data}).encode()))


@pytest.fixture
def workspace(tmp_path, monkeypatch):
    monkeypatch.setattr(feed, "composio_credentials", lambda _: (
        {"url": "https://backend.composio.dev/tool_router/someid/mcp?user_id=workspace-fixture"}, "fake-project-key",
    ))

    def mailbox(_self, address, account_id=None):
        assert (address, account_id) == (EMAIL, ACCOUNT)
        return ACCOUNT

    monkeypatch.setattr(feed.FeedMyStartupProvider, "mailbox", mailbox)
    return tmp_path


def _router(monkeypatch, sent=None, *, send=None):
    """The Gmail tool router: Sent-folder lookups, and a send when Proxy Execute is refused."""
    calls = []

    def execute(_self, slug, arguments, *, account=None):
        assert account == ACCOUNT
        calls.append((slug, arguments))
        if slug == "GMAIL_FETCH_EMAILS":
            assert arguments["query"] == (f'in:sent to:contact@feedmystartup.com {{rfc822msgid:{feed._mail_id(URL, EMAIL)} '
                                          'subject:"Startup submission for example.com"}')
            return {"messages": [] if sent is None else sent}
        assert slug == "GMAIL_SEND_EMAIL" and send is not None
        return send(arguments)

    monkeypatch.setattr(feed.FeedMyStartupProvider, "_execute", execute)
    return calls


def test_approved_mime_uses_exact_mailbox_and_two_real_attachments(workspace, monkeypatch):
    router = _router(monkeypatch)
    calls = []

    def upstream(request):
        assert str(request.url) == "https://backend.composio.dev/api/v3.1/tools/execute/proxy"
        assert request.headers["x-api-key"] == "fake-project-key"
        payload = json.loads(request.content)
        assert payload["connected_account_id"] == ACCOUNT and payload["user_id"] == "workspace-fixture"
        calls.append(payload)
        assert payload["endpoint"] == "https://gmail.googleapis.com/gmail/v1/users/me/messages/send"
        body = payload["body"]["raw"]
        decoded = urlsafe_b64decode(body + "=" * (-len(body) % 4))
        message = BytesParser(policy=policy.default).parsebytes(decoded)
        assert message["From"] == EMAIL and message["To"] == "contact@feedmystartup.com"
        assert message["Message-ID"] == f"<{feed._mail_id(URL, EMAIL)}>"
        assert message.get_body().get_content().replace("\r\n", "\n") == f"{TITLE}\n{URL}\n\n{DETAILS['article']}\n"
        attachments = [(part.get_content_type(), part.get_payload(decode=True)) for part in message.iter_attachments()]
        assert attachments == [("image/png", PNG), ("image/jpeg", JPEG)]
        return _reply({"id": "gmail-accepted-id"})

    provider = feed.FeedMyStartupProvider(
        workspace, transport=httpx2.MockTransport(upstream),
        fetch_image=lambda url: ("png", PNG) if url == DETAILS["images"][0] else ("jpeg", JPEG),
    )
    assert provider.submit(URL, EMAIL, TITLE, DESCRIPTION, account_id=ACCOUNT) == {
        "status": "queued", "submission_id": "gmail-accepted-id",
    }
    assert len(calls) == 1 and [slug for slug, _ in router] == ["GMAIL_FETCH_EMAILS"]


@pytest.mark.parametrize("refusal", [_reply({}, code=401), _reply({}, status=403)])
def test_a_key_proxy_execute_refuses_sends_through_the_gmail_router(workspace, monkeypatch, refusal):
    sends = []

    def send(arguments):
        sends.append(arguments)
        return {"id": "router-sent-id", "threadId": "thread"}

    router = _router(monkeypatch, send=send)
    provider = feed.FeedMyStartupProvider(workspace, transport=httpx2.MockTransport(lambda _: refusal),
                                         fetch_image=lambda url: ("png", PNG))
    assert provider.submit(URL, EMAIL, TITLE, DESCRIPTION, account_id=ACCOUNT) == {
        "status": "queued", "submission_id": "router-sent-id",
    }
    [arguments] = sends
    assert arguments["recipient_email"] == "contact@feedmystartup.com" and arguments["from_email"] == EMAIL
    assert arguments["subject"] == "Startup submission for example.com" and arguments["is_html"] is True
    assert all(f'<img src="{image}"' in arguments["body"] for image in DETAILS["images"])
    assert "Product notes describe the startup" in arguments["body"] and URL in arguments["body"]
    assert [slug for slug, _ in router] == ["GMAIL_FETCH_EMAILS", "GMAIL_SEND_EMAIL"]


def test_a_failed_router_send_is_uncertain(workspace, monkeypatch):
    def send(_arguments):
        raise DirectoryProviderError("A Composio directory action failed.")

    _router(monkeypatch, send=send)
    provider = feed.FeedMyStartupProvider(workspace, transport=httpx2.MockTransport(lambda _: _reply({}, code=401)),
                                         fetch_image=lambda url: ("png", PNG))
    with pytest.raises(DirectoryProviderError, match="did not confirm") as caught:
        provider.submit(URL, EMAIL, TITLE, DESCRIPTION, account_id=ACCOUNT)
    assert caught.value.may_have_written


def test_sent_reconciliation_and_duplicate_precheck_never_send(workspace, monkeypatch):
    router = _router(monkeypatch, sent=[{"messageId": "prior-id"}])
    provider = feed.FeedMyStartupProvider(workspace, transport=httpx2.MockTransport(lambda _: pytest.fail("sent")))
    assert provider.status(URL, email=EMAIL, name=TITLE, description=DESCRIPTION, account_id=ACCOUNT) == {
        "status": "queued", "submission_id": "prior-id",
    }
    assert provider.submit(URL, EMAIL, TITLE, DESCRIPTION, account_id=ACCOUNT) == {"status": "existing"}
    assert [slug for slug, _ in router] == ["GMAIL_FETCH_EMAILS", "GMAIL_FETCH_EMAILS"]


@pytest.mark.parametrize("sent", [[{"id": "mail1"}, {"id": "mail2"}], [{"threadId": "no-id"}], None])
def test_ambiguous_lookup_does_not_send(workspace, monkeypatch, sent):
    def execute(_self, slug, arguments, *, account=None):
        assert slug == "GMAIL_FETCH_EMAILS"
        return {"messages": sent} if sent is not None else {"resultSizeEstimate": 3}

    monkeypatch.setattr(feed.FeedMyStartupProvider, "_execute", execute)
    provider = feed.FeedMyStartupProvider(workspace, transport=httpx2.MockTransport(lambda _: pytest.fail("sent")))
    with pytest.raises(DirectoryProviderError, match="did not uniquely confirm"):
        provider.submit(URL, EMAIL, TITLE, DESCRIPTION, account_id=ACCOUNT)


def test_malformed_send_receipt_is_uncertain(workspace, monkeypatch):
    _router(monkeypatch)
    provider = feed.FeedMyStartupProvider(workspace,
                                         transport=httpx2.MockTransport(lambda _: _reply({"threadId": "not-a-message-id"})),
                                         fetch_image=lambda _: ("png", PNG))
    with pytest.raises(DirectoryProviderError, match="safe .* send receipt") as caught:
        provider.submit(URL, EMAIL, TITLE, DESCRIPTION, account_id=ACCOUNT)
    assert caught.value.may_have_written


@pytest.mark.parametrize("override", [
    {"article": "Too short."}, {"images": ["https://different.example/one.png", URL + "two.png"]},
    {"images": [URL + "same.png", URL + "same.png"]}, {"cc": "unexpected@example.com"},
])
def test_approved_editorial_requirements(override):
    with pytest.raises(ValueError, match="FeedMyStartup requires"):
        feed.validate_details(json.dumps({**DETAILS, **override}), URL)
