"""Send FeedMyStartup's approved article and two images through a pinned Gmail account.

With a Composio project key, the exact MIME message (two image attachments, a fixed
Message-ID) goes out through Proxy Execute. A key Proxy Execute refuses, such as a
consumer key, sends through the same tool router OMA reads Gmail with: an HTML message
that shows both images from their approved public URLs. A Gmail Sent-folder match,
by Message-ID or by the product's own subject line, confirms the send either way, so
an uncertain send is reconciled instead of repeated.
"""

from base64 import urlsafe_b64encode
from email.message import EmailMessage
from email.policy import SMTP
from hashlib import sha256
from html import escape
import json
from pathlib import Path
import re
from urllib.parse import parse_qs, urlsplit

import anyio
import httpx2

from hermes_cli.oma_workspace.external_mcp import _private_diagnostics
from hermes_cli.oma_workspace.server import composio_credentials
from tools.mcp_approved_http import ApprovedEndpoint, approved_http_client, approved_https_url

from .directory_another import _public_ipv4
from .directory_provider import DirectoryGmail, DirectoryProviderError

_RECIPIENT = "contact@feedmystartup.com"
_PROXY = "https://backend.composio.dev/api/v3.1/tools/execute/proxy"
_GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me/messages"
_ACCOUNT = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}\Z")
_MESSAGE_ID = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}\Z")
_WORD = re.compile(r"[^\W_]+(?:[-'’][^\W_]+)*")
_MAX_IMAGE = 1024 * 1024
_MAX_RESPONSE = 128 * 1024
_IMAGE_TYPES = ("png", "jpeg", "gif", "webp")


def _host(url: str) -> str:
    return (urlsplit(url).hostname or "").removeprefix("www.")


def _listing_fields(pairs):
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("Duplicate listing fields.")
    return fields


def validate_details(description: str, url: str) -> dict:
    """Validate the exact approved editorial submission and image destinations."""
    try:
        data = json.loads(description, object_pairs_hook=_listing_fields)
    except (TypeError, ValueError, RecursionError):
        raise ValueError("FeedMyStartup requires the approved article and two images as JSON.") from None
    if not isinstance(data, dict) or data.keys() != {"article", "images"}:
        raise ValueError("FeedMyStartup requires the approved article and two images as JSON.")
    article, images = data["article"], data["images"]
    if (not isinstance(article, str) or len(article) > 16000 or "\x00" in article
            or len(_WORD.findall(article)) < 700):
        raise ValueError("FeedMyStartup requires an original article of at least 700 words.")
    if (not isinstance(images, list) or len(images) != 2
            or any(not approved_https_url(image, (image,)) or _host(image) != _host(url) for image in images)
            or images[0] == images[1]):
        raise ValueError("FeedMyStartup requires two different public HTTPS image URLs on the approved product host.")
    return data


def _image_format(data: bytes) -> str | None:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if data.startswith(b"\xff\xd8\xff"):
        return "jpeg"
    if data.startswith((b"GIF87a", b"GIF89a")):
        return "gif"
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return "webp"
    return None


def _fetch_image(url: str) -> tuple[str, bytes]:
    async def fetch():
        hostname = urlsplit(url).hostname
        ip = await anyio.to_thread.run_sync(_public_ipv4, hostname, abandon_on_cancel=True)
        endpoint = ApprovedEndpoint("FeedMyStartup image", url, ip)
        # Each destination is explicitly scoped to the approved article. No auth or redirects.
        async with approved_http_client(httpx2, "feedmystartup-image", endpoint, still_approved=lambda: True) as client:
            async with client.stream("GET", url) as response:
                claimed_type = response.headers.get("content-type", "").split(";", 1)[0].strip().lower()
                if response.status_code != 200 or claimed_type not in {"image/" + name for name in _IMAGE_TYPES}:
                    raise ValueError("Unexpected image response.")
                data = bytearray()
                async for chunk in response.aiter_raw():
                    if len(data) + len(chunk) > _MAX_IMAGE:
                        raise ValueError("Image is too large.")
                    data.extend(chunk)
        result = bytes(data)
        subtype = _image_format(result)
        if subtype is None or claimed_type != "image/" + subtype:
            raise ValueError("Image format mismatch.")
        return subtype, result

    async def run():
        with anyio.fail_after(12):
            return await fetch()

    try:
        return anyio.run(run)
    except (TimeoutError, OSError, ValueError, httpx2.HTTPError):
        raise DirectoryProviderError("FeedMyStartup needs two reachable product images of up to 1 MiB each.",
                                     needs_action=True) from None


