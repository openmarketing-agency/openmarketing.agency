"""Run one campaign activity watcher in its own process and print its result as one JSON line.

Reads {code, campaign_id, checkpoint, since, servers, rename_fields} on stdin and calls the watcher's `check(ctx)`.
It shares the collector sandbox (restricted builtins, allow-listed imports, the profile's MCP routes as the only way
out) and adds the watcher limits: a cap on `ctx.tool` calls and on provider calls (each tool inside
COMPOSIO_MULTI_EXECUTE_TOOL counts), and a refusal of tools whose verb writes. `rename_fields` simulates a provider
changing its response format, which a watcher must notice and raise on.
"""

import builtins
from datetime import UTC, datetime
import json
import re
import sys

from hermes_cli.oma_campaigns.collector_child import Tools, _import
from hermes_cli.oma_campaigns.collectors import BLOCKED_NAMES

MAX_TOOL_CALLS, MAX_PROVIDER_CALLS = 20, 50
MULTI = "COMPOSIO_MULTI_EXECUTE_TOOL"
# The verb of a tool name: Composio slugs are APP_VERB_..., other MCP tools verb_... or verbNoun.
WRITE_VERBS = frozenset({
    "send", "reply", "post", "create", "update", "delete", "remove", "add", "publish", "edit", "modify", "set",
    "patch", "put", "upload", "move", "trash", "archive", "mark", "like", "follow", "unfollow", "block", "hide",
    "pin", "share", "invite", "manage", "execute", "run", "remote", "write", "submit", "schedule", "cancel",
})
_WORDS = re.compile(r"[A-Z]?[a-z0-9]+|[A-Z0-9]+(?![a-z])")


def tool_verb(name: str) -> str:
    words = _WORDS.findall(name)
    if not words:
        return ""
    upper_slug = name.isupper() and len(words) > 1
    return words[1 if upper_slug else 0].lower()


def writes(name: str) -> bool:
    return name != MULTI and tool_verb(name) in WRITE_VERBS


def _renamed(value):
    """Every field of a tool's data renamed, as if the provider changed its format."""
    if isinstance(value, dict):
        results = (value.get("data") or {}).get("results") if isinstance(value.get("data"), dict) else None
        if isinstance(results, list):  # A Composio envelope: rename each tool's own data.
            for item in results:
                response = item.get("response") if isinstance(item, dict) else None
                if isinstance(response, dict) and isinstance(response.get("data"), dict):
                    response["data"] = {f"{key}_v2": inner for key, inner in response["data"].items()}
            return value
        return {f"{key}_v2": inner for key, inner in value.items()}
    return value


class Context:
    """What a watcher sees: its campaign, the time, its checkpoint, and the profile's tools within the limits."""

    def __init__(self, request: dict, tools: Tools):
        self.campaign_id, self.checkpoint = request["campaign_id"], request.get("checkpoint")
        self.now = datetime.now(UTC)
        self.since = datetime.fromisoformat(request["since"]) if request.get("since") else None
        self.servers = tools.names
        self.tool_calls = self.provider_calls = 0
        rename = bool(request.get("rename_fields"))

        def tool(server, name, arguments=None):
            arguments = arguments or {}
            if not isinstance(name, str) or not isinstance(arguments, dict):
                raise ValueError("Call ctx.tool(server, tool_name, {arguments}).")
            slugs = ([str(item.get("tool_slug", "")) for item in arguments.get("tools") or [] if isinstance(item, dict)]
                     if name == MULTI else [name])
            for slug in slugs:
                if writes(slug):
                    raise PermissionError(f"{slug} changes something; a watcher only reads.")
            self.tool_calls += 1
            self.provider_calls += len(slugs)
            if self.tool_calls > MAX_TOOL_CALLS:
                raise RuntimeError(f"More than {MAX_TOOL_CALLS} ctx.tool calls in one run.")
            if self.provider_calls > MAX_PROVIDER_CALLS:
                raise RuntimeError(f"More than {MAX_PROVIDER_CALLS} provider calls in one run.")
            result = tools.call(server, name, arguments)
            return _renamed(result) if rename else result
        self.tool = tool


def main() -> int:
    request = json.loads(sys.stdin.read())
    safe = {key: value for key, value in vars(builtins).items() if key not in BLOCKED_NAMES}
    namespace = {"__builtins__": {**safe, "__import__": _import}, "__name__": "watcher"}
    tools = Tools(request.pop("servers"))
    ctx = Context(request, tools)
    try:
        exec(compile(request["code"], "watcher.py", "exec"), namespace)  # Checked code, restricted builtins.
        result = namespace["check"](ctx)
        print(json.dumps({"result": result, "tool_calls": ctx.tool_calls, "provider_calls": ctx.provider_calls},
                         default=str))
    except Exception as error:  # A watcher's failure is reported, never raised into the runner.
        while isinstance(error, BaseExceptionGroup) and len(error.exceptions) == 1:
            error = error.exceptions[0]  # anyio wraps the real cause, such as a refused connection.
        print(json.dumps({"error": f"{type(error).__name__}: {error}", "tool_calls": ctx.tool_calls,
                          "provider_calls": ctx.provider_calls}))
    finally:
        tools.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
