"""Check approved External MCP endpoints and the shared Composio router."""

from tools.mcp_approved_http import MAX_BODY, approved_http_client


class MCPCheckError(Exception):
    pass


def check_tools(url, *, endpoint_id, endpoint, transport=None):
    import anyio
    import httpx2
    from mcp import ClientSession
    from mcp.client.streamable_http import streamable_http_client

    async def check():
        with anyio.fail_after(8):
            async with approved_http_client(httpx2, endpoint_id, endpoint, transport=transport) as client:
                async with streamable_http_client(url, http_client=client, max_sse_event_size=MAX_BODY) as streams:
                    async with ClientSession(*streams[:2]) as session:
                        await session.initialize()
                        listing = await session.list_tools()
                        return len(listing.tools)

    try:
        count = anyio.run(check)
    except Exception:
        # Do not reflect the remote response, URL, or diagnostics to the console.
        raise MCPCheckError("The MCP health check failed. Check the Streamable HTTP endpoint and try again.") from None
    if not count:
        raise MCPCheckError("The MCP server didn’t expose any tools. Nothing was saved.")
    return count


COMPOSIO_CONNECTIONS = "COMPOSIO_MANAGE_CONNECTIONS"


def _connections_payload(result):
    """Parse a COMPOSIO_MANAGE_CONNECTIONS "list" result into its per-toolkit results."""
    import json

    # Newer MCP clients use snake_case result fields; older ones use camelCase.
    value = getattr(result, "structured_content", getattr(result, "structuredContent", None))
    if value is None:
        value = "".join(getattr(item, "text", "") for item in result.content)
    if isinstance(value, str):
        value = json.loads(value)
    if not isinstance(value, dict) or value.get("error") or value.get("successful") is False:
        raise ValueError("Composio connection list failed.")
    data = value.get("data", value)
    if isinstance(data, str):
        data = json.loads(data)
    results = data.get("results") if isinstance(data, dict) else None
    if not isinstance(results, dict):
        raise ValueError("Composio returned an unexpected result.")
    return results


def _active(row):
    accounts = row.get("accounts") if isinstance(row, dict) else None
    return isinstance(accounts, list) and any(
        isinstance(account, dict) and str(account.get("status", "")).lower() == "active" for account in accounts
    )


COMPOSIO_SEARCH = "COMPOSIO_SEARCH_TOOLS"


def _ready_without_account(result, wanted):
    """The requested toolkits a COMPOSIO_SEARCH_TOOLS result reports as ready, such as ones needing no sign-in."""
    import json

    text = "".join(getattr(item, "text", "") for item in result.content)
    data = json.loads(text) if text else {}
    data = data.get("data", data) if isinstance(data, dict) else {}
    rows = data.get("toolkit_connection_statuses") if isinstance(data, dict) else None
    return {row["toolkit"].lower() for row in rows or []
            if isinstance(row, dict) and isinstance(row.get("toolkit"), str)
            and row["toolkit"].lower() in wanted and row.get("has_active_connection") is True}


def toolkit_connections(url, headers, toolkits, *, names=None, transport=None):
    """Return {toolkit: True/False} for toolkits whose status Composio reported.

    Uses the read-only "list" action of COMPOSIO_MANAGE_CONNECTIONS, which looks toolkits up by
    exact slug. A toolkit that needs no sign-in has no accounts there, so the toolkits it reports
    without an active account are also looked up with COMPOSIO_SEARCH_TOOLS, which says when a
    toolkit is ready to use. That search is semantic and can omit a toolkit, so it only ever adds a
    connection; ``names`` gives it each toolkit's display name to search for.
    """
    import anyio
    import httpx2
    from mcp import ClientSession
    from mcp.client.streamable_http import streamable_http_client
    from tools.mcp_tool_errors import _make_mcp_body_cap_transport

    wanted = sorted(set(toolkits))
    if not wanted:
        return {}

    async def list_connections():
        async def check_response(response):
            if response.has_redirect_location or response.headers.get("content-encoding", "identity").lower() != "identity":
                raise httpx2.RequestError("Redirects and compressed responses are not supported.")

        with anyio.fail_after(20):
            async with httpx2.AsyncClient(
                timeout=15, follow_redirects=False, trust_env=False,
                headers={**headers, "Accept-Encoding": "identity"}, event_hooks={"response": [check_response]},
                transport=_make_mcp_body_cap_transport(httpx2, transport or httpx2.AsyncHTTPTransport(), 4 * 1024 * 1024),
            ) as client:
                async with streamable_http_client(url, http_client=client, max_sse_event_size=4 * 1024 * 1024) as streams:
                    async with ClientSession(*streams[:2]) as session:
                        await session.initialize()
                        # Only ever "list": the other actions create or remove connections.
                        result = await session.call_tool(COMPOSIO_CONNECTIONS, {
                            "toolkits": [{"name": toolkit, "action": "list"} for toolkit in wanted],
                        })
                        if getattr(result, "is_error", getattr(result, "isError", False)):
                            raise ValueError("Composio connection list failed.")
                        statuses = {}
                        for name, row in _connections_payload(result).items():
                            toolkit = row.get("toolkit", name) if isinstance(row, dict) else None
                            if isinstance(toolkit, str) and toolkit.lower() in wanted:
                                statuses[toolkit.lower()] = _active(row)
                        unresolved = [toolkit for toolkit in wanted if not statuses.get(toolkit)]
                        if unresolved:
                            # Its own deadline, so a slow search can't cost the list's answer.
                            with anyio.move_on_after(8):
                                try:
                                    found = await session.call_tool(COMPOSIO_SEARCH, {"queries": [
                                        {"use_case": f"use the {(names or {}).get(toolkit) or toolkit} toolkit"} for toolkit in unresolved
                                    ]})
                                    if not getattr(found, "is_error", getattr(found, "isError", False)):
                                        statuses.update(dict.fromkeys(_ready_without_account(found, set(unresolved)), True))
                                except Exception:
                                    # The list already answered; the search only adds toolkits that need no sign-in.
                                    pass
                        return statuses

    try:
        return anyio.run(list_connections)
    except Exception:
        # Do not reflect the remote response, URL, or credentials to the console.
        raise MCPCheckError("Couldn’t check Composio connections. Check the Composio MCP URL and API key in Settings.") from None
