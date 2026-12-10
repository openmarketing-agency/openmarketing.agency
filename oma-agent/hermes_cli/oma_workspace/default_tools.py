"""The default agent's own OMA-managed apps and External MCPs.

Settings connects them one at a time. They are saved in the default agent record beside its Composio
router and routed through Workspace under the default agent's scope. Campaigns inherit only the
Composio router, never these.
"""

from hashlib import sha256
from io import StringIO
import re
import sqlite3

from ruamel.yaml.comments import CommentedMap

from hermes_cli.oma_campaigns import connection_state
from hermes_cli.oma_campaigns.integrations import integration_catalog
from hermes_yaml import roundtrip_yaml

# server imports this module for its routes; its names are read at call time, so the cycle is import-safe.
from . import external_mcp, managed_mcp, server as workspace
from . import integration_bindings as bindings
from .errors import WorkspaceError, reply_with
from .paths import read_file, replace_file

PATH = "/workspace/agents/default/tools"
AGENT = "default"
_REVISION = re.compile(r"[a-f0-9]{64}")


def serve(handler) -> None:
    """GET lists the default agent's tools; POST connects or disconnects one and syncs the agent."""
    root = handler.server.root

    def update():
        if handler.headers.get_content_type() != "application/json":
            raise WorkspaceError(415, "This update requires a JSON request.")
        admin = external_mcp.admin_allowed(root.parent, handler.headers.get_all(external_mcp.ADMIN_HEADER, []))
        return update_default_tool(root, handler.read_update(1024), handler.server.edit_lock, external_admin=admin)

    try:
        reply_with(handler, (lambda: default_tools(root)) if handler.command == "GET" else update)
    except OSError:
        handler.reply(503, {"message": "Could not read the agent workspace."})


def _local_apps(root, saved: dict) -> list[dict]:
    try:
        inventory = bindings.load_inventory()
    except ConnectionError:
        inventory = None
    catalog = integration_catalog()
    rows = []
    for key in sorted(connection_state.CONNECTORS):
        item = catalog.get(key, {})
        if not item.get("local"):
            continue
        binding = saved.get(key)
        status, deployments = bindings.local_status(root.parent, key, item, binding, inventory)
        rows.append({"id": key, "name": item.get("name", key), "connected": bool(binding),
                     "status": status, "deployments": deployments})
    return rows


def _external_rows(root, saved: dict) -> list[dict]:
    rows = []
    for ident, endpoint in sorted(workspace._external_endpoint_choices(root.parent).items()):
        key = connection_state.default_external_key(ident)
        if not connection_state.matches(connection_state.IDENTIFIER, key):
            continue
        binding = saved.get(key)
        rows.append({"id": key, "name": endpoint.name, "connected": bool(binding and binding.get("endpoint_id") == ident)})
    return rows


def default_tools(root) -> dict:
    with workspace.editable_record(root, "agents", AGENT) as (_, source, _):
        record = workspace.parse_record(source, AGENT)
    try:
        saved = connection_state.default_tool_bindings(record)
    except ValueError as error:
        raise WorkspaceError(422, str(error)) from None
    return {"revision": sha256(source).hexdigest(), "available": managed_mcp.configured(root.parent),
            "apps": _local_apps(root, saved), "external": _external_rows(root, saved)}


def _binding_for(root, key: str, external_admin: bool) -> dict:
    if key in connection_state.CONNECTORS:
        try:
            inventory = bindings.load_inventory()
        except ConnectionError as error:
            raise WorkspaceError(503, str(error)) from None
        app = next((item for item in inventory["apps"] if item["app_id"] == key), None) if inventory["initialized"] else None
        row = bindings.deployment_row(inventory["instance_id"], app) if app else None
        if not row:
            raise WorkspaceError(422, "Install this app before giving it to the default agent.")
        return {"source": "oma-managed", **{field: row[field] for field in ("instance_id", "app_id", "deployment_id")}}
    ident = next((ident for ident in workspace._external_endpoint_choices(root.parent)
                  if connection_state.default_external_key(ident) == key), None)
    if ident is None:
        raise WorkspaceError(422, "Choose an installed app or a registered External MCP.")
    if connection_state.WORKSPACE_ENDPOINT.fullmatch(ident) and not external_admin:
        raise WorkspaceError(403, "Connect registered External MCPs from the authenticated Console.")
    return {"source": "external-mcp", "endpoint_id": ident}


