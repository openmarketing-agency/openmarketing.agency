"""Exercise the Composio directory adapter with sanitized, offline tool responses."""

from base64 import urlsafe_b64encode
import json
from types import SimpleNamespace

import pytest

from hermes_cli.oma_campaigns import directory_provider as provider


EMAIL = "owner@example.com"
PRODUCT = "https://www.example.com/"
STARTED = 1796200000
TOKEN = "fixture-verification-token"


def _response(data):
    return SimpleNamespace(structuredContent={"successful": True, "data": data}, content=[])


def _message(*, sender="Toolfound <workflows@toolfound.com>", recipient=EMAIL, timestamp=STARTED + 60,
             destination="toolfound.com", correlation="www.example.com", auth=True, token=TOKEN,
             verification_path="/submit/verify", token_parameter="token", sender_domain="toolfound.com", link=None):
    link = link or f"https://{destination}{verification_path}?{token_parameter}={token}"
    body = f'<p>Verify {correlation}.</p><a href="{link}">Confirm</a>'
    return {
        "internalDate": str(timestamp * 1000),
        "payload": {
            "mimeType": "multipart/alternative",
            "headers": [{"name": key, "value": value} for key, value in {
                "From": sender, "To": recipient, "Subject": "Verify your Toolfound submission",
                "Authentication-Results": f"mx.google.com; dmarc={'pass' if auth else 'fail'} header.from={sender_domain}",
            }.items()],
            "parts": [{"mimeType": "text/html", "body": {"data": urlsafe_b64encode(body.encode()).decode().rstrip("=")}}],
        },
    }


@pytest.fixture
def router(monkeypatch):
    calls = []
    results = {
        "GMAIL_GET_PROFILE": {"emailAddress": EMAIL},
        "GMAIL_FETCH_EMAILS": {"messages": [_message()]},
        "TOOLFOUND_MCP_TOOLFOUND_SUBMIT_PRODUCT": {
            "ok": True, "submission_id": "launch_123", "launch_date": "2026-12-13",
            "status": "pending_verification", "verify_token": TOKEN, "paid_offers": ["discard"],
        },
        "TOOLFOUND_MCP_TOOLFOUND_VERIFY_SUBMISSION": {"verified": True},
        "TOOLFOUND_MCP_TOOLFOUND_GET_LAUNCH_STATUS": {
            "ok": True, "status": "launched", "launch_date": "2026-12-13",
            "listing_url": "https://toolfound.com/tool/example",
        },
    }

    def call(home, name, arguments):
        calls.append((home, name, arguments))
        if name == "COMPOSIO_MANAGE_CONNECTIONS":
            return _response({"results": {"gmail": {"accounts": [
                {"id": "ca_work", "status": "ACTIVE"}, {"id": "ca_personal", "status": "ACTIVE"},
                {"id": "ca_retired", "status": "INACTIVE"},
            ]}}})
        assert name == "COMPOSIO_MULTI_EXECUTE_TOOL"
        tool, = arguments["tools"]
        slug = tool["tool_slug"]
        payload = results[slug]
        if slug == "GMAIL_GET_PROFILE" and tool["account"] == "ca_personal":
            payload = {"emailAddress": "personal@example.com"}
        if isinstance(payload, Exception):
            raise payload
        toolfound_error = slug.startswith("TOOLFOUND_") and payload.get("ok") is False
        if slug.startswith("TOOLFOUND_"):
            payload = {"content": [{"type": "text", "text": json.dumps(payload)}], "isError": toolfound_error}
        result = _response({"results": [{"tool_slug": slug, "response": {"successful": not toolfound_error, "data": payload}}]})
        result.isError = toolfound_error
        return result

    monkeypatch.setattr(provider, "_call_router", call)
    return calls, results


def test_shared_gmail_accepts_only_the_exact_azn8_verification_link(tmp_path, router):
    calls, results = router
    options = {"sender": "AZN8 <verify@azn8.com>", "sender_domain": "azn8.com", "destination": "azn8.com",
               "verification_path": "/api/auth/verify-email", "token": "part1.part2.part3&callbackURL=https://example.test"}
    link = "https://azn8.com/api/auth/verify-email?token=part1.part2.part3"
    results["GMAIL_FETCH_EMAILS"]["messages"] = [
        _message(**{**options, "destination": "example.test"}),
        _message(**{**options, "timestamp": STARTED - 1}),
        _message(**{**options, "verification_path": "/api/auth/reset-password"}),
        _message(**{**options, "auth": False}),
        _message(**options),
    ]
    gmail = provider.DirectoryGmail(tmp_path)
    assert gmail.find_verification_url("ca_work", EMAIL, STARTED, venue="azn8.com",
                                       paths=("/api/auth/verify-email",)) == link
    assert calls[-1][2]["tools"][0]["account"] == "ca_work"
    assert "from:azn8.com" in calls[-1][2]["tools"][0]["arguments"]["query"]


