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


def test_approved_mime_uses_exact_mailbox_and_two_real_attachments(workspace):
    calls = []

    def upstream(request):
        assert str(request.url) == "https://backend.composio.dev/api/v3.1/tools/execute/proxy"
        assert request.headers["x-api-key"] == "fake-project-key"
        payload = json.loads(request.content)
        assert payload["connected_account_id"] == ACCOUNT and payload["user_id"] == "workspace-fixture"
        calls.append(payload)
        if payload["method"] == "GET":
            q = payload["parameters"][0]["value"]
            assert q == f"in:sent to:contact@feedmystartup.com rfc822msgid:{feed._mail_id(URL, EMAIL)}"
            assert payload["endpoint"] == "https://gmail.googleapis.com/gmail/v1/users/me/messages"
            return _reply({"resultSizeEstimate": 0})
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
    assert [item["method"] for item in calls] == ["GET", "POST"]


def test_sent_reconciliation_and_duplicate_precheck_never_send(workspace):
    calls = []

    def upstream(request):
        payload = json.loads(request.content)
        calls.append(payload["method"])
        return _reply({"messages": [{"id": "prior-id"}], "resultSizeEstimate": 1})

    provider = feed.FeedMyStartupProvider(workspace, transport=httpx2.MockTransport(upstream))
    assert provider.status(URL, email=EMAIL, name=TITLE, description=DESCRIPTION, account_id=ACCOUNT) == {
        "status": "queued", "submission_id": "prior-id",
    }
    assert provider.submit(URL, EMAIL, TITLE, DESCRIPTION, account_id=ACCOUNT) == {"status": "existing"}
    assert calls == ["GET", "GET"]


@pytest.mark.parametrize("response", [
    {"resultSizeEstimate": 3}, {"resultSizeEstimate": False},
    {"messages": [{"id": "mail1"}, {"id": "mail2"}], "resultSizeEstimate": 2},
])
def test_ambiguous_lookup_does_not_send(workspace, response):
    def upstream(request):
        assert json.loads(request.content)["method"] == "GET"
        return _reply(response)

    provider = feed.FeedMyStartupProvider(workspace, transport=httpx2.MockTransport(upstream))
    with pytest.raises(DirectoryProviderError, match="did not uniquely confirm"):
        provider.submit(URL, EMAIL, TITLE, DESCRIPTION, account_id=ACCOUNT)


def test_malformed_send_receipt_is_uncertain(workspace):
    replies = iter([_reply({"resultSizeEstimate": 0}), _reply({"threadId": "not-a-message-id"})])
    provider = feed.FeedMyStartupProvider(workspace, transport=httpx2.MockTransport(lambda _: next(replies)),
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
