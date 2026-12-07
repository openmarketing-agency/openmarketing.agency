"""Run fixed Toolfound and Gmail actions through the saved Composio router.

Mailbox data and verification tokens stay inside this adapter. Callers receive only
listing status, dates, and public receipt identifiers.
"""

import base64
from datetime import date, datetime
from email.utils import getaddresses, parsedate_to_datetime
from html import unescape
import json
from pathlib import Path
import re
from urllib.parse import parse_qs, urlencode, urlsplit

from hermes_cli.oma_workspace.custom_mcp import COMPOSIO_CONNECTIONS, _connections_payload


class DirectoryProviderError(ValueError):
    """A fixed, operator-readable provider error safe to surface in campaign logs."""

    def __init__(self, message, *, may_have_written=False, needs_action=False, next_step=None):
        super().__init__(message)
        self.may_have_written = may_have_written
        self.needs_action = needs_action
        # What the person does next, such as account_password: enter a directory's password or let OMA reset it.
        self.next_step = next_step


_MULTI = "COMPOSIO_MULTI_EXECUTE_TOOL"
_TOOLFOUND = "TOOLFOUND_MCP_TOOLFOUND_"
_MAX_BODY = 4 * 1024 * 1024
_EMAIL = re.compile(r"[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,63}\Z")
_ACCOUNT = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,127}\Z")
_RECEIPT_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,99}\Z")
_TOKEN = re.compile(r"[A-Za-z0-9_-]{8,200}\Z")
_RECEIPTS = {"pending": "awaiting_email", "pending_verification": "awaiting_email",
             "pending_email_verification": "awaiting_email", "unverified": "awaiting_email",
             "submitted": "submitted", "verified": "queued", "queued": "queued", "scheduled": "queued",
             "live": "live", "launched": "live", "published": "live"}


def _call_router(home, tool, arguments):
    """Use the same authenticated, bounded MCP transport as Workspace tool checks."""
    import anyio
    import httpx2
    from mcp import ClientSession
    from mcp.client.streamable_http import streamable_http_client
    from tools.mcp_tool_errors import _make_mcp_body_cap_transport
    from hermes_cli.oma_workspace.server import composio_credentials

    router, key = composio_credentials(home / "oma")
    if not router or not key:
        raise DirectoryProviderError("Configure the Composio router in OMA Settings.")

    async def request():
        async def check_response(response):
            if response.has_redirect_location or response.headers.get("content-encoding", "identity").lower() != "identity":
                raise httpx2.RequestError("Unsupported Composio response.")

        transport = _make_mcp_body_cap_transport(httpx2, httpx2.AsyncHTTPTransport(), _MAX_BODY)
        with anyio.fail_after(20):
            async with httpx2.AsyncClient(
                timeout=15, follow_redirects=False, trust_env=False,
                headers={router["header"]: key, "Accept-Encoding": "identity"},
                event_hooks={"response": [check_response]}, transport=transport,
            ) as client:
                async with streamable_http_client(router["url"], http_client=client, max_sse_event_size=_MAX_BODY) as streams:
                    async with ClientSession(*streams[:2]) as session:
                        await session.initialize()
                        return await session.call_tool(tool, arguments)

    try:
        result = anyio.run(request)
    except Exception:
        # MCP responses and transport exceptions can carry a mailbox or verification token.
        raise DirectoryProviderError("Composio directory access failed. Check the connection and try again.") from None
    if tool != _MULTI and getattr(result, "is_error", getattr(result, "isError", False)):
        raise DirectoryProviderError("Composio refused the directory action. Check the campaign connections.")
    return result


def _mapping(value):
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            value = None
    if not isinstance(value, dict):
        raise DirectoryProviderError("Composio returned an unexpected directory result.")
    return value


def _content(value):
    if not isinstance(value, list):
        return None
    return "".join(item.get("text", "") for item in value if isinstance(item, dict) and isinstance(item.get("text"), str))


