"""Private managed MCP routing and campaign bearer records."""

import hashlib
import json
import os
import re
from dataclasses import dataclass, field, replace
from pathlib import Path
from secrets import token_hex
from urllib.parse import urlsplit

from hermes_cli.oma_campaigns.connection_state import (
    CONNECTORS, DEFAULT_PREFIX, IDENTIFIER, WORKSPACE_ENDPOINT, default_external_key, default_tool_bindings, matches,
    saved_bindings, selected_ids,
)
from hermes_cli.oma_campaigns.source import _member, read_mapping
from hermes_constants import named_profile_is_live
from utils import atomic_write_text

from .integration_bindings import _managed_target, _read_private, private_directory
from . import DEFAULT_WORKSPACE_PORT, external_mcp, external_mcp_oauth

KEY_NAME = "OMA_MCP_KEY"
# The default standalone agent's route scope. "_" never appears in a campaign ID, so it can't collide.
DEFAULT_SCOPE = "agent_default"
PATH = re.compile(r"/mcp/managed/([a-z0-9][a-z0-9_-]{0,63})/([a-z0-9-]{1,64})")
EXTERNAL_PATH = re.compile(rf"/mcp/external/([a-z0-9][a-z0-9_-]{{0,63}})/([a-z0-9-]{{1,64}})/({WORKSPACE_ENDPOINT.pattern})")
KEY = re.compile(r"[a-f0-9]{64}")
APPS = frozenset(CONNECTORS)
# Apps whose route Workspace answers itself with an authenticated REST passthrough (app_api).
API_APPS = frozenset({"wordpress", "listmonk", "shlink"})


# Seconds Workspace waits for one managed-MCP call. OpenScreen renders video on the CPU and its
# exports can run for many minutes; every other managed app keeps the short default.
CALL_TIMEOUTS = {"openscreen": 1800}
DEFAULT_CALL_TIMEOUT = 30


@dataclass(frozen=True)
class Upstream:
    url: str
    authorization: str = field(repr=False)
    app: str = ""
    timeout: int = DEFAULT_CALL_TIMEOUT
    # The campaign agent this request was authorized for; set only by authorize().
    agent: str = ""
    # For an API_APPS route: the pinned binding whose stored credential app_api attaches.
    binding: dict | None = field(default=None, repr=False, compare=False)


def configured(home: Path) -> bool:
    if not os.environ.get("OMA_CONNECTOR_PRIVATE_DIR"):
        return False
    private_directory(home)
    return True


def sync_env(home: Path) -> dict[str, str]:
    """What a sync subprocess needs to route managed apps and External MCPs.

    Sync routes an API app (Listmonk, WordPress) only once it can read the app inventory, so it needs
    the inventory's address and read key; the provisioning key stays with Workspace.
    """
    if not configured(home):
        return {}
    names = ("OMA_CONNECTOR_PRIVATE_DIR", "OMA_WORKSPACE_PORT", external_mcp.ADMIN_KEY_ENV,
             "OMA_APP_MANAGER_URL", "OMA_APP_MANAGER_INVENTORY_KEY_FILE")
    return {name: os.environ[name] for name in names if name in os.environ}


def upstream(home: Path, binding: dict) -> Upstream | None:
    """Read an operator-owned endpoint for the exact deployment; never route from agent inputs."""
    app = binding["app_id"]
    if app not in APPS:
        return None
    path = private_directory(home) / f"mcp-{binding['deployment_id']}.json"
    raw = _read_private(path)
    if raw is None:
        return None
    try:
        data = json.loads(raw)
        if (not isinstance(data, dict) or set(data) != {"instance_id", "app_id", "url", "authorization"}
                or data["instance_id"] != binding["instance_id"] or data["app_id"] != app):
            raise ValueError
        url, auth = data["url"], data["authorization"]
        parts = urlsplit(url)
        if (not isinstance(url, str) or not parts.hostname or parts.username or parts.password or parts.fragment
                or parts.port == 0 or not parts.path or any(ord(char) < 33 for char in url)
                or (parts.scheme != "https" and not (parts.scheme == "http" and parts.hostname in {"127.0.0.1", "::1"}))
                or not isinstance(auth, str) or len(auth) > 4096 or not auth.isascii()
                or any(ord(char) < 32 or ord(char) == 127 for char in auth)):
            raise ValueError
        return Upstream(url, auth, app, CALL_TIMEOUTS.get(app, DEFAULT_CALL_TIMEOUT))
    except (KeyError, ValueError, TypeError, AttributeError, RecursionError):
        raise ConnectionError("The private managed MCP endpoint is invalid for this app deployment.") from None


