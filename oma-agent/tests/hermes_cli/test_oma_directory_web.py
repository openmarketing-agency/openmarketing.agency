"""Exercise browser-delivered directory accounts and the trusted inbox reader without network access."""

from base64 import urlsafe_b64encode
from pathlib import Path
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

    def fetch_messages(self, account_id, address, query, *, limit=10):
        assert account_id == "ca-pinned" and address == EMAIL
        self.queries.append(query)
        return self.messages

    def _execute(self, slug, arguments, *, account=None):
        assert slug == "GMAIL_GET_ATTACHMENT" and account == "ca-pinned"
        return {"file": {"s3url": "https://files.composio.dev/attachment.png"}}


def _message(body, *, sender="Dodo <no-reply@mail.dodopayments.com>", dmarc="mail.dodopayments.com",
             subject="Confirm your email", received=None, auth=True, parts=()):
    received = int(time()) if received is None else received
    return {
        "messageId": "18c0ffee",
        "internalDate": str(received * 1000),
        "payload": {
            "mimeType": "text/html",
            "headers": [{"name": name, "value": value} for name, value in {
                "From": sender, "To": EMAIL, "Subject": subject,
                "Authentication-Results": f"mx.google.com; dmarc={'pass' if auth else 'fail'} header.from={dmarc}",
            }.items()],
            "body": {"data": urlsafe_b64encode(body.encode()).decode().rstrip("=")},
            "parts": list(parts),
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


def test_tracking_links_are_followed_to_the_directory_without_opening_it(tmp_path):
    since = int(time()) - 60
    body = ('<a href="https://u123.ct.sendgrid.net/ls/click?upn=abc">Confirm my email</a>'
            '<a href="https://u123.ct.sendgrid.net/ls/click?upn=unsub">Unsubscribe</a>')
    resolved = []

    def resolve(url, domains):
        resolved.append(url)
        return "https://index.dodopayments.com/verify/abc123" if "upn=abc" in url else None

    result = web.directory_inbox(tmp_path, "dodopayments-com", EMAIL, since, gmail=Gmail([_message(body)]), resolve=resolve)
    assert result["links"] == ["https://index.dodopayments.com/verify/abc123"]
    assert resolved == ["https://u123.ct.sendgrid.net/ls/click?upn=abc"]


def test_form_tool_mail_is_trusted_only_when_it_names_the_directory(tmp_path):
    since = int(time()) - 60
    tally = {"sender": "Tally <notifications@tally.so>", "dmarc": "tally.so"}
    other = _message("Your verification code is 111222", **tally)
    named = _message("Index by Dodo Payments: your verification code is 333444", **tally)
    assert web.directory_inbox(tmp_path, "dodopayments-com", EMAIL, since, gmail=Gmail([other]))["found"] is False
    assert web.directory_inbox(tmp_path, "dodopayments-com", EMAIL, since, gmail=Gmail([named]))["code"] == "333444"


def test_code_shown_only_as_an_image_is_handed_to_vision(tmp_path):
    since = int(time()) - 60
    png = urlsafe_b64encode(b"\x89PNG fake").decode()
    message = _message('<p>Here is your code:</p><img src="https://cdn.dodopayments.com/code.png" alt="">'
                       '<img src="https://t.dodopayments.com/open.gif" width="1" height="1">',
                       parts=[{"mimeType": "image/png", "filename": "code.png", "body": {"data": png}},
                              {"mimeType": "image/png", "filename": "x.png", "body": {"attachmentId": "att1"}}])
    result = web.directory_inbox(tmp_path, "dodopayments-com", EMAIL, since, gmail=Gmail([message]))
    assert result["code"] is None and "vision_analyze" in result["hint"]
    images = result["images"]
    assert images[0] == "https://cdn.dodopayments.com/code.png" and "open.gif" not in "".join(images)
    saved = [path for path in images if path.startswith(str(tmp_path))]
    assert saved and all(Path(path).stat().st_mode & 0o077 == 0 for path in saved)
    assert "https://files.composio.dev/attachment.png" in images


def test_imap_inbox_reads_inbox_and_junk_with_the_same_checks(tmp_path):
    from email.message import EmailMessage
    from email.utils import format_datetime
    from datetime import datetime, UTC
    from hermes_cli.oma_campaigns.directory_imap import ImapMailbox

    mail = EmailMessage()
    mail["Authentication-Results"] = "mx.example.net; dmarc=pass header.from=dodopayments.com"
    mail["From"] = "Dodo <hello@dodopayments.com>"
    mail["To"] = "listings@demo.example"
    mail["Subject"] = "Your login code"
    mail["Date"] = format_datetime(datetime.now(UTC))
    mail.set_content("Your login code is 908172.")
    raw = mail.as_bytes()

    class Server:
        selected = []

        def login(self, user, password):
            assert (user, password) == ("listings@demo.example", "app-password")

        def list(self):
            return "OK", [b'(\\HasNoChildren) "/" "INBOX"', b'(\\HasNoChildren \\Junk) "/" "Junk"']

        def select(self, folder, readonly):
            assert readonly
            self.selected.append(folder)
            return "OK", [b"1"]

        def search(self, charset, *criteria):
            return "OK", [b"1"] if self.selected[-1] == '"Junk"' else [b""]

        def fetch(self, number, query):
            return "OK", [(b"1 (RFC822 {%d}" % len(raw), raw), b")"]

        def logout(self):
            pass

    server = Server()
    imap = ImapMailbox({"host": "imap.example.net", "username": "listings@demo.example", "password": "app-password"},
                       connect=lambda host, port: server)
    result = web.directory_inbox(tmp_path, "dodopayments-com", EMAIL, int(time()) - 60, imap=imap)
    assert result["code"] == "908172" and server.selected == ['"INBOX"', '"Junk"']
