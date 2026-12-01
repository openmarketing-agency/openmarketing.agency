"""Workspace-only registry and upstream transport for Console-registered MCPs."""

from contextlib import contextmanager
from dataclasses import dataclass, field
from ipaddress import IPv4Address, IPv6Address, ip_address, ip_network
import json
import logging
import os
from pathlib import Path
from queue import Empty, Queue
import re
from secrets import compare_digest, token_hex
import socket
from threading import BoundedSemaphore, Lock, Thread, local
from urllib.parse import urlsplit


from hermes_cli.oma_campaigns.connection_state import WORKSPACE_ENDPOINT
from tools.mcp_approved_http import MAX_BODY, ApprovedEndpoint, approved_http_client, approved_https_url
from utils import atomic_write_text

from .errors import WorkspaceError
from .integration_bindings import _read_private
from .wordpress_journal import private_directory

ADMIN_PATH = "/workspace/external-mcps"
ADMIN_HEADER = "X-OMA-External-MCP-Admin"
ADMIN_KEY_ENV = "OMA_EXTERNAL_MCP_ADMIN_KEY_FILE"
MAX_REQUEST = 32 * 1024
REGISTRY_LIMIT = 2 * 1024 * 1024
UNAVAILABLE = "External MCP registration requires a protected native Workspace."
INVALID_DESTINATION = "Enter a public HTTPS MCP URL with a public IPv4 address on port 443. Credentials belong in headers."
_HEADERS = re.compile(r"[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}")
_RESERVED = frozenset({"accept", "accept-encoding", "connection", "content-encoding", "content-length",
                      "content-type", "expect", "forwarded", "host", "keep-alive", "last-event-id", "origin",
                      "referer", "te", "trailer", "transfer-encoding", "upgrade", "user-agent", "via"})
_REGISTRY_LOCK = Lock()
_PROBE = Lock()
_DNS_SLOTS = BoundedSemaphore(4)
_GLOBAL_V6 = ip_network("2000::/3")
_LOG_SCOPE = local()


class _PrivateUpstreamLogFilter(logging.Filter):
    def filter(self, record):
        # SDK diagnostics can include untrusted responses (including reflected auth).
        return not getattr(_LOG_SCOPE, "active", False)


_LOG_FILTER = _PrivateUpstreamLogFilter()


@contextmanager
def _private_diagnostics():
    # The SDK and HTTP transport run on this thread; other Workspace requests keep their logs.
    for name in tuple(logging.Logger.manager.loggerDict):
        if name.split(".", 1)[0] in {"mcp", "httpx2", "httpcore2", "httpx", "httpcore"}:
            logging.getLogger(name).addFilter(_LOG_FILTER)
    _LOG_SCOPE.active = True
    try:
        yield
    finally:
        _LOG_SCOPE.active = False


@dataclass(frozen=True)
class Entry:
    name: str
    url: str
    headers: dict[str, str] = field(repr=False)
    status: str = "not-tested"
    tool_count: int | None = None

    def public(self, endpoint_id: str) -> dict:
        return {"id": endpoint_id, "name": self.name, "url": self.url, "has_headers": bool(self.headers),
                "status": self.status, "tool_count": self.tool_count}


def _headers(raw) -> dict[str, str]:
    if not isinstance(raw, dict) or len(raw) > 8:
        raise ValueError
    headers = {}
    for name, value in raw.items():
        lower = name.lower()
        if (not _HEADERS.fullmatch(name) or lower in headers or lower in _RESERVED
                or lower.startswith(("proxy-", "mcp-", "sec-", "x-forwarded-"))
                or not isinstance(value, str) or not 1 <= len(value) <= 1024 or not value.strip()
                or any(not 32 <= ord(char) < 127 for char in value)):
            raise ValueError
        headers[lower] = value
    return headers


def _entry(name, url, headers, status="not-tested", tool_count=None) -> Entry:
    if (not isinstance(name, str) or not 1 <= len(name.strip()) <= 120 or not name.isprintable()
            or not approved_https_url(url, (url,)) or status not in ("not-tested", "ready", "failed")):
        raise ValueError
    if (status == "ready" and (type(tool_count) is not int or tool_count <= 0)
            or status != "ready" and tool_count is not None):
        raise ValueError
    headers = _headers(headers)
    if _contains_secret([name, url], headers):
        raise ValueError
    return Entry(name.strip(), url, headers, status, tool_count)


def _key(home: Path) -> str | None:
    configured = os.environ.get(ADMIN_KEY_ENV)
    if not configured or not os.environ.get("OMA_CONNECTOR_PRIVATE_DIR"):
        return None
    directory = private_directory(home)
    path = Path(configured)
    if path != directory / "external-mcp-admin.key":
        return None
    key = _read_private(path, limit=64)
    return key if key and re.fullmatch(r"[a-f0-9]{64}", key) else None