def _tool_response(result, slug):
    value = getattr(result, "structured_content", getattr(result, "structuredContent", None))
    if value is None:
        value = "".join(getattr(item, "text", "") for item in result.content)
    value = _mapping(value)
    rows = _mapping(value.get("data", value)).get("results")
    if not isinstance(rows, list) or len(rows) != 1 or not isinstance(rows[0], dict):
        raise DirectoryProviderError("Composio returned an unexpected directory result.")
    row = rows[0]
    if row.get("tool_slug", slug) != slug:
        raise DirectoryProviderError("Composio returned a result for a different action.")
    response = _mapping(row.get("response"))
    data = _mapping(response.get("data", response))
    content = data.get("structuredContent", data.get("structured_content")) or _content(data.get("content"))
    payload = _mapping(content) if content is not None else data
    # Toolfound flags its structured not-found result as an MCP error, including for a
    # successful lookup of a product that was never submitted. No other error admits a send.
    if slug == _TOOLFOUND + "GET_LAUNCH_STATUS" and payload.get("ok") is False and payload.get("error") == "not_found":
        return payload
    if (getattr(result, "is_error", getattr(result, "isError", False)) or any(
        packet.get("error") or packet.get("successful") is False or packet.get("isError") is True
        for packet in (value, row, response, data)
    )):
        raise DirectoryProviderError("A Composio directory action failed.")
    return payload


def _public_url(value, *, only_toolfound=False):
    if not isinstance(value, str) or not value or any(char.isspace() for char in value):
        return None
    try:
        parsed = urlsplit(value)
        if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password or parsed.port not in (None, 443):
            return None
        if only_toolfound and parsed.hostname not in {"toolfound.com", "www.toolfound.com"}:
            return None
    except ValueError:
        return None
    return parsed


def _receipt(payload, default="unknown"):
    error = payload.get("error")
    if payload.get("ok") is False and error == "not_found":
        return {"status": "missing"}
    if error or payload.get("ok") is False or payload.get("success") is False:
        raise DirectoryProviderError("Toolfound rejected the directory action.")
    status = payload.get("status") or payload.get("state")
    status = re.sub(r"[ -]+", "_", status.lower()) if isinstance(status, str) else ""
    result = {"status": _RECEIPTS.get(status, default)}
    identifier = payload.get("submission_id") or payload.get("submissionId")
    if isinstance(identifier, str) and _RECEIPT_ID.fullmatch(identifier):
        result["submission_id"] = identifier
    url = payload.get("listing_url") or payload.get("listingUrl")
    parsed = _public_url(url, only_toolfound=True)
    listing_slug = parsed.path.removeprefix("/tool/") if parsed and parsed.path.startswith("/tool/") else ""
    if parsed and _RECEIPT_ID.fullmatch(listing_slug) and not parsed.query and not parsed.fragment:
        result["listing_url"] = url
        if result["status"] == "live":
            result.setdefault("submission_id", listing_slug)
    if result["status"] == "live" and "listing_url" not in result:
        result["status"] = "unknown"
    launch = payload.get("launch_date") or payload.get("launchDate")
    if isinstance(launch, str):
        try:
            result["launch_date"] = date.fromisoformat(launch).isoformat()
        except ValueError:
            pass
    return result


def _headers(message):
    payload = message.get("payload") if isinstance(message.get("payload"), dict) else {}
    headers = payload.get("headers", message.get("headers", []))
    result = {}
    for entry in headers if isinstance(headers, list) else []:
        if isinstance(entry, dict) and isinstance(entry.get("name"), str) and isinstance(entry.get("value"), str):
            result.setdefault(entry["name"].lower(), entry["value"])
    return result


def _message_time(message, headers):
    value = message.get("internalDate") or message.get("messageTimestamp")
    try:
        if isinstance(value, (str, int)) and str(value).isdigit():
            number = int(value)
            return number / 1000 if number > 10_000_000_000 else number
        timestamp = datetime.fromisoformat(value) if isinstance(value, str) else parsedate_to_datetime(headers["date"])
        return timestamp.timestamp() if timestamp.tzinfo else 0
    except (KeyError, ValueError, TypeError, OverflowError):
        return 0


def _message_body(message):
    parts = [message.get(key) for key in ("messageText", "message_text", "messageHtml", "messageHTML", "body", "snippet")]
    mime_parts = [message.get("payload")]
    for _ in range(20):
        if not mime_parts:
            break
        part = mime_parts.pop()
        if not isinstance(part, dict):
            continue
        if isinstance(part.get("parts"), list):
            mime_parts.extend(part["parts"][:20])
        if part.get("mimeType") not in {"text/plain", "text/html"} or not isinstance(part.get("body"), dict):
            continue
        data = part["body"].get("data")
        if isinstance(data, str) and len(data) <= 150_000:
            try:
                parts.append(base64.urlsafe_b64decode(data + "=" * (-len(data) % 4)).decode("utf-8"))
            except (ValueError, UnicodeDecodeError):
                pass
    return unescape("\n".join(part[:100_000] for part in parts if isinstance(part, str)))


