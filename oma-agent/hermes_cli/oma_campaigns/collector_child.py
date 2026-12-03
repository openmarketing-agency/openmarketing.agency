"""Run one campaign collector in its own process and print its rows as one JSON line.

Reads {code, measure, campaign_id, servers} on stdin. The collector's only way out is ctx.tool, which
calls one of the analyst profile's MCP routes. Restricted builtins back up the parent's code check.
"""

import builtins
from datetime import UTC, datetime
import importlib
import json
import sys

import anyio

from hermes_cli.oma_campaigns.collectors import ALLOWED_IMPORTS, BLOCKED_NAMES

TOOL_TIMEOUT = 60


def _decode(result) -> object:
    """A tool result as data: the JSON in its text content when there is some, else the text."""
    if getattr(result, "structuredContent", None):
        return result.structuredContent
    text = "".join(getattr(part, "text", "") for part in getattr(result, "content", []) or [])
    try:
        return json.loads(text)
    except ValueError:
        return text


async def _call(server: dict, name: str, arguments: dict):
    from mcp import ClientSession
    from mcp.client.streamable_http import create_mcp_http_client, streamable_http_client

    async with create_mcp_http_client(headers=server["headers"]) as client:
        async with streamable_http_client(server["url"], http_client=client) as streams:
            async with ClientSession(streams[0], streams[1]) as session:
                await session.initialize()
                with anyio.fail_after(TOOL_TIMEOUT):
                    result = await session.call_tool(name, arguments)
    if getattr(result, "isError", False):
        raise RuntimeError(f"{name} returned an error: {str(_decode(result))[:400]}")
    return _decode(result)


class Context:
    """What a collector sees: its campaign, its measure, the time, and the profile's tools."""

    def __init__(self, campaign_id: str, measure: dict, servers: dict):
        self.campaign_id, self.measure, self.now = campaign_id, dict(measure), datetime.now(UTC)
        self.servers = sorted(servers)
        self.tool = lambda server, name, arguments=None: self._tool(servers, server, name, arguments or {})

    @staticmethod
    def _tool(servers: dict, server: str, name: str, arguments: dict):
        if server not in servers:
            raise ValueError(f"No MCP route named {server!r}; this profile has {sorted(servers) or 'none'}.")
        if not isinstance(name, str) or not isinstance(arguments, dict):
            raise ValueError("Call ctx.tool(server, tool_name, {arguments}).")
        return anyio.run(_call, servers[server], name, arguments)


def _import(name, globals=None, locals=None, fromlist=(), level=0):
    if level or name not in ALLOWED_IMPORTS:
        raise ImportError(f"Import {name!r} isn't allowed in a collector.")
    module = importlib.import_module(name)
    return module if fromlist or "." not in name else importlib.import_module(name.split(".")[0])


def main() -> int:
    request = json.loads(sys.stdin.read())
    safe = {key: value for key, value in vars(builtins).items() if key not in BLOCKED_NAMES}
    namespace = {"__builtins__": {**safe, "__import__": _import}, "__name__": "collector"}
    ctx = Context(request["campaign_id"], request["measure"], request["servers"])
    del request["servers"]
    try:
        exec(compile(request["code"], "collector.py", "exec"), namespace)  # Checked code, restricted builtins.
        rows = namespace["collect"](ctx)
        print(json.dumps({"rows": rows}, default=str))
    except Exception as error:  # A collector's failure is reported, never raised into the runner.
        while isinstance(error, BaseExceptionGroup) and len(error.exceptions) == 1:
            error = error.exceptions[0]  # anyio wraps the real cause, such as a refused connection.
        print(json.dumps({"error": f"{type(error).__name__}: {error}"}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