def _revised(source: bytes, request: dict, key: str, binding: dict | None) -> dict:
    if sha256(source).hexdigest() != request["revision"]:
        raise WorkspaceError(409, "The default agent changed. Reload its tools and try again.")
    record = workspace.parse_record(source, AGENT)
    connections = record.get(connection_state.CONNECTIONS) or {}
    if not isinstance(connections, dict):
        raise WorkspaceError(422, "The saved integration connections must be a YAML mapping.")
    connections = {name: value for name, value in connections.items() if name != key}
    proposed = {**record, connection_state.CONNECTIONS: {**connections, **({key: binding} if binding else {})}}
    try:
        connection_state.role_routing(None, {}, proposed, {})
    except ValueError as error:
        raise WorkspaceError(422, str(error)) from None
    return proposed


def update_default_tool(root, request, edit_lock, *, external_admin=False) -> dict:
    if (not isinstance(request, dict) or request.keys() != {"revision", "id", "connect"}
            or not isinstance(request["revision"], str) or not _REVISION.fullmatch(request["revision"])
            or not connection_state.matches(connection_state.IDENTIFIER, request["id"])
            or request["id"] == connection_state.COMPOSIO
            or not isinstance(request["connect"], bool)):
        raise WorkspaceError(422, "Reload the default agent's tools and choose one to connect or disconnect.")
    key = request["id"]
    binding = _binding_for(root, key, external_admin) if request["connect"] else None

    def check_current():
        with workspace.editable_record(root, "agents", AGENT) as (_, source, _):
            return _revised(source, request, key, binding)

    proposed = check_current()
    if binding and not workspace.CUSTOM_MCP_PROBE.acquire(blocking=False):
        raise WorkspaceError(429, "Another integration check is running. Try again in a moment.")
    try:
        url, credentials = workspace.preflight_integration_binding(root, proposed, key, binding, check_current)
        with edit_lock:
            revision = _persist(root, request, key, binding, url, credentials)
            return {**workspace.sync_agent_configuration(root, AGENT, {"revision": revision}), "tools": default_tools(root)}
    finally:
        if binding:
            workspace.CUSTOM_MCP_PROBE.release()


def _persist(root, request, key, binding, url, credentials) -> str:
    home = root.parent
    with workspace.editable_record(root, "agents", AGENT) as (record, source, mode):
        _revised(source, request, key, binding)
        yaml = roundtrip_yaml()
        document = yaml.load(source)
        connections = document.get(connection_state.CONNECTIONS)
        if not isinstance(connections, dict):
            connections = document[connection_state.CONNECTIONS] = CommentedMap()
        prior = connections.get(key)
        if binding:
            connections[key] = binding
        else:
            connections.pop(key, None)
        text = StringIO()
        yaml.dump(document, text)
        updated = text.getvalue().encode()
        try:
            rollback = bindings.save_credentials(home, binding, url, credentials) if credentials else None
            try:
                replace_file(record, "config.yaml", mode, updated, lambda: read_file(record)[0] == source)
                if prior != binding:
                    managed_mcp.invalidate_binding(home, managed_mcp.DEFAULT_SCOPE, key)
                if any(item and connection_state.WORKSPACE_ENDPOINT.fullmatch(item.get("endpoint_id", ""))
                       for item in (prior, binding)):
                    managed_mcp.record_external_selection(home, managed_mcp.DEFAULT_SCOPE, key, binding)
            except (OSError, sqlite3.Error, WorkspaceError, ValueError):
                try:
                    if read_file(record)[0] == updated:
                        replace_file(record, "config.yaml", mode, source, lambda: read_file(record)[0] == updated)
                finally:
                    if rollback:
                        rollback()
                raise
        except ConnectionError as error:
            raise WorkspaceError(503, str(error)) from None
        except (OSError, sqlite3.Error):
            raise WorkspaceError(503, "Could not save the default agent's tool. Reload and retry.") from None
        except ValueError:
            raise WorkspaceError(409, "Another agent operation is running. Try again.") from None
    return sha256(updated).hexdigest()