def available(home: Path) -> bool:
    return _key(home) is not None


def admin_allowed(home: Path, values: list[str]) -> bool:
    key = _key(home)
    return bool(key and len(values) == 1 and re.fullmatch(r"[a-f0-9]{64}", values[0])
                and compare_digest(key, values[0]))


def _registry_path(home: Path) -> Path:
    return private_directory(home) / "external-mcp-endpoints.json"


def entries(home: Path) -> dict[str, Entry]:
    if not available(home):
        return {}
    try:
        raw = _read_private(_registry_path(home), limit=REGISTRY_LIMIT)
        document = json.loads(raw) if raw is not None else {}
        if not isinstance(document, dict) or len(document) > 128:
            raise ValueError
        result = {}
        for endpoint_id, data in document.items():
            if not WORKSPACE_ENDPOINT.fullmatch(endpoint_id) or not isinstance(data, dict):
                raise ValueError
            result[endpoint_id] = _entry(**data)
        return result
    except (OSError, ValueError, TypeError, RecursionError):
        raise ConnectionError("The private External MCP registry could not be read.") from None


def _save(home: Path, records: dict[str, Entry]) -> None:
    raw = json.dumps({key: vars(entry) for key, entry in records.items()}, ensure_ascii=False)
    if len(records) > 128 or len(raw.encode()) > REGISTRY_LIMIT:
        raise WorkspaceError(409, "The External MCP registry is full. Revoke an unused endpoint first.")
    atomic_write_text(_registry_path(home), raw, mode=0o600)


def summary(home: Path) -> dict:
    return {"available": available(home), "endpoints": [entry.public(key) for key, entry in sorted(entries(home).items())]}


def _lookup(host: str, result: Queue) -> None:
    try:
        # Absolute name avoids falling back to a local resolver search suffix.
        result.put(socket.getaddrinfo(host + ".", 443, family=socket.AF_UNSPEC, type=socket.SOCK_STREAM,
                                     proto=socket.IPPROTO_TCP))
    except OSError:
        result.put(())
    finally:
        _DNS_SLOTS.release()


def _resolve(url: str) -> str:
    host = urlsplit(url).hostname
    if not host or host.endswith((".local", ".internal", ".home.arpa")) or not _DNS_SLOTS.acquire(blocking=False):
        raise ValueError(INVALID_DESTINATION)
    # Timed-out native lookups keep their slot until the resolver actually exits.
    result = Queue(maxsize=1)
    try:
        Thread(target=_lookup, args=(host, result), daemon=True).start()
    except RuntimeError:
        _DNS_SLOTS.release()
        raise ValueError(INVALID_DESTINATION) from None
    try:
        addresses = [ip_address(row[4][0]) for row in result.get(timeout=3)]
    except (Empty, ValueError):
        raise ValueError(INVALID_DESTINATION) from None
    if any(not ip.is_global or ip.is_multicast or ip.is_reserved or
           (isinstance(ip, IPv6Address) and (ip not in _GLOBAL_V6 or ip.sixtofour or ip.scope_id)) for ip in addresses):
        raise ValueError(INVALID_DESTINATION)
    for ip in addresses:
        if isinstance(ip, IPv4Address):
            return str(ip)
    raise ValueError(INVALID_DESTINATION)


def _contains_secret(value, headers: dict[str, str]) -> bool:
    if not headers:
        return False
    secrets = set(headers.values())
    for item in headers.values():
        parts = item.split(maxsplit=1)
        if len(parts) == 2 and parts[0].lower() in {"basic", "bearer"}:
            secrets.add(parts[1])
    pending = [value]
    while pending:
        candidate = pending.pop()
        if isinstance(candidate, dict):
            pending.extend(candidate.keys())
            pending.extend(candidate.values())
        elif isinstance(candidate, list):
            pending.extend(candidate)
        elif isinstance(candidate, str) and any(secret in candidate for secret in secrets):
            return True
    return False


def _unchanged(home: Path, ident: str, entry: Entry) -> bool:
    current = entries(home).get(ident)
    return current is not None and (current.url, current.headers) == (entry.url, entry.headers)