def register_upstream(home: Path, binding: dict, url: str, authorization: str) -> Upstream:
    """Record the endpoint the trusted host issued for this exact deployment (OMA-owned apps only).

    Only an explicit Workspace Connect calls this, with values from the host app manager. The
    record is validated by reading it back through upstream(), so it obeys the same rules as an
    operator-written one; an invalid issue restores the previous record.
    """
    app = binding["app_id"]
    if app not in APPS or binding.get("source") != "oma-managed":
        raise ValueError("Only an OMA-managed app deployment can register a managed MCP endpoint.")
    path = private_directory(home) / f"mcp-{binding['deployment_id']}.json"
    previous = _read_private(path)
    record = {"instance_id": binding["instance_id"], "app_id": app, "url": url, "authorization": authorization}
    atomic_write_text(path, json.dumps(record, sort_keys=True), mode=0o600)
    try:
        endpoint = upstream(home, binding)
        if endpoint is None:
            raise ConnectionError("The managed MCP endpoint record could not be read back.")
        return endpoint
    except ConnectionError:
        if previous is None:
            path.unlink(missing_ok=True)
        else:
            atomic_write_text(path, previous, mode=0o600)
        raise


def _api_ready(home: Path, binding: dict) -> bool:
    """An API app is routable once Connect stored a credential for its pinned deployment."""
    from . import app_api

    try:
        app_api.APPS[binding["app_id"]]["resolve"](home, binding)
        return True
    except (ConnectionError, ValueError, OSError):
        return False


def _ready(home: Path, binding: dict) -> bool:
    if binding["app_id"] in API_APPS:
        return _api_ready(home, binding)
    return bool(upstream(home, binding))


def active_bindings(home: Path, campaign: dict) -> dict:
    if not configured(home):
        return {}
    selected = set(selected_ids(campaign))
    return {app: binding for app, binding in saved_bindings(campaign).items()
            if app in selected and binding and _usable(home, campaign["id"], app, binding)}


def default_external_bindings(home: Path) -> dict:
    """Every registered External MCP, keyed for the default agent: registering one gives it to the
    default agent and revoking it takes it away. An OAuth endpoint joins once it is authorized."""
    if not external_mcp.available(home):
        return {}
    return {default_external_key(ident): {"source": "external-mcp", "endpoint_id": ident}
            for ident, entry in external_mcp.entries(home).items()
            if entry.auth != "oauth" or external_mcp_oauth.authorized(home, ident)}


def _default_scope_bindings(home: Path, record: dict) -> dict:
    # Registry-backed bindings replace any saved per-endpoint choice from the old Connect control.
    saved = {key: binding for key, binding in default_tool_bindings(record).items() if not _external_id(binding)}
    return {**saved, **default_external_bindings(home)}


def default_bindings(home: Path, record: dict) -> dict:
    """The default agent's bindings that Workspace can route now."""
    if not configured(home):
        return {}
    return {key: binding for key, binding in _default_scope_bindings(home, record).items()
            if binding and _usable(home, DEFAULT_SCOPE, key, binding)}


def applied_default_external(home: Path) -> dict:
    """The registered External MCP routes the default agent's last sync applied."""
    return {key: binding for key, binding in _access(home, DEFAULT_SCOPE).get("bindings", {}).items()
            if _external_id(binding)}


