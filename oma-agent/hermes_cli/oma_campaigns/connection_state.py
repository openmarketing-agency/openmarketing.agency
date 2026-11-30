"""Canonical saved campaign integration selections and managed routing policy."""

from collections.abc import Mapping
from hashlib import sha256
import json
import re

from hermes_cli.oma_campaigns.integrations import canonical_integration_id, integration_catalog

CONNECTIONS = "integration_connections"
APPLIED = "integration_connections_applied"
CUSTOM_PREFIX = "oma-custom-"
EXTERNAL_PREFIX = "oma-external-"
IDENTIFIER = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
INSTANCE = re.compile(r"inst_[a-f0-9]{12}")
DEPLOYMENT = re.compile(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}")
CONNECTORS = {"wordpress", "listmonk"}
MIXED_SOURCE_ERROR = "This campaign needs a scoped Composio router before it can combine Composio with another source or an explicit disconnect."
_FIELDS = {
    "oma-managed": {"instance_id": INSTANCE, "app_id": IDENTIFIER, "deployment_id": DEPLOYMENT},
    "composio": {},
    "external-mcp": {"endpoint_id": IDENTIFIER},
}


def matches(pattern: re.Pattern, value: object) -> bool:
    return isinstance(value, str) and len(value) <= 64 and bool(pattern.fullmatch(value))


def parse_binding(value: object) -> dict | None:
    if value is None:
        return None
    if not isinstance(value, Mapping):
        raise ValueError("Choose a valid integration binding by ID.")
    source = value.get("source")
    fields = _FIELDS.get(source) if isinstance(source, str) else None
    if fields is None or set(value) != {"source", *fields} or any(
        not matches(pattern, value[key]) for key, pattern in fields.items()
    ):
        raise ValueError("Choose a valid integration binding by ID. URLs and credentials do not belong in the binding.")
    return dict(value)


def selected_ids(campaign: Mapping) -> list[str]:
    selected = campaign.get("integrations", [])
    return list(dict.fromkeys(canonical_integration_id(key) for key in selected if matches(IDENTIFIER, key))) \
        if isinstance(selected, list) else []


def saved_bindings(campaign: Mapping) -> dict:
    raw = campaign.get(CONNECTIONS, {})
    if not isinstance(raw, Mapping):
        raise ValueError("The saved integration connections must map integration IDs to bindings.")
    bindings = {}
    for key, binding in raw.items():
        if not matches(IDENTIFIER, key):
            raise ValueError("The saved integration connections have an invalid integration ID.")
        key = canonical_integration_id(key)
        if key in bindings:
            raise ValueError("The saved integration connections contain duplicate aliases.")
        bindings[key] = parse_binding(binding)
    return bindings


def effective_sources(campaign: Mapping) -> dict[str, str | None]:
    bindings = saved_bindings(campaign)
    catalog = integration_catalog()
    return {key: (bindings[key]["source"] if bindings[key] else None) if key in bindings else (
        "composio" if catalog.get(key, {}).get("composio") else "legacy-mcp"
    ) for key in selected_ids(campaign)}


def route_digest(campaign: Mapping) -> str:
    bindings = saved_bindings(campaign)
    data = {key: {"source": source, "binding": bindings.get(key)}
            for key, source in effective_sources(campaign).items()}
    return sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()


def routing_applied(campaign: Mapping) -> bool:
    return CONNECTIONS not in campaign or campaign.get(APPLIED) == route_digest(campaign)


def validate_routing(campaign: Mapping) -> dict[str, str | None]:
    sources = effective_sources(campaign)
    catalog = integration_catalog()
    for key, binding in saved_bindings(campaign).items():
        if key not in sources or binding is None:
            continue
        if binding["source"] == "composio" and not catalog.get(key, {}).get("composio"):
            raise ValueError("The selected integration has no Composio toolkit.")
        if binding["source"] == "oma-managed" and (key not in CONNECTORS or binding["app_id"] != key
                                                     or not catalog.get(key, {}).get("local")):
            raise ValueError("The selected integration has no OMA-managed connector for that app.")
    if CONNECTIONS in campaign and "composio" in sources.values() and set(sources.values()) != {"composio"}:
        # The current search/execute router can expose toolkits beyond those requested.
        # Do not admit it when it could bypass a local/external choice or disconnect.
        raise ValueError(MIXED_SOURCE_ERROR)
    return sources


def _composio_server(name: str, server: Mapping) -> bool:
    url = server.get("url")
    return name.casefold() == "composio" or (
        isinstance(url, str) and bool(re.match(r"https://(?:backend\.composio\.dev/tool_router/|connect\.composio\.dev/)", url, re.I))
    )


def routed_servers(campaign: Mapping, servers: Mapping, *, managed: bool = True) -> dict:
    if CONNECTIONS not in campaign:
        return dict(servers)
    sources = validate_routing(campaign)
    bindings = saved_bindings(campaign)
    effective = {
        name: config for name, config in servers.items()
        if not (name.startswith(EXTERNAL_PREFIX) and "oma_approved_endpoint" in config)
        and ("composio" in sources.values() or not _composio_server(name, config))
        and not (name.startswith(CUSTOM_PREFIX) and canonical_integration_id(name[len(CUSTOM_PREFIX):]) in bindings)
    }
    if managed:
        for key, source in sources.items():
            if source == "external-mcp":
                if EXTERNAL_PREFIX + key in effective:
                    raise ValueError("An operator MCP server conflicts with a managed integration name.")
                effective[EXTERNAL_PREFIX + key] = {"oma_approved_endpoint": bindings[key]["endpoint_id"]}
    return effective


def role_routing(campaign: dict, resolved: dict, record: dict, native: dict) -> tuple[dict, dict]:
    if CONNECTIONS not in campaign:
        return resolved, resolved
    managed = routed_servers(campaign, resolved.get("mcp_servers", {}))
    previous = record.get("effective", {}).get("mcp_servers", {})
    unmanaged = {name: server for name, server in native.get("mcp_servers", {}).items()
                 if name not in previous or server != previous[name]}
    unmanaged = routed_servers(campaign, unmanaged, managed=False)
    if any(name.startswith(EXTERNAL_PREFIX) and name in managed for name in unmanaged):
        raise ValueError("An operator MCP server conflicts with a managed external integration name.")
    servers = {**unmanaged, **managed}
    return {**resolved, "mcp_servers": servers}, {**resolved, "mcp_servers": managed}