async def invoke(home: Path, ident: str, entry: Entry, method: str, params: dict, *, authorized=lambda: True) -> dict:
    import anyio
    import httpx2
    from mcp import ClientSession
    from mcp.client.streamable_http import streamable_http_client

    from .managed_mcp_protocol import _list_tools

    def permitted():
        return _unchanged(home, ident, entry) and authorized()

    if not permitted():
        raise ValueError("External MCP access is unavailable.")
    endpoint = ApprovedEndpoint(entry.name, entry.url, _resolve(entry.url))
    with _private_diagnostics(), anyio.fail_after(8 if method == "tools/list" else 25):
        async with approved_http_client(httpx2, ident, endpoint, still_approved=permitted,
                                        secret_headers=entry.headers) as client:
            async with streamable_http_client(entry.url, http_client=client, max_sse_event_size=MAX_BODY) as streams:
                async with ClientSession(*streams[:2]) as session:
                    await session.initialize()
                    if method == "tools/list":
                        result = await _list_tools(session, limit=MAX_BODY)
                    else:
                        response = await session.call_tool(params["name"], params.get("arguments"))
                        result = response.model_dump(mode="json", by_alias=True, exclude_none=True)
    if _contains_secret(result, entry.headers) or not permitted():
        raise ValueError("External MCP result is unavailable.")
    return result


def probe(home: Path, ident: str, entry: Entry) -> int:
    import anyio

    if not _PROBE.acquire(blocking=False):
        raise WorkspaceError(429, "Another external MCP check is running. Try again shortly.")
    try:
        count = len(anyio.run(invoke, home, ident, entry, "tools/list", {})["tools"])
        if count:
            return count
    except Exception:
        # Remote error strings, protocol data, and headers never reach the Console.
        pass
    finally:
        _PROBE.release()
    raise WorkspaceError(422, "The endpoint did not list tools. Check its URL, authentication, and Streamable HTTP support.")


def _register(home: Path, request: dict) -> None:
    if not {"action", "name", "url"} <= request.keys() <= {"action", "name", "url", "headers"}:
        raise WorkspaceError(422, "Enter an endpoint name and HTTPS URL.")
    try:
        entry = _entry(request["name"], request["url"], request.get("headers", {}))
    except ValueError:
        raise WorkspaceError(422, "Enter a valid name, public HTTPS URL, and optional authentication headers.") from None
    try:
        _resolve(entry.url)
    except ValueError:
        raise WorkspaceError(422, INVALID_DESTINATION) from None
    with _REGISTRY_LOCK:
        records = entries(home)
        ident = "workspace_" + token_hex(16)
        if ident in records:
            raise WorkspaceError(409, "Could not allocate an endpoint ID. Try again.")
        _save(home, {**records, ident: entry})


def update(home: Path, request) -> dict:
    if not isinstance(request, dict):
        raise WorkspaceError(422, "Choose an External MCP action.")
    action = request.get("action")
    if action == "register":
        _register(home, request)
        return summary(home)
    ident = request.get("id")
    if (action not in ("test", "revoke") or request.keys() != {"action", "id"}
            or not isinstance(ident, str) or not WORKSPACE_ENDPOINT.fullmatch(ident)):
        raise WorkspaceError(422, "Choose a registered endpoint and action.")
    with _REGISTRY_LOCK:
        records = entries(home)
        entry = records.get(ident)
        if entry is None:
            raise WorkspaceError(404, "This endpoint was revoked or does not exist.")
        if action == "revoke":
            del records[ident]
            _save(home, records)
            return summary(home)
    try:
        count, status = probe(home, ident, entry), "ready"
    except WorkspaceError as error:
        if error.status != 422:
            raise
        count, status = None, "failed"
    with _REGISTRY_LOCK:
        records = entries(home)
        if ident not in records:
            raise WorkspaceError(404, "This endpoint was revoked.")
        records[ident] = Entry(entry.name, entry.url, entry.headers, status, count)
        _save(home, records)
        return summary(home)


def serve_admin(handler) -> None:
    home = handler.server.root.parent
    handler.close_connection = True
    try:
        if not available(home):
            raise WorkspaceError(501, UNAVAILABLE)
        if not admin_allowed(home, handler.headers.get_all(ADMIN_HEADER, [])):
            raise WorkspaceError(403, "External MCP administration requires the Console owner.")
        if handler.command == "GET":
            result = summary(home)
        else:
            if handler.headers.get_content_type() != "application/json" or handler.headers.get("Transfer-Encoding"):
                raise WorkspaceError(415, "External MCP updates require JSON with a content length.")
            result = update(home, handler.read_update(MAX_REQUEST))
        handler.reply(200, result)
    except WorkspaceError as error:
        handler.reply(error.status, {"message": str(error)})
    except (ValueError, RecursionError):
        handler.reply(400, {"message": "Invalid External MCP request."})
    except OSError:
        handler.reply(503, {"message": "The protected External MCP registry is unavailable."})