def test_confirmation_link_requires_the_venue_sender_and_this_product(tmp_path, router):
    _, results = router
    options = {"sender": "NowFound <hello@nowfound.app>", "sender_domain": "nowfound.app", "destination": "nowfound.app",
               "verification_path": "/confirm", "token": "abc123def456"}
    results["GMAIL_FETCH_EMAILS"]["messages"] = [
        _message(**{**options, "auth": False, "token": "spoofed000000"}),
        _message(**{**options, "correlation": "other.example", "token": "otherproduct1"}),
        _message(**{**options, "destination": "nowfound.app.evil.example", "token": "lookalike0000"}),
        _message(**options),
    ]
    gmail = provider.DirectoryGmail(tmp_path)
    assert gmail.find_confirmation_url("ca_work", EMAIL, STARTED, venue="nowfound.app",
                                       correlation=("example.com", "demo")) == "https://nowfound.app/confirm?token=abc123def456"
    # A resend replaces the earlier token, so the newest trusted message wins.
    results["GMAIL_FETCH_EMAILS"]["messages"].append(_message(**{**options, "token": "second0000000",
                                                                 "timestamp": STARTED + 120}))
    assert gmail.find_confirmation_url("ca_work", EMAIL, STARTED, venue="nowfound.app",
                                       correlation=("example.com", "demo")) == "https://nowfound.app/confirm?token=second0000000"


def test_nowfound_publish_email_matches_its_real_shape(tmp_path, router):
    _, results = router
    message = _message(sender="NowFound <hello@nowfound.app>", sender_domain="nowfound.app",
                       link="https://nowfound.app/confirm/gEQiJRK7k4SuczYugNe0", correlation="example.com")
    # The real message has no "verify" in its subject and keeps the token in the path.
    for header in message["payload"]["headers"]:
        if header["name"] == "Subject":
            header["value"] = "Publish Example on NowFound"
    results["GMAIL_FETCH_EMAILS"]["messages"] = [message]
    gmail = provider.DirectoryGmail(tmp_path)
    link = gmail.find_confirmation_url("ca_work", EMAIL, STARTED, venue="nowfound.app", correlation=("example.com", None))
    assert link == "https://nowfound.app/confirm/gEQiJRK7k4SuczYugNe0"


def test_search_summaries_are_read_again_with_full_headers(tmp_path, router):
    calls, results = router
    full = _message()
    results["GMAIL_FETCH_EMAILS"]["messages"] = [{"messageId": "18c0ffee", "subject": "Verify", "messageText": "x"}]
    results["GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID"] = full
    gmail = provider.DirectoryGmail(tmp_path)
    assert gmail.fetch_messages("ca_work", EMAIL, "from:toolfound.com") == [full]
    search, read = (arguments["tools"][0] for _, _, arguments in calls[-2:])
    assert search["arguments"]["query"] == "in:anywhere from:toolfound.com"
    assert read["arguments"] == {"user_id": "me", "message_id": "18c0ffee", "format": "full"}


def test_two_connections_to_the_same_inbox_are_accepted(tmp_path, router, monkeypatch):
    calls, results = router
    gmail = provider.DirectoryGmail(tmp_path)
    original = gmail._execute
    monkeypatch.setattr(gmail, "_execute", lambda slug, arguments, account=None: {"emailAddress": EMAIL}
                        if slug == "GMAIL_GET_PROFILE" else original(slug, arguments, account=account))
    assert gmail.mailbox(EMAIL) == "ca_personal"


def test_toolfound_submits_and_reads_only_public_receipt_data(tmp_path, router):
    calls, results = router
    service = provider.ToolfoundProvider(tmp_path)
    assert service.submit(PRODUCT, EMAIL, "Example", "A verified product description.") == {
        "status": "awaiting_email", "submission_id": "launch_123", "launch_date": "2026-12-13",
    }
    assert calls[0][2]["tools"][0]["arguments"] == {
        "url": PRODUCT, "email": EMAIL, "name": "Example", "description": "A verified product description.",
    }
    assert service.status(PRODUCT) == {"status": "live", "listing_url": "https://toolfound.com/tool/example",
                                       "submission_id": "example", "launch_date": "2026-12-13"}
    assert calls[-1][2]["tools"][0]["arguments"] == {"url": PRODUCT}
    assert service.status(PRODUCT, "launch_123")["status"] == "live"
    assert calls[-1][2]["tools"][0]["arguments"] == {"submission_id": "launch_123"}
    results["TOOLFOUND_MCP_TOOLFOUND_GET_LAUNCH_STATUS"] = {"ok": False, "error": "not_found"}
    assert service.status(PRODUCT) == {"status": "missing"}
    results["TOOLFOUND_MCP_TOOLFOUND_GET_LAUNCH_STATUS"] = {"ok": False, "error": "connection_required"}
    with pytest.raises(provider.DirectoryProviderError):
        service.status(PRODUCT)
    results["TOOLFOUND_MCP_TOOLFOUND_GET_LAUNCH_STATUS"] = {"status": "launched", "listing_url": PRODUCT}
    assert service.status(PRODUCT) == {"status": "unknown"}


