"""Stateless Streamable HTTP tool gateway for trusted managed app connectors."""

import json

import anyio
import httpx2
from mcp import ClientSession, types
from mcp.client.streamable_http import streamable_http_client

from .errors import WorkspaceError
from .managed_mcp import Upstream, authorize

MAX_BODY = 4 * 1024 * 1024


class _BoundedStream(httpx2.AsyncByteStream):
    def __init__(self, stream):
        self.stream = stream

    async def __aiter__(self):
        remaining = MAX_BODY
        async for chunk in self.stream:
            remaining -= len(chunk)
            if remaining < 0:
                raise ValueError("Managed MCP response exceeded its size limit")
            yield chunk

    async def aclose(self):
        await self.stream.aclose()


async def _check_response(response):
    if response.has_redirect_location or response.headers.get("content-encoding", "identity").lower() != "identity":
        raise ValueError("Unexpected managed MCP response transport")
    response.stream = _BoundedStream(response.stream)


async def _invoke(endpoint: Upstream, method: str, params: dict) -> dict:
    headers = {"Accept-Encoding": "identity"}
    if endpoint.authorization:
        headers["Authorization"] = endpoint.authorization
    with anyio.fail_after(30):
        async with httpx2.AsyncClient(headers=headers, follow_redirects=False, trust_env=False, timeout=25,
                                      event_hooks={"response": [_check_response]}) as client:
            async with streamable_http_client(endpoint.url, http_client=client, max_sse_event_size=MAX_BODY) as streams:
                async with ClientSession(*streams[:2]) as session:
                    await session.initialize()
                    if method == "tools/list":
                        return await _list_tools(session)
                    else:
                        result = await session.call_tool(params["name"], params.get("arguments"))
                    return result.model_dump(mode="json", by_alias=True, exclude_none=True)


async def _list_tools(session: ClientSession) -> dict:
    tools, seen = [], set()
    cursor = None
    for _ in range(32):
        page = await session.list_tools(params=types.PaginatedRequestParams(cursor=cursor))
        tools.extend(tool.model_dump(mode="json", by_alias=True, exclude_none=True) for tool in page.tools)
        if len(json.dumps(tools)) > MAX_BODY:
            raise ValueError("Managed MCP tool listing exceeded its size limit")
        cursor = page.next_cursor
        if not cursor:
            return {"tools": tools}
        if cursor in seen:
            break
        seen.add(cursor)
    raise ValueError("Managed MCP tool pagination did not finish")


def probe(endpoint: Upstream) -> None:
    try:
        listing = anyio.run(_invoke, endpoint, "tools/list", {})
        if not listing["tools"]:
            raise ValueError("The managed app did not expose any tools")
    except Exception:
        raise ConnectionError("The managed MCP endpoint did not accept the connection or list tools.") from None


def dispatch(endpoint: Upstream, request) -> tuple[int, dict | None]:
    if (not isinstance(request, dict) or request.get("jsonrpc") != "2.0"
            or not isinstance(request.get("method"), str)
            or ("id" in request and type(request["id"]) not in (int, str))):
        return 400, _error(None, -32600, "Invalid MCP request")
    method = request["method"]
    if "id" not in request:
        return 202, None
    ident = request["id"]
    params = request.get("params", {})
    if not isinstance(params, dict):
        return 200, _error(ident, -32602, "Invalid MCP parameters")
    if method == "initialize":
        offered = params.get("protocolVersion")
        result = {"protocolVersion": offered if offered in ("2025-03-26", "2025-06-18", "2025-11-25", "2026-07-28")
                  else types.LATEST_PROTOCOL_VERSION, "capabilities": {"tools": {}},
                  "serverInfo": {"name": "OMA Managed Apps", "version": "1"}}
    elif method == "ping":
        result = {}
    elif method in ("tools/list", "tools/call"):
        if method == "tools/call" and (not isinstance(params.get("name"), str)
                                       or not isinstance(params.get("arguments", {}), dict)):
            return 200, _error(ident, -32602, "Invalid managed tool parameters")
        try:
            result = anyio.run(_invoke, endpoint, method, params)
        except Exception:
            return 200, _error(ident, -32000, "The managed app MCP call did not return a result; check the app before retrying writes.")
    else:
        return 200, _error(ident, -32601, "Unsupported managed MCP method")
    return 200, {"jsonrpc": "2.0", "id": ident, "result": result}


def _error(ident, code, message):
    return {"jsonrpc": "2.0", "id": ident, "error": {"code": code, "message": message}}


def serve(handler, campaign_id: str, app: str, token: str) -> None:
    """Handle the distinct managed MCP bearer audience before Console dispatch."""
    handler.close_connection = True
    try:
        endpoint = authorize(handler.server.root.parent, campaign_id, app, token)
    except (OSError, ValueError, RecursionError):
        endpoint = None
    if endpoint is None:
        return handler.reply(403, {"message": "Managed MCP access is unavailable."})
    if handler.command != "POST":
        return handler.reply(405, {"message": "Managed MCP uses stateless POST requests."})
    if handler.headers.get_content_type() != "application/json" or handler.headers.get("Transfer-Encoding"):
        return handler.reply(415, {"message": "Managed MCP requires a JSON body with a content length."})
    try:
        status, result = dispatch(endpoint, handler.read_update(MAX_BODY))
    except WorkspaceError as exc:
        return handler.reply(exc.status, {"message": str(exc)})
    except (ValueError, OSError, RecursionError):
        return handler.reply(400, {"message": "Invalid managed MCP request."})
    if result is not None:
        return handler.reply(status, result)
    handler.send_response(status)
    handler.send_header("Content-Length", "0")
    handler.end_headers()