def _usable(home: Path, scope: str, key: str, binding: dict) -> bool:
    return ((binding["source"] == "oma-managed" and _ready(home, binding))
            or _external_upstream(home, scope, key, binding) is not None)


def _valid_scope(scope: str) -> bool:
    return scope == DEFAULT_SCOPE or matches(IDENTIFIER, scope)


def _external_id(binding: dict | None) -> str:
    ident = binding.get("endpoint_id", "") if binding else ""
    return ident if WORKSPACE_ENDPOINT.fullmatch(ident) else ""


def _selection_path(home: Path, campaign_id: str) -> Path:
    if not _valid_scope(campaign_id):
        raise ValueError("Invalid MCP campaign")
    return private_directory(home) / f"external-selection-{campaign_id}.json"


def _selections(home: Path, campaign_id: str) -> dict:
    raw = _read_private(_selection_path(home, campaign_id), limit=64 * 1024)
    return json.loads(raw) if raw is not None else {}


def record_external_selection(home: Path, campaign_id: str, app: str, binding: dict | None) -> None:
    """Called under the campaign install lock after an authenticated Console Connect."""
    if not external_mcp.available(home):
        return
    selections = _selections(home, campaign_id)
    if ident := _external_id(binding):
        selections[app] = ident
    elif app in selections:
        del selections[app]
    else:
        return
    atomic_write_text(_selection_path(home, campaign_id), json.dumps(selections), mode=0o600)


def _external_upstream(home: Path, campaign_id: str, app: str, binding: dict) -> external_mcp.Entry | None:
    ident = _external_id(binding)
    if not ident or not external_mcp.available(home):
        return None
    if campaign_id == DEFAULT_SCOPE:
        # The owner-only registry is the default agent's approval; there is no per-endpoint selection.
        if default_external_bindings(home).get(app) != binding:
            return None
    elif _selections(home, campaign_id).get(app) != ident:
        return None
    return external_mcp.entries(home).get(ident)


def campaign_routes(campaign_id: str, bindings: dict) -> dict:
    if not bindings:
        return {}
    port = int(os.environ.get("OMA_WORKSPACE_PORT", DEFAULT_WORKSPACE_PORT))
    if not 1024 <= port <= 65535:
        raise ValueError("Invalid managed MCP listener port")
    routes = {}
    for app, binding in bindings.items():
        endpoint_id = _external_id(binding)
        if campaign_id == DEFAULT_SCOPE:
            name = DEFAULT_PREFIX + app
        else:
            name = f"oma-registered-{app}" if endpoint_id else f"oma-{app}"
        path = f"external/{campaign_id}/{app}/{endpoint_id}" if endpoint_id else f"managed/{campaign_id}/{app}"
        routes[name] = {"url": f"http://127.0.0.1:{port}/mcp/{path}",
                        "headers": {"Authorization": "Bearer ${" + KEY_NAME + "}"}, "sampling": {"enabled": False}}
        if app in CALL_TIMEOUTS and not endpoint_id:
            # Hermes must outwait Workspace, or it abandons a long export that is still rendering.
            routes[name]["timeout"] = CALL_TIMEOUTS[app] + 60
    return routes


def _access_path(home: Path, campaign_id: str) -> Path:
    if not _valid_scope(campaign_id):
        raise ValueError("Invalid managed MCP campaign")
    return private_directory(home) / f"mcp-access-{campaign_id}.json"


def _access(home: Path, campaign_id: str) -> dict:
    path = _access_path(home, campaign_id)
    # This file has no app credentials; the bound limits the maximum campaign roster.
    text = _read_private(path, limit=256 * 1024)
    return json.loads(text) if text is not None else {}


def _digest(key: str) -> str:
    return hashlib.sha256(key.encode("ascii")).hexdigest()