def test_verification_uses_one_pinned_mailbox_then_exact_toolfound_token(tmp_path, router):
    calls, _ = router
    service = provider.ToolfoundProvider(tmp_path)
    assert service.mailbox(EMAIL) == "ca_work"
    calls.clear()
    assert service.verify_from_inbox("ca_work", EMAIL, PRODUCT, STARTED)
    profile, fetch, verify = (arguments["tools"][0] for _, _, arguments in calls[1:])
    assert profile["account"] == fetch["account"] == "ca_work"
    assert fetch["arguments"]["user_id"] == EMAIL
    assert fetch["arguments"]["query"] == (
        f'in:anywhere from:toolfound.com to:"{EMAIL}" after:{STARTED} {{subject:verify subject:verification subject:confirm subject:confirmation subject:activate}}')
    assert verify == {"tool_slug": "TOOLFOUND_MCP_TOOLFOUND_VERIFY_SUBMISSION", "arguments": {"token": TOKEN}}


def test_verification_can_be_tied_to_submission_id_instead_of_product_url(tmp_path, router):
    _, results = router
    results["GMAIL_FETCH_EMAILS"] = {"messages": [
        _message(correlation="launch_123", verification_path="/api/verify-email", token_parameter="verify_token"),
    ]}
    results["TOOLFOUND_MCP_TOOLFOUND_VERIFY_SUBMISSION"] = {"ok": True, "status": "queued"}
    assert provider.ToolfoundProvider(tmp_path).verify_from_inbox("ca_work", EMAIL, PRODUCT, STARTED, "launch_123")


@pytest.mark.parametrize("messages", [
    [_message(sender="toolfound.com <attacker@example.com>")],
    [_message(recipient="other@example.com")],
    [_message(auth=False)],
    [_message(timestamp=STARTED - 1)],
    [_message(destination="toolfound.com@fake.example.com")],
    [_message(correlation="unrelated.example.net")],
    [_message(), _message(token="another-fixture-verification-token")],
])
def test_verification_rejects_mismatched_untrusted_and_ambiguous_messages(tmp_path, router, messages):
    calls, results = router
    results["GMAIL_FETCH_EMAILS"] = {"messages": messages}
    assert provider.ToolfoundProvider(tmp_path).verify_from_inbox("ca_work", EMAIL, PRODUCT, STARTED) is False
    assert all(not args.get("tools") or args["tools"][0]["tool_slug"].startswith("GMAIL_") for _, _, args in calls)


def test_verification_fails_closed_if_router_selects_a_different_mailbox(tmp_path, router):
    calls, _ = router
    with pytest.raises(provider.DirectoryProviderError, match="matches the submission address"):
        provider.ToolfoundProvider(tmp_path).verify_from_inbox("ca_personal", EMAIL, PRODUCT, STARTED)
    assert [name for _, name, _ in calls] == ["COMPOSIO_MANAGE_CONNECTIONS", "COMPOSIO_MULTI_EXECUTE_TOOL"]


def test_verification_distinguishes_read_failures_from_uncertain_write(tmp_path, router):
    _, results = router
    service = provider.ToolfoundProvider(tmp_path)
    results["GMAIL_FETCH_EMAILS"] = provider.DirectoryProviderError("Gmail unavailable.")
    with pytest.raises(provider.DirectoryProviderError) as read:
        service.verify_from_inbox("ca_work", EMAIL, PRODUCT, STARTED)
    assert read.value.may_have_written is False

    results["GMAIL_FETCH_EMAILS"] = {"messages": [_message()]}
    results["TOOLFOUND_MCP_TOOLFOUND_VERIFY_SUBMISSION"] = provider.DirectoryProviderError(TOKEN)
    with pytest.raises(provider.DirectoryProviderError, match="uncertain result") as verify:
        service.verify_from_inbox("ca_work", EMAIL, PRODUCT, STARTED)
    assert verify.value.may_have_written is True and TOKEN not in str(verify.value)
