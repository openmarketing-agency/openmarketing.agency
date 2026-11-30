"""Private managed MCP routing and campaign bearer records."""

import hashlib
import json
import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from secrets import token_hex
from urllib.parse import urlsplit

from hermes_cli.oma_campaigns.connection_state import CONNECTORS, IDENTIFIER, matches, saved_bindings, selected_ids
from hermes_cli.oma_campaigns.source import _member, read_mapping
from hermes_constants import named_profile_is_live
from utils import atomic_write_text

from .integration_bindings import _managed_target, _read_private
from .wordpress_journal import private_directory

KEY_NAME = "OMA_MCP_KEY"
PATH = re.compile(r"/mcp/managed/([a-z0-9][a-z0-9_-]{0,63})/([a-z0-9-]{1,64})")
KEY = re.compile(r"[a-f0-9]{64}")
APPS = frozenset(CONNECTORS)


@dataclass(frozen=True)
class Upstream:
    url: str
    authorization: str = field(repr=False)


def configured(home: Path) -> bool:
    if not os.environ.get("OMA_CONNECTOR_PRIVATE_DIR"):
        return False
    private_directory(home)
    return True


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
        return Upstream(url, auth)
    except (KeyError, ValueError, TypeError, AttributeError, RecursionError):
        raise ConnectionError("The private managed MCP endpoint is invalid for this app deployment.") from None


def active_bindings(home: Path, campaign: dict) -> dict:
    if not configured(home):
        return {}
    selected = set(selected_ids(campaign))
    return {app: binding for app, binding in saved_bindings(campaign).items()
            if app in selected and binding and binding["source"] == "oma-managed" and upstream(home, binding)}


def campaign_routes(campaign_id: str, bindings: dict) -> dict:
    if not bindings:
        return {}
    port = int(os.environ.get("OMA_WORKSPACE_PORT", "8643"))
    if not 1024 <= port <= 65535:
        raise ValueError("Invalid managed MCP listener port")
    return {f"oma-{app}": {
        "url": f"http://127.0.0.1:{port}/mcp/managed/{campaign_id}/{app}",
        "headers": {"Authorization": "Bearer ${" + KEY_NAME + "}"},
        "sampling": {"enabled": False},
    } for app in bindings}


def _access_path(home: Path, campaign_id: str) -> Path:
    if not matches(IDENTIFIER, campaign_id):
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
    if not KEY.fullmatch(key):
        return None
    record = _access(home, campaign_id)
    if record.get("bindings", {}).get(binding["app_id"]) != binding:
        return None
    return record.get("agents", {}).get(_digest(key))


def authorize(home: Path, campaign_id: str, app: str, key: str) -> Upstream | None:
    if not configured(home) or app not in APPS or not matches(IDENTIFIER, campaign_id):
        return None
    workspace = _member(home, "oma")
    folder = _member(_member(workspace, "campaigns"), campaign_id)
    campaign = read_mapping(_member(folder, "config.yaml"))
    if (campaign.get("id") != campaign_id or campaign.get("installation_state") != "installed"
            or app not in selected_ids(campaign)):
        return None
    binding = saved_bindings(campaign).get(app)
    if not binding or binding["source"] != "oma-managed" or binding["app_id"] != app:
        return None
    agent = key_matches(home, campaign_id, key, binding)
    if not agent or agent not in campaign.get("agents", ()):
        return None
    if not named_profile_is_live(_member(_member(home, "profiles"), agent)):
        return None
    record = _member(_member(workspace, "agents"), agent)
    if read_mapping(_member(record, "config.yaml")).get("campaign_id") != campaign_id:
        return None
    _managed_target(binding, app, app)
    return upstream(home, binding)
