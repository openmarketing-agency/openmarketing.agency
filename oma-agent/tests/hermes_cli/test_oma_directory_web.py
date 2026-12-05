"""Exercise browser-delivered directory accounts and the trusted inbox reader without network access."""

from base64 import urlsafe_b64encode
from time import time

import pytest

from hermes_cli.oma_campaigns import directory_web as web

EMAIL = "listings@demo.example"


class Gmail:
    def __init__(self, messages=()):
        self.messages = list(messages)
        self.queries = []

    def mailbox(self, address, account_id=None):
        assert address == EMAIL
        return "ca-pinned"

    def _execute(self, slug, arguments, *, account=None):
        assert slug == "GMAIL_FETCH_EMAILS" and account == "ca-pinned"
        self.queries.append(arguments["query"])
        return {"messages": self.messages}


def _message(body, *, sender="Dodo <no-reply@mail.dodopayments.com>", dmarc="mail.dodopayments.com",
             subject="Confirm your email", received=None, auth=True):
    received = int(time()) if received is None else received
    return {
        "internalDate": str(received * 1000),
        "payload": {
            "mimeType": "text/html",
            "headers": [{"name": name, "value": value} for name, value in {
                "From": sender, "To": EMAIL, "Subject": subject,
                "Authentication-Results": f"mx.google.com; dmarc={'pass' if auth else 'fail'} header.from={dmarc}",
            }.items()],
            "body": {"data": urlsafe_b64encode(body.encode()).decode().rstrip("=")},
        },
    }


def test_account_is_created_once_and_kept_private(tmp_path):
    gmail = Gmail()
    first = web.directory_account(tmp_path, "dodopayments-com", EMAIL, gmail=gmail)
    again = web.directory_account(tmp_path, "dodopayments-com", "LISTINGS@demo.example".lower(), gmail=gmail)
    assert first["created"] and not again["created"] and first["password"] == again["password"]
    assert len(first["password"]) == 20 and first["submission_url"].startswith("https://")
    store = tmp_path / "oma" / "directory-submissions" / "web-accounts.json"
    assert store.stat().st_mode & 0o077 == 0
    assert web.record_account(tmp_path, "dodopayments-com", EMAIL, "confirmed")["state"] == "confirmed"
    with pytest.raises(ValueError, match="dedicated route"):
        web.directory_account(tmp_path, "nowfound", EMAIL, gmail=gmail)
    assert web.web_directory("f6s-com") is None


def test_inbox_returns_link_and_code_only_from_the_authenticated_directory(tmp_path):
    since = int(time()) - 60
    gmail = Gmail([
        _message('<a href="https://index.dodopayments.com/auth/confirm?token=spoofed">x</a>', auth=False),
        _message('<a href="https://evil.example/confirm?token=abc">x</a> Your code is 999999',
                 sender="Dodo <no-reply@evil.example>", dmarc="evil.example"),
        _message('Your verification code: 482913. Or <a href="https://index.dodopayments.com/auth/confirm?token=good1234">'
                 'confirm</a>. <a href="https://dodopayments.com/unsubscribe?u=1">unsubscribe</a>'),
    ])
    result = web.directory_inbox(tmp_path, "dodopayments-com", EMAIL, since, gmail=gmail)
    assert result["found"] and result["code"] == "482913"
    assert result["links"] == ["https://index.dodopayments.com/auth/confirm?token=good1234"]
    assert "from:dodopayments.com" in gmail.queries[0] and f"after:{since}" in gmail.queries[0]

    old = Gmail([_message("Your code is 123456", received=since - 10)])
    assert web.directory_inbox(tmp_path, "dodopayments-com", EMAIL, since, gmail=old)["found"] is False
    with pytest.raises(ValueError, match="last 7 days"):
        web.directory_inbox(tmp_path, "dodopayments-com", EMAIL, 0, gmail=gmail)


def test_code_extraction_ignores_words_and_ambiguity():
    assert web._code("Enter 123456 is your verification code") == "123456"
    assert web._code("Please CONFIRM your account") is None
    assert web._code("Your code is 111111 or code 222222") is None