def _trusted_verification(message, address, venue, started_at, *, subject=True):
    headers = _headers(message)
    sender = getaddresses([headers.get("from", "")])
    recipient = {email.lower() for _, email in getaddresses([headers.get("to", "")])}
    auth = headers.get("authentication-results", "").lower()
    # Match Gmail's authentication result before trusting a message's From address.
    authenticated = auth.startswith("mx.google.com;") and re.search(
        rf"\bdmarc=pass\b[^;]*\bheader\.from={re.escape(venue)}(?=[\s;]|$)", auth)
    verification_subject = re.search(r"\b(?:verif(?:y|ication)|confirm(?:ation)?|activat(?:e|ion))\b",
                                     headers.get("subject", ""), re.IGNORECASE)
    return bool(authenticated and len(sender) == 1 and sender[0][1].lower().endswith("@" + venue)
                and address in recipient and (verification_subject or not subject)
                and _message_time(message, headers) >= started_at)


def _verification_token(message, address, target_host, started_at, submission_id):
    if not _trusted_verification(message, address, "toolfound.com", started_at):
        return None
    body = _message_body(message)
    host = rf"(?:www\.)?{re.escape(target_host.removeprefix('www.'))}"
    correlation = rf"(?:{host}|{re.escape(submission_id)})" if submission_id else host
    if not re.search(rf"(?<![\w.-]){correlation}(?![\w-]|\.[\w])", body, re.IGNORECASE):
        return None
    matches = set()
    for link in re.findall(r"https://[^\s<>\"']+", body):
        parsed = _public_url(link.rstrip(".,)"), only_toolfound=True)
        if parsed and re.search(r"(?:^|[/_-])(?:verify|verification)(?:[/_-]|$)", parsed.path, re.IGNORECASE):
            query = parse_qs(parsed.query)
            for key in ("token", "verify_token", "verification_token"):
                matches.update(token for token in query.get(key, []) if _TOKEN.fullmatch(token))
    return next(iter(matches)) if len(matches) == 1 else None


_TRACKING_HOPS = 5


def _on_domain(host, domains) -> bool:
    host = (host or "").lower().rstrip(".")
    return any(host == domain or host.endswith("." + domain) for domain in domains)


def resolve_tracking_link(url: str, domains, *, client=None) -> str | None:
    """Follow an email click-tracking redirect without opening the destination.

    Each hop must be a public HTTPS host. The first Location on one of ``domains`` is
    returned unopened, so a confirmation is only ever opened by the caller.
    """
    import httpx2
    from .directory_another import _public_ipv4

    own = client is None
    client = client or httpx2.Client(timeout=8, follow_redirects=False, trust_env=False,
                                     headers={"User-Agent": "OpenMarketingAgency/1.0", "Accept-Encoding": "identity"})
    try:
        for _ in range(_TRACKING_HOPS):
            parsed = _public_url(url)
            if parsed is None:
                return None
            if _on_domain(parsed.hostname, domains):
                return url
            try:
                if own:
                    _public_ipv4(parsed.hostname)
                with client.stream("GET", url) as response:
                    location = response.headers.get("location") if response.is_redirect else None
            except (httpx2.HTTPError, OSError, ValueError):
                return None
            if not location:
                return None
            url = str(httpx2.URL(url).join(location))
        return None
    finally:
        if own:
            client.close()


