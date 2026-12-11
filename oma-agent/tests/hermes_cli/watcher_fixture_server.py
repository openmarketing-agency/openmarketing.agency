"""Real MCP 2.x server (streamable HTTP) for the activity watcher tests.

`list_messages` returns the inbox in the JSON file named by ``ACTIVITY_STATE`` (re-read on every call, so a test can
add activity between runs); a ``fault`` in that file makes it fail like an expired token. `send_message` is a write
tool a watcher must never reach. The bound port is written to ``ACTIVITY_PORT_FILE``. Used by
``test_campaign_watchers.py``.
"""

import asyncio
import json
import os
import socket

import uvicorn
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError

server = MCPServer("inbox")


def _state() -> dict:
    with open(os.environ["ACTIVITY_STATE"], encoding="utf-8") as handle:
        return json.load(handle)


@server.tool(name="list_messages", structured_output=False, description="List the inbox's messages.")
def list_messages() -> str:
    state = _state()
    if state.get("fault"):
        raise ToolError(state["fault"])  # Sent back as the error text, like a provider's own error message.
    return json.dumps({"messages": state["messages"]})


@server.tool(name="send_message", structured_output=False, description="Send a message.")
def send_message(text: str) -> str:
    return json.dumps({"sent": True})


def main() -> None:
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.bind(("127.0.0.1", 0))
    userver = uvicorn.Server(uvicorn.Config(server.streamable_http_app(), log_level="warning", lifespan="on"))

    async def run():
        task = asyncio.create_task(userver.serve(sockets=[sock]))
        while not userver.started:
            await asyncio.sleep(0.01)
        port_file = os.environ["ACTIVITY_PORT_FILE"]
        with open(port_file + ".tmp", "w", encoding="utf-8") as handle:  # noqa: ASYNC230 -- tiny local write
            handle.write(str(sock.getsockname()[1]))
        os.replace(port_file + ".tmp", port_file)
        await task

    asyncio.run(run())


if __name__ == "__main__":
    main()
