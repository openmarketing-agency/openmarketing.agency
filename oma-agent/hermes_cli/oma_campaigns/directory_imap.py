"""Read directory mail from any IMAP inbox, for listing addresses that are not on Gmail.

Messages are normalized to the same shape the Gmail reader returns, so one set of
sender checks and link and code extraction serves both.
"""

from base64 import urlsafe_b64encode
from datetime import UTC, datetime
from email import message_from_bytes, policy
from email.utils import parsedate_to_datetime
import imaplib
import re
import ssl

from .directory_provider import DirectoryProviderError

_MAX_MESSAGE = 2 * 1024 * 1024
_HOST = re.compile(r"[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+\Z")
_JUNK = ("Junk", "Spam", "Junk E-mail", "Junk Email", "[Gmail]/Spam", "Bulk Mail")


def check_settings(settings: dict) -> dict:
    """Validate IMAP settings: an SSL host and port, a username and a password or app password."""
    if not isinstance(settings, dict) or settings.keys() - {"host", "port", "username", "password"}:
        raise ValueError("Supply JSON with host, optional port, username and password.")
    host = str(settings.get("host", "")).strip().lower()
    port = settings.get("port", 993)
    username, password = settings.get("username"), settings.get("password")
    if (not _HOST.fullmatch(host) or type(port) is not int or not 1 <= port <= 65535
            or not isinstance(username, str) or not 0 < len(username) <= 254
            or not isinstance(password, str) or not 0 < len(password) <= 512):
        raise ValueError("Supply a valid IMAP host, port, username and password.")
    return {"host": host, "port": port, "username": username, "password": password}


def _encode(data: bytes) -> str:
    return urlsafe_b64encode(data).decode().rstrip("=")


def normalize(raw: bytes) -> dict:
    """Turn an RFC 822 message into the Gmail-shaped dict the directory readers use."""
    message = message_from_bytes(raw, policy=policy.default)
    headers = [{"name": name, "value": str(value)} for name, value in message.items()]
    parts, images = [], []
    for part in message.walk():
        kind = part.get_content_type()
        if part.is_multipart():
            continue
        payload = part.get_payload(decode=True) or b""
        if kind in {"text/plain", "text/html"} and len(payload) <= 150_000:
            parts.append({"mimeType": kind, "body": {"data": _encode(payload)}})
        elif kind.startswith("image/") and len(payload) <= 1024 * 1024:
            images.append({"mimeType": kind, "filename": part.get_filename() or "image", "data": payload})
    try:
        received = parsedate_to_datetime(message["date"]).astimezone(UTC).isoformat()
    except (TypeError, ValueError, IndexError):
        received = datetime.fromtimestamp(0, UTC).isoformat()
    return {"messageTimestamp": received, "payload": {"mimeType": "multipart/mixed", "headers": headers, "parts": parts},
            "_imap": True, "_images": images}


class ImapMailbox:
    """Search the inbox and junk folders of one IMAP account over SSL."""

    def __init__(self, settings: dict, *, connect=None):
        self.settings = check_settings(settings)
        self._connect = connect or (lambda host, port: imaplib.IMAP4_SSL(host, port, ssl_context=ssl.create_default_context(),
                                                                         timeout=20))

    def fetch(self, since: int, *, limit: int = 10) -> list[dict]:
        day = datetime.fromtimestamp(since, UTC).strftime("%d-%b-%Y")
        try:
            imap = self._connect(self.settings["host"], self.settings["port"])
        except (OSError, imaplib.IMAP4.error):
            raise DirectoryProviderError("Could not reach the IMAP server for the listing inbox.") from None
        try:
            imap.login(self.settings["username"], self.settings["password"])
            folders = ["INBOX"]
            status, listing = imap.list()
            names = [line.decode(errors="replace") if isinstance(line, bytes) else str(line) for line in listing or []]
            for line in names:
                name = line.rsplit(' "/" ', 1)[-1].rsplit(' "." ', 1)[-1].strip().strip('"')
                if "\\Junk" in line or name in _JUNK:
                    folders.append(name)
            messages = []
            for folder in dict.fromkeys(folders):
                if imap.select(f'"{folder}"', readonly=True)[0] != "OK":
                    continue
                status, found = imap.search(None, "SINCE", day)
                ids = (found[0].split() if status == "OK" and found and found[0] else [])[-limit:]
                for number in reversed(ids):
                    status, data = imap.fetch(number, "(RFC822.SIZE BODY.PEEK[])")
                    raw = next((item[1] for item in data or [] if isinstance(item, tuple)), None)
                    if status == "OK" and isinstance(raw, bytes) and len(raw) <= _MAX_MESSAGE:
                        messages.append(normalize(raw))
            return messages
        except imaplib.IMAP4.error:
            raise DirectoryProviderError("The IMAP server refused the listing inbox credentials.", needs_action=True) from None
        finally:
            try:
                imap.logout()
            except (OSError, imaplib.IMAP4.error):
                pass