class DirectoryGmail:
    """Read verification mail through one Gmail account on the saved Composio router."""

    def __init__(self, home: Path):
        self.home = Path(home)

    def _execute(self, slug, arguments, *, account=None):
        tool = {"tool_slug": slug, "arguments": arguments}
        if account:
            tool["account"] = account
        result = _call_router(self.home, _MULTI, {
            "tools": [tool], "sync_response_to_workbench": False,
            "thought": "Run the requested directory submission step.",
            "current_step": "PROCESSING_DIRECTORY_LISTING", "current_step_metric": "1/1 tools",
        })
        return _tool_response(result, slug)

    def mailbox(self, address: str, account_id: str | None = None) -> str:
        """Find the active Gmail account whose actual mailbox matches the saved address."""
        if not isinstance(address, str) or len(address) > 254 or not _EMAIL.fullmatch(address):
            raise DirectoryProviderError("Enter a valid connected Gmail address for directory verification.")
        address = address.lower()
        result = _call_router(self.home, COMPOSIO_CONNECTIONS, {"toolkits": [{"name": "gmail", "action": "list"}]})
        try:
            row = _connections_payload(result).get("gmail", {})
        except (ValueError, AttributeError, TypeError):
            raise DirectoryProviderError("Could not identify the Gmail accounts in the saved Composio router.") from None
        accounts = set()
        for entry in row.get("accounts", []) if isinstance(row, dict) and isinstance(row.get("accounts"), list) else []:
            if isinstance(entry, dict) and str(entry.get("status", "")).lower() == "active":
                key = entry.get("id") or entry.get("account_id") or entry.get("connected_account_id")
                if isinstance(key, str) and _ACCOUNT.fullmatch(key) and (account_id is None or key == account_id):
                    accounts.add(key)
        matching = set()
        for key in sorted(accounts):
            profile = self._execute("GMAIL_GET_PROFILE", {"user_id": "me"}, account=key)
            email = profile.get("emailAddress", profile.get("email_address"))
            if isinstance(email, str) and email.lower() == address:
                matching.add(key)
        if not matching:
            raise DirectoryProviderError("Connect or select one active Gmail account that matches the submission address.")
        # Several Composio connections can reach the same mailbox; any of them reads the same messages.
        return sorted(matching)[0]

    def fetch_messages(self, account_id, address, query, *, limit=10) -> list[dict]:
        """Search every folder, Spam included, and read each match with its full headers.

        The search action returns summaries without Authentication-Results, so each message
        is read again by ID before any sender check.
        """
        data = self._execute("GMAIL_FETCH_EMAILS", {"user_id": address, "query": f"in:anywhere {query}",
                                                     "max_results": limit}, account=account_id)
        summaries = data.get("messages")
        if not isinstance(summaries, list):
            raise DirectoryProviderError("Gmail returned an unexpected directory receipt.")
        messages = []
        for summary in summaries[:limit]:
            if not isinstance(summary, dict):
                continue
            if isinstance(summary.get("payload"), dict) and summary["payload"].get("headers"):
                messages.append(summary)
                continue
            message_id = summary.get("messageId") or summary.get("id")
            if not isinstance(message_id, str) or not _RECEIPT_ID.fullmatch(message_id):
                continue
            full = self._execute("GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID", {"user_id": "me", "message_id": message_id,
                                                                       "format": "full"}, account=account_id)
            if isinstance(full, dict):
                messages.append(full)
        return messages

    def _verification_messages(self, account_id, address, started_at, venue, *, subject=True) -> list[dict]:
        if not isinstance(account_id, str) or not _ACCOUNT.fullmatch(account_id):
            raise DirectoryProviderError("The directory submission has no valid pinned mailbox.")
        self.mailbox(address, account_id)
        query = f'from:{venue} to:"{address}" after:{int(started_at)}'
        if subject:
            query += " {subject:verify subject:verification subject:confirm subject:confirmation subject:activate}"
        return self.fetch_messages(account_id, address, query)

    def find_verification_url(self, account_id, address, started_at, *, venue, paths,
                              product_url=None, submission_id=None) -> str | None:
        """Extract an exact provider-owned link and discard redirects supplied in the email."""
        address = address.lower()
        for message in self._newest_first(self._verification_messages(account_id, address, started_at, venue)):
            matches = set()
            if not _trusted_verification(message, address, venue, started_at):
                continue
            body = _message_body(message)
            if (product_url or submission_id) and not any(value and value in body for value in (product_url, submission_id)):
                continue
            for link in re.findall(r"https://[^\s<>\"']+", body):
                parsed = _public_url(link.rstrip(".,)"))
                if not parsed or parsed.hostname != venue or parsed.path not in paths:
                    continue
                tokens = parse_qs(parsed.query).get("token", [])
                if len(tokens) == 1 and re.fullmatch(r"[A-Za-z0-9_.-]{8,2048}", tokens[0]):
                    matches.add("https://" + venue + parsed.path + "?" + urlencode({"token": tokens[0]}))
            # A resend replaces earlier tokens, so the newest trusted message decides.
            if len(matches) == 1:
                return matches.pop()
            if matches:
                return None
        return None

    @staticmethod
    def _newest_first(messages: list[dict]) -> list[dict]:
        return sorted(messages, key=lambda message: _message_time(message, _headers(message)), reverse=True)


    def find_confirmation_url(self, account_id, address, started_at, *, venue, correlation) -> str | None:
        """Return the single confirmation link a venue mailed for this submission.

        The message must pass Gmail's DMARC check for the venue and mention one of the
        correlation values (product host or submission ID). Only links on the venue's own
        host whose path or query names a confirmation step are considered.
        """
        address = address.lower()
        needles = [value for value in correlation if isinstance(value, str) and len(value) >= 3]
        for message in self._newest_first(self._verification_messages(account_id, address, started_at, venue,
                                                                      subject=False)):
            matches = set()
            if not _trusted_verification(message, address, venue, started_at, subject=False):
                continue
            body = _message_body(message)
            if needles and not any(re.search(rf"(?<![\w-]){re.escape(value)}(?![\w-])", body, re.IGNORECASE)
                                   for value in needles):
                continue
            for link in re.findall(r"https://[^\s<>\"']+", body):
                parsed = _public_url(link.rstrip(".,)"))
                if parsed and parsed.hostname not in {venue, "www." + venue}:
                    # Email services wrap links in click-tracking redirects; follow them to the venue.
                    resolved = resolve_tracking_link(parsed.geturl(), {venue})
                    parsed = _public_url(resolved) if resolved else None
                if not parsed or parsed.hostname not in {venue, "www." + venue} or parsed.fragment:
                    continue
                step = re.search(r"(?:^|[/_-])(?:confirm|confirmation|verify|verification|activate)(?:[/_?-]|$)",
                                 parsed.path, re.IGNORECASE)
                keys = {key.lower() for key in parse_qs(parsed.query)}
                if step or keys & {"token", "confirm", "confirmation", "code", "verify_token", "confirmation_token"}:
                    matches.add(parsed.geturl())
            if len(matches) == 1:
                return matches.pop()
            if matches:
                return None
        return None


