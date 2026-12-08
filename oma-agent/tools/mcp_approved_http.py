"""OMA's narrow external MCP transport: exact HTTPS endpoint, pinned public IPv4."""

from dataclasses import dataclass
from ipaddress import IPv4Address
import json
import os
from pathlib import Path
import re
import stat

import anyio

from tools.mcp_tool_errors import _make_mcp_body_cap_transport

POLICY_KEY = "oma_approved_endpoint"
MAX_BODY = 1024 * 1024
_HEADER_NAME = re.compile(r"[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}")
_RESERVED_HEADERS = frozenset({"accept", "accept-encoding", "connection", "content-encoding", "content-length",
                               "content-type", "expect", "forwarded", "host", "keep-alive", "last-event-id", "origin",
                               "referer", "te", "trailer", "transfer-encoding", "upgrade", "user-agent", "via"})
DIRECT_MCP_ENV_PREFIX = "OMA_DIRECT_MCP_"
_AUTH_REF = re.compile(r"(?:(?:Bearer|Basic) )?\$\{(OMA_DIRECT_MCP_[A-Z0-9]+(?:_[A-Z0-9]+)*__[A-Z0-9][A-Z0-9_]{0,63})\}")


def checked_auth_headers(raw) -> dict[str, str]:
    if not isinstance(raw, dict) or len(raw) > 8:
        raise ValueError("Invalid External MCP auth headers.")
    headers = {}
    for name, value in raw.items():
        lower = name.lower() if isinstance(name, str) else ""
        if (not isinstance(name, str) or not _HEADER_NAME.fullmatch(name) or lower in headers or lower in _RESERVED_HEADERS
                or lower.startswith(("proxy-", "mcp-", "sec-", "x-forwarded-"))
                or not isinstance(value, str) or not 1 <= len(value) <= 1024 or not value.strip()
                or any(not 32 <= ord(char) < 127 for char in value)):
            raise ValueError("Invalid External MCP auth headers.")
        headers[lower] = value
    return headers


def checked_auth_refs(raw, endpoint_id: str | None = None) -> dict[str, str]:
    headers = checked_auth_headers(raw)
    prefix = DIRECT_MCP_ENV_PREFIX + (endpoint_id.upper().replace("-", "_") + "__" if endpoint_id else "")
    if any(not (ref := _AUTH_REF.fullmatch(value)) or not ref[1].startswith(prefix)
           for value in headers.values()):
        raise ValueError("Inline External MCP headers require endpoint-scoped OMA_DIRECT_MCP_* credential references.")
    return headers


@dataclass(frozen=True)
class ApprovedEndpoint:
    name: str
    url: str
    ip: str


def approved_https_url(value, allowed_urls=()):
    if not isinstance(value, str) or len(value) > 2048 or value not in allowed_urls:
        return ""
    match = re.fullmatch(r"https://([a-z0-9.-]+)(/[A-Za-z0-9._~/-]*)?", value)
    if not match:
        return ""
    hostname, path = match.groups()
    labels = hostname.split(".")
    if (len(labels) < 2 or labels[-1] == "localhost" or not labels[-1].isalpha()
            or any(not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label) for label in labels)
            or (path and any(piece in (".", "..") for piece in path.split("/")))):
        return ""
    return value


def load_endpoints() -> dict[str, ApprovedEndpoint]:
    configured = os.environ.get("OMA_EXTERNAL_MCP_ENDPOINTS_FILE", "")
    if not configured:
        return {}
    try:
        path = Path(configured)
        if not path.is_absolute():
            raise ValueError
        try:
            fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
        except FileNotFoundError:
            return {}
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_mode & 0o022:
                raise ValueError
            raw = stream.read(65_537)
        if len(raw) > 65_536:
            raise ValueError
        document = json.loads(raw)
        if not isinstance(document, dict) or len(document) > 128:
            raise ValueError
        result = {}
        for key, endpoint in document.items():
            if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", key) or len(key) > 64 or not isinstance(endpoint, dict):
                raise ValueError
            if set(endpoint) != {"name", "url", "ip"} or not isinstance(endpoint["ip"], str):
                raise ValueError
            ip = IPv4Address(endpoint["ip"])
            url, name = endpoint["url"], endpoint["name"]
            if (not isinstance(name, str) or not 1 <= len(name.strip()) <= 120 or not name.isprintable()
                    or not approved_https_url(url, (url,)) or not ip.is_global or ip.is_multicast or ip.is_reserved):
                raise ValueError
            result[key] = ApprovedEndpoint(name.strip(), url, str(ip))
        return result
    except (OSError, ValueError, RecursionError):
        raise ValueError("The operator's external MCP registry is unavailable or invalid.") from None


def _direct_transport(httpx):
    return httpx.AsyncHTTPTransport(trust_env=False)


def approved_http_client(httpx, endpoint_id: str, endpoint: ApprovedEndpoint, *, transport=None,
                         still_approved=None, secret_headers=None, auth=None, resolve_other=None):
    """Pin socket routing while retaining normal hostname TLS verification and HTTP Host.

    ``resolve_other`` admits the OAuth discovery, registration and token requests an ``auth`` sends to
    other HTTPS origins: it returns the public IPv4 address to pin, or raises ``ValueError``. Those
    requests never carry ``secret_headers``."""
    url = httpx.URL(endpoint.url)
    inner = _make_mcp_body_cap_transport(httpx, transport or _direct_transport(httpx), MAX_BODY)

    def operator_approved():
        return load_endpoints().get(endpoint_id) == endpoint

    async def destination(request):
        if request.url == url:
            return endpoint.ip, secret_headers
        if resolve_other is None or request.url.scheme != "https" or request.url.port not in (None, 443):
            raise httpx.RequestError("External MCP destination is no longer approved.")
        try:
            return await anyio.to_thread.run_sync(resolve_other, str(request.url)), None
        except ValueError:
            raise httpx.RequestError("OAuth destination is not a public HTTPS address.") from None

    class PinnedTransport(httpx.AsyncBaseTransport):
        async def handle_async_request(self, request):
            # Re-read policy on every HTTP request, including reused sessions. Registry changes
            # require a fresh policy check/session; never send to a replacement from a stale client.
            try:
                current = (still_approved or operator_approved)()
            except (ValueError, OSError):
                current = False
            if not current:
                raise httpx.RequestError("External MCP destination is no longer approved.")
            ip, headers = await destination(request)
            # Pin a copy: auth flows re-send the original request after a token exchange.
            outbound = httpx.Request(request.method, request.url.copy_with(host=ip), headers=request.headers.copy(),
                                     stream=request.stream,
                                     extensions={**request.extensions, "sni_hostname": request.url.host})
            outbound.headers["host"] = request.url.netloc.decode("ascii")
            if headers:
                outbound.headers.update(headers)
            response = await inner.handle_async_request(outbound)
            if (300 <= response.status_code < 400
                    or response.headers.get("content-encoding", "identity").lower() != "identity"):
                await response.aclose()
                raise httpx.RequestError("External MCP redirects and compressed responses are not supported.")
            return response

        async def aclose(self):
            await inner.aclose()

    return httpx.AsyncClient(timeout=4, follow_redirects=False, trust_env=False, auth=auth,
                             headers={"Accept-Encoding": "identity"}, transport=PinnedTransport())
