"""Run one campaign collector in its own process and print its rows as one JSON line.

Reads {code, measure, campaign_id, servers} on stdin. The collector's only way out is ctx.tool, which
calls one of the analyst profile's MCP routes. Restricted builtins back up the parent's code check.
"""

import builtins
from contextlib import asynccontextmanager
from datetime import UTC, datetime
import importlib
import json
import sys

import anyio
from anyio.from_thread import start_blocking_portal

from hermes_cli.oma_campaigns.collectors import ALLOWED_IMPORTS, BLOCKED_NAMES
from tools.mcp_tool_common import mcp_field

TOOL_TIMEOUT = 60


def _decode(result) -> object:
    """A tool result as data: the JSON in its text content when there is some, else the text."""
    structured = mcp_field(result, "structured_content", "structuredContent")
    if structured:
        return structured
    text = "".join(getattr(part, "text", "") for part in getattr(result, "content", []) or [])
    try:
        return json.loads(text)
    except ValueError:
        return text


@asynccontextmanager
async def _session(server: dict):
    from mcp import ClientSession
    from mcp.client.streamable_http import create_mcp_http_client, streamable_http_client

    async with create_mcp_http_client(headers=server["headers"]) as client:
        async with streamable_http_client(server["url"], http_client=client) as streams:
            async with ClientSession(streams[0], streams[1]) as session:
                await session.initialize()
                yield session


async def _call(session, name: str, arguments: dict):
    with anyio.fail_after(TOOL_TIMEOUT):
        result = await session.call_tool(name, arguments)
    if mcp_field(result, "is_error", "isError", False):
        raise RuntimeError(f"{name} returned an error: {str(_decode(result))[:400]}")
    return _decode(result)


class Tools:
    """One MCP session per server for the whole run: connecting costs more than most calls."""

    def __init__(self, servers: dict):
        self.names = sorted(servers)
        self._servers, self._open, self._runner, self._portal = servers, {}, None, None

    def call(self, server: str, name: str, arguments: dict):
        if server not in self._servers:
            raise ValueError(f"No MCP route named {server!r}; this profile has {sorted(self._servers) or 'none'}.")
        if not isinstance(name, str) or not isinstance(arguments, dict):
            raise ValueError("Call ctx.tool(server, tool_name, {arguments}).")
        if self._portal is None:
            self._runner = start_blocking_portal()
            self._portal = self._runner.__enter__()
        if server not in self._open:
            manager = self._portal.wrap_async_context_manager(_session(self._servers[server]))
            self._open[server] = (manager, manager.__enter__())
        return self._portal.call(_call, self._open[server][1], name, arguments)

    def close(self) -> None:
        for manager, _ in self._open.values():
            try:
                manager.__exit__(None, None, None)
            except Exception:  # A session that fails to close has already done its work.
                pass
        if self._runner is not None:
            self._runner.__exit__(None, None, None)


class Context:
    """What a collector sees: its campaign, its measure, the time, and the profile's tools."""

    def __init__(self, campaign_id: str, measure: dict, tools: Tools):
        self.campaign_id, self.measure, self.now = campaign_id, dict(measure), datetime.now(UTC)
        self.servers = tools.names
        self.tool = lambda server, name, arguments=None: tools.call(server, name, arguments or {})


def _import(name, globals=None, locals=None, fromlist=(), level=0):
    if level or name not in ALLOWED_IMPORTS:
        raise ImportError(f"Import {name!r} isn't allowed in a collector.")
    module = importlib.import_module(name)
    return module if fromlist or "." not in name else importlib.import_module(name.split(".")[0])


def main() -> int:
    request = json.loads(sys.stdin.read())
    safe = {key: value for key, value in vars(builtins).items() if key not in BLOCKED_NAMES}
    namespace = {"__builtins__": {**safe, "__import__": _import}, "__name__": "collector"}
    tools = Tools(request.pop("servers"))
    ctx = Context(request["campaign_id"], request["measure"], tools)
    try:
        exec(compile(request["code"], "collector.py", "exec"), namespace)  # Checked code, restricted builtins.
        rows = namespace["collect"](ctx)
        print(json.dumps({"rows": rows}, default=str))
    except Exception as error:  # A collector's failure is reported, never raised into the runner.
        while isinstance(error, BaseExceptionGroup) and len(error.exceptions) == 1:
            error = error.exceptions[0]  # anyio wraps the real cause, such as a refused connection.
        print(json.dumps({"error": f"{type(error).__name__}: {error}"}))
    finally:
        tools.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