def key_for(home: Path, campaign_id: str, agent: str, previous: str | None) -> str:
    if previous and KEY.fullmatch(previous) and _access(home, campaign_id).get("agents", {}).get(_digest(previous)) == agent:
        return previous
    return token_hex(32)


def save_access(home: Path, campaign_id: str, bindings: dict, keys: dict[str, str]) -> None:
    path = _access_path(home, campaign_id)
    state = {"bindings": bindings, "agents": {_digest(raw): agent for agent, raw in keys.items()}}
    current = _access(home, campaign_id)
    if state != current and (bindings or current):
        atomic_write_text(path, json.dumps(state, sort_keys=True), mode=0o600)


def invalidate_binding(home: Path, campaign_id: str, app: str) -> None:
    """Require a new full sync after reconnect, even to the same deployment."""
    if not configured(home):
        return
    record = _access(home, campaign_id)
    if app in record.get("bindings", {}):
        del record["bindings"][app]
        atomic_write_text(_access_path(home, campaign_id), json.dumps(record, sort_keys=True), mode=0o600)


def key_matches(home: Path, campaign_id: str, key: str, binding: dict) -> str | None:
    return _route_key_matches(home, campaign_id, key, binding["app_id"], binding)


def _route_key_matches(home: Path, campaign_id: str, key: str, app: str, binding: dict) -> str | None:
    if not KEY.fullmatch(key):
        return None
    record = _access(home, campaign_id)
    if record.get("bindings", {}).get(app) != binding:
        return None
    return record.get("agents", {}).get(_digest(key))


def _authorized_binding(home: Path, campaign_id: str, app: str, key: str) -> dict | None:
    authorized = _authorized(home, campaign_id, app, key)
    return authorized[0] if authorized else None


def _authorized(home: Path, campaign_id: str, app: str, key: str) -> tuple[dict, str] | None:
    """The scope's live binding for app, and the agent the key belongs to."""
    if not configured(home) or not _valid_scope(campaign_id):
        return None
    workspace = _member(home, "oma")
    if campaign_id == DEFAULT_SCOPE:
        record = read_mapping(_member(_member(_member(workspace, "agents"), "default"), "config.yaml"))
        if record.get("id") != "default" or record.get("campaign_id") is not None:
            return None
        binding = _default_scope_bindings(home, record).get(app)
        if binding and _route_key_matches(home, campaign_id, key, app, binding) == "default":
            return binding, "default"
        return None
    folder = _member(_member(workspace, "campaigns"), campaign_id)
    campaign = read_mapping(_member(folder, "config.yaml"))
    if (campaign.get("id") != campaign_id or campaign.get("installation_state") != "installed"
            or app not in selected_ids(campaign)):
        return None
    binding = saved_bindings(campaign).get(app)
    if not binding:
        return None
    agent = _route_key_matches(home, campaign_id, key, app, binding)
    if not agent or agent not in campaign.get("agents", ()):
        return None
    if not named_profile_is_live(_member(_member(home, "profiles"), agent)):
        return None
    record = _member(_member(workspace, "agents"), agent)
    if read_mapping(_member(record, "config.yaml")).get("campaign_id") != campaign_id:
        return None
    return binding, agent


def authorize(home: Path, campaign_id: str, app: str, key: str) -> Upstream | None:
    if app in APPS and (authorized := _authorized(home, campaign_id, app, key)):
        binding, agent = authorized
        if binding["source"] == "oma-managed" and binding["app_id"] == app:
            _managed_target(binding, app, app)
            if app in API_APPS:
                return Upstream("", "", app, agent=agent, binding=binding) if _api_ready(home, binding) else None
            endpoint = upstream(home, binding)
            return replace(endpoint, agent=agent) if endpoint else None
    return None


def authorize_external(home: Path, campaign_id: str, app: str, endpoint_id: str, key: str) -> external_mcp.Entry | None:
    if binding := _authorized_binding(home, campaign_id, app, key):
        if _external_id(binding) == endpoint_id:
            return _external_upstream(home, campaign_id, app, binding)
    return None