def _mail_id(url: str, email: str) -> str:
    # The same product and mailbox always reconcile against the same Sent message.
    digest = sha256(f"feedmystartup\0{_host(url)}\0{email.lower()}".encode()).hexdigest()
    return digest + "@directory.openmarketing.agency"


def _subject(url: str) -> str:
    return "Startup submission for " + _host(url)


def _html(url: str, name: str, details: dict) -> str:
    paragraphs = [part.strip() for part in re.split(r"\n\s*\n", details["article"]) if part.strip()]
    body = "".join("<p>" + escape(part).replace("\n", "<br>") + "</p>" for part in paragraphs)
    images = "".join(f'<p><img src="{escape(image, quote=True)}" alt="{escape(name, quote=True)} image {index}" '
                     f'style="max-width:100%"><br><a href="{escape(image, quote=True)}">{escape(image)}</a></p>'
                     for index, image in enumerate(details["images"], 1))
    return (f'<p>{escape(name)}<br><a href="{escape(url, quote=True)}">{escape(url)}</a></p>'
            f"{body}{images}")


class _ProxyRefused(Exception):
    """Composio refused Proxy Execute before anything was sent."""


class FeedMyStartupProvider(DirectoryGmail):
    """Send one reviewed editorial email via Composio's exact Gmail account proxy."""

    def __init__(self, home: Path, *, transport=None, fetch_image=None):
        super().__init__(home)
        self._transport = transport
        self._fetch_image = _fetch_image if fetch_image is None else fetch_image

    def _proxy(self, account_id: str, *, raw=None, query=None) -> dict:
        if not isinstance(account_id, str) or not _ACCOUNT.fullmatch(account_id):
            raise DirectoryProviderError("FeedMyStartup needs an exact connected Gmail account.", needs_action=True)
        router, key = composio_credentials(self.home / "oma")
        config_url = router.get("url") if isinstance(router, dict) else None
        try:
            config = urlsplit(config_url) if isinstance(config_url, str) else None
        except ValueError:
            config = None
        if (not key or not config or config.scheme != "https" or not config.hostname
                or not (config.hostname == "composio.dev" or config.hostname.endswith(".composio.dev"))):
            raise _ProxyRefused
        users = parse_qs(config.query).get("user_id", [])
        payload = {"connected_account_id": account_id, "endpoint": _GMAIL + ("/send" if raw else ""),
                   "method": "POST" if raw else "GET"}
        if len(users) == 1:
            payload["user_id"] = users[0]
        if raw:
            payload["body"] = {"raw": raw}
        else:
            payload["parameters"] = [
                {"in": "query", "name": "q", "value": query},
                {"in": "query", "name": "maxResults", "value": "2"},
            ]
        try:
            with _private_diagnostics(), httpx2.Client(
                timeout=15, follow_redirects=False, trust_env=False, transport=self._transport,
                headers={"x-api-key": key, "Accept-Encoding": "identity"},
            ) as client, client.stream("POST", _PROXY, json=payload) as response:
                if response.status_code in (401, 403):
                    raise PermissionError("Composio proxy not authorized.")
                if response.status_code != 200 or response.headers.get("content-encoding", "identity").lower() != "identity":
                    raise ValueError("Unexpected proxy response.")
                result = bytearray()
                for chunk in response.iter_raw():
                    if len(result) + len(chunk) > _MAX_RESPONSE:
                        raise ValueError("Large proxy response.")
                    result.extend(chunk)
                envelope = json.loads(result)
                if not isinstance(envelope, dict):
                    raise ValueError("Unexpected proxy response.")
                if envelope.get("status") in (401, 403):
                    raise PermissionError("Gmail mailbox proxy not authorized.")
                data = envelope.get("data")
                if envelope.get("status") != 200 or not isinstance(data, dict):
                    raise ValueError("Unexpected Gmail response.")
                return data
        except PermissionError:
            raise _ProxyRefused from None
        except (OSError, ValueError, httpx2.HTTPError, RecursionError):
            raise DirectoryProviderError("Composio did not confirm the FeedMyStartup mail operation.",
                                         may_have_written=raw is not None) from None

    def _find_sent(self, url: str, email: str, account_id: str) -> dict:
        query = (f'in:sent to:{_RECIPIENT} {{rfc822msgid:{_mail_id(url, email)} subject:"{_subject(url)}"}}')
        response = self._execute("GMAIL_FETCH_EMAILS", {"user_id": "me", "query": query, "max_results": 2},
                                 account=account_id)
        messages = response.get("messages")
        if messages == [] and not response.get("nextPageToken"):
            return {"status": "missing"}
        if isinstance(messages, list) and len(messages) == 1 and not response.get("nextPageToken"):
            message = messages[0] if isinstance(messages[0], dict) else {}
            identifier = message.get("messageId") or message.get("id")
            if isinstance(identifier, str) and _MESSAGE_ID.fullmatch(identifier):
                return {"status": "queued", "submission_id": identifier}
        raise DirectoryProviderError("Gmail did not uniquely confirm the FeedMyStartup submission.")

    def _send_through_router(self, account: str, url: str, email: str, name: str, details: dict) -> str:
        try:
            sent = self._execute("GMAIL_SEND_EMAIL", {
                "user_id": "me", "from_email": email, "recipient_email": _RECIPIENT, "subject": _subject(url),
                "body": _html(url, name, details), "is_html": True,
            }, account=account)
        except DirectoryProviderError:
            raise DirectoryProviderError("Composio did not confirm the FeedMyStartup mail operation.",
                                         may_have_written=True) from None
        identifier = sent.get("id") or sent.get("messageId") or sent.get("message_id")
        if not isinstance(identifier, str) or not _MESSAGE_ID.fullmatch(identifier):
            raise DirectoryProviderError("Gmail did not return a safe FeedMyStartup send receipt.", may_have_written=True)
        return identifier

    def status(self, url, submission_id=None, *, email, name, description, account_id=None) -> dict:
        """Check for the exact approved message in Gmail Sent without sending."""
        validate_details(description, url)
        account = self.mailbox(email, account_id)
        return self._find_sent(url, email, account)

    def submit(self, url, email, name, description, *, account_id=None) -> dict:
        """Send the approved article and two public images to FeedMyStartup's editorial inbox."""
        details = validate_details(description, url)
        account = self.mailbox(email, account_id)
        if self._find_sent(url, email, account)["status"] != "missing":
            return {"status": "existing"}
        message = EmailMessage(policy=SMTP)
        message["From"] = email
        message["To"] = _RECIPIENT
        message["Subject"] = _subject(url)
        message["Message-ID"] = "<" + _mail_id(url, email) + ">"
        message.set_content(f"{name}\n{url}\n\n{details['article']}")
        for index, image in enumerate(details["images"], 1):
            subtype, data = self._fetch_image(image)
            message.add_attachment(data, maintype="image", subtype=subtype, filename=f"image-{index}.{subtype}")
        raw = urlsafe_b64encode(message.as_bytes()).decode("ascii").rstrip("=")
        try:
            sent = self._proxy(account, raw=raw)
        except _ProxyRefused:
            # Nothing was sent: the key cannot use Proxy Execute. Send through the Gmail tool router instead.
            return {"status": "queued", "submission_id": self._send_through_router(account, url, email, name, details)}
        identifier = sent.get("id")
        if not isinstance(identifier, str) or not _MESSAGE_ID.fullmatch(identifier):
            raise DirectoryProviderError("Gmail did not return a safe FeedMyStartup send receipt.", may_have_written=True)
        return {"status": "queued", "submission_id": identifier}