class ToolfoundProvider(DirectoryGmail):
    """Submit, verify, and check Toolfound listings through the saved Composio router."""

    def submit(self, url: str, email: str, name: str, description: str) -> dict[str, str]:
        """Start a free Toolfound listing and keep only the public receipt fields."""
        return _receipt(self._execute(_TOOLFOUND + "SUBMIT_PRODUCT", {
            "url": url, "email": email, "name": name, "description": description,
        }), "submitted")

    def status(self, url: str, submission_id: str | None = None) -> dict[str, str]:
        """Read public status by the saved submission ID or the original product URL."""
        arguments = {"submission_id": submission_id} if submission_id else {"url": url}
        return _receipt(self._execute(_TOOLFOUND + "GET_LAUNCH_STATUS", arguments))

    def verify_from_inbox(self, account_id: str, address: str, url: str, started_at: int,
                          submission_id: str | None = None) -> bool:
        """Verify a fresh, authenticated Toolfound email for a single pending submission."""
        parsed = _public_url(url)
        if not parsed:
            raise DirectoryProviderError("The directory submission has no valid product URL.")
        address = address.lower()
        messages = self._verification_messages(account_id, address, started_at, "toolfound.com")
        tokens = {token for message in messages
                  if (token := _verification_token(message, address, parsed.hostname, started_at, submission_id))}
        if len(tokens) != 1:
            return False
        try:
            reply = self._execute(_TOOLFOUND + "VERIFY_SUBMISSION", {"token": tokens.pop()})
        except DirectoryProviderError:
            raise DirectoryProviderError("Toolfound verification returned an uncertain result. Check the listing status.",
                                         may_have_written=True) from None
        if reply.get("error") or reply.get("ok") is False or reply.get("success") is False:
            raise DirectoryProviderError("Toolfound did not accept verification. Check the listing status.",
                                         may_have_written=True)
        if reply.get("verified") is True or _receipt(reply)["status"] in {"queued", "live"}:
            return True
        raise DirectoryProviderError("Toolfound returned no verification status. Check the listing status.",
                                     may_have_written=True)
