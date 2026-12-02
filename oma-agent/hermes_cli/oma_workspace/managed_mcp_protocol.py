"""Stateless Streamable HTTP tool gateway for Workspace-private connectors."""

import json
from functools import partial

import anyio
import httpx2
from mcp import ClientSession, types
from mcp.client.streamable_http import streamable_http_client

from .errors import WorkspaceError
from . import external_mcp
from .managed_mcp import API_APPS, Upstream, authorize, authorize_external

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
    # The app's own budget: 30 s by default, longer for apps whose calls render (OpenScreen).
    with anyio.fail_after(endpoint.timeout):
        async with httpx2.AsyncClient(headers=headers, follow_redirects=False, trust_env=False,
                                      timeout=httpx2.Timeout(endpoint.timeout - 5, connect=10),
                                      event_hooks={"response": [_check_response]}) as client:
            async with streamable_http_client(endpoint.url, http_client=client, max_sse_event_size=MAX_BODY) as streams:
                async with ClientSession(*streams[:2]) as session:
                    await session.initialize()
                    if method == "tools/list":
                        return await _list_tools(session)
                    else:
                        result = await session.call_tool(params["name"], params.get("arguments"))
                    return result.model_dump(mode="json", by_alias=True, exclude_none=True)


async def _list_tools(session: ClientSession, *, limit=MAX_BODY) -> dict:
    tools, seen = [], set()
    cursor = None
    for _ in range(32):
        page = await session.list_tools(params=types.PaginatedRequestParams(cursor=cursor))
        tools.extend(tool.model_dump(mode="json", by_alias=True, exclude_none=True) for tool in page.tools)
        if len(json.dumps(tools)) > limit:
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


def dispatch(endpoint: Upstream | None, request, *, external=None, local=None) -> tuple[int, dict | None]:
    """`local`, when given, is (tools, call): tools Workspace itself serves on this route."""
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
                  "serverInfo": {"name": "OMA External MCP" if external else "OMA Managed Apps", "version": "1"}}
    elif method == "ping":
        result = {}
    elif method in ("tools/list", "tools/call"):
        if method == "tools/call" and (not isinstance(params.get("name"), str)
                                       or not isinstance(params.get("arguments", {}), dict)):
            return 200, _error(ident, -32602, "Invalid managed tool parameters")
        try:
            if local and method == "tools/call" and params["name"] in {tool["name"] for tool in local[0]}:
                result = local[1](params["name"], params.get("arguments", {}))
            elif local and endpoint is None and not external:
                if method == "tools/call":
                    return 200, _error(ident, -32602, f"Unknown tool: {params['name']}")
                result = {"tools": local[0]}
            elif external:
                result = anyio.run(external, method, params)
            elif endpoint is not None:
                result = anyio.run(_invoke, endpoint, method, params)
                if local and method == "tools/list":
                    result = {**result, "tools": [*result["tools"], *local[0]]}
            else:
                return 200, _error(ident, -32000, "MCP access is unavailable.")
        except Exception:
            if external:
                return 200, _error(ident, -32000, "The external MCP did not return a usable result. Check the endpoint before retrying writes.")
            return 200, _error(ident, -32000, "The managed app MCP call did not return a result; check the app before retrying writes.")
    else:
        return 200, _error(ident, -32601, "Unsupported managed MCP method")
    return 200, {"jsonrpc": "2.0", "id": ident, "result": result}


def _error(ident, code, message):
    return {"jsonrpc": "2.0", "id": ident, "error": {"code": code, "message": message}}


def serve(handler, campaign_id: str, app: str, token: str, *, endpoint_id: str | None = None) -> None:
    """Handle the distinct managed MCP bearer audience before Console dispatch."""
    handler.close_connection = True
    home = handler.server.root.parent
    connector = "External" if endpoint_id else "Managed"
    external = None
    try:
        if endpoint_id:
            endpoint = None

            def granted():
                return authorize_external(home, campaign_id, app, endpoint_id, token)

            if grant := granted():
                external = partial(external_mcp.invoke, home, endpoint_id, grant, authorized=lambda: granted() is not None)
        else:
            endpoint = authorize(home, campaign_id, app, token)
    except (OSError, ValueError, RecursionError):
        endpoint = None
    if endpoint is None and external is None:
        return handler.reply(403, {"message": f"{connector} MCP access is unavailable."})
    if handler.command != "POST":
        return handler.reply(405, {"message": f"{connector} MCP uses stateless POST requests."})
    if handler.headers.get_content_type() != "application/json" or handler.headers.get("Transfer-Encoding"):
        return handler.reply(415, {"message": f"{connector} MCP requires a JSON body with a content length."})
    try:
        local = None
        if endpoint is not None and endpoint.app in API_APPS:
            from . import app_api

            local = (app_api.tools(endpoint.app, endpoint.binding), partial(app_api.call, home, endpoint.app, endpoint.binding, endpoint.agent))
            endpoint = None
        elif endpoint is not None and endpoint.app == "openscreen":
            from . import openscreen_files

            local = (openscreen_files.TOOLS, partial(openscreen_files.call, home, endpoint))
        status, result = dispatch(endpoint, handler.read_update(external_mcp.MAX_BODY if external else MAX_BODY),
                                  external=external, local=local)
    except WorkspaceError as exc:
        return handler.reply(exc.status, {"message": str(exc)})
    except (ValueError, OSError, RecursionError):
        return handler.reply(400, {"message": "Invalid managed MCP request."})
    if result is not None:
        return handler.reply(status, result)
    handler.send_response(status)
    handler.send_header("Content-Length", "0")
    handler.end_headers()
