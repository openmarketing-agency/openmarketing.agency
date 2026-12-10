"""Canonical saved campaign integration selections and managed routing policy."""

from collections.abc import Mapping
from datetime import datetime
from hashlib import sha256
import json
import re

from hermes_cli.oma_campaigns.integrations import canonical_integration_id, integration_catalog
from tools.mcp_approved_http import POLICY_KEY, approved_https_url, checked_auth_refs, load_endpoints

CONNECTIONS = "integration_connections"
APPLIED = "integration_connections_applied"
# The tools ({id: source}) the plan was last reviewed against, and when.
PLAN_TOOLS = "plan_tools_reviewed"
PLAN_TOOLS_AT = "plan_tools_reviewed_at"
EXTERNAL_PREFIX = "oma-external-"
# The default agent's own Workspace routes. Campaigns inherit only its Composio router, never these.
DEFAULT_PREFIX = "oma-default-"
# MCP servers that belong to one profile and are never copied or inherited between profiles.
PRIVATE_PREFIXES = (EXTERNAL_PREFIX, "oma-custom-", DEFAULT_PREFIX)
MANAGED_MCP = "_oma_managed_mcp_servers"
IDENTIFIER = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
WORKSPACE_ENDPOINT = re.compile(r"workspace_[a-f0-9]{32}")
EXTERNAL_ENDPOINT = re.compile(rf"(?:{IDENTIFIER.pattern}|{WORKSPACE_ENDPOINT.pattern})")
INSTANCE = re.compile(r"inst_[a-f0-9]{12}")
DEPLOYMENT = re.compile(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}")
CONNECTORS = {"wordpress", "listmonk", "ghost", "umami", "openscreen", "shlink"}
COMPOSIO = "composio"
_FIELDS = {
    "oma-managed": {"instance_id": INSTANCE, "app_id": IDENTIFIER, "deployment_id": DEPLOYMENT},
    "composio": {},
    "external-mcp": {"endpoint_id": EXTERNAL_ENDPOINT},
}


def default_composio_router(record: Mapping) -> tuple[bool, Mapping | None]:
    """Distinguish a managed or explicitly cleared router from unmanaged native settings."""
    connections = record.get(CONNECTIONS)
    if isinstance(connections, Mapping) and COMPOSIO in connections:
        binding = connections[COMPOSIO]
        if not isinstance(binding, Mapping):
            return True, None
        return True, {key: binding[key] for key in ("url", "headers") if key in binding}
    return "composio_router" in record, record.get("composio_router")


def default_tool_bindings(record: Mapping) -> dict:
    """The default agent's own app and External MCP bindings; its Composio entry is the router."""
    connections = record.get(CONNECTIONS, {})
    if isinstance(connections, Mapping):
        connections = {key: value for key, value in connections.items() if key != COMPOSIO}
    return saved_bindings({CONNECTIONS: connections})


def default_external_key(endpoint_id: str) -> str:
    """The default agent's connection key for an External MCP endpoint."""
    if WORKSPACE_ENDPOINT.fullmatch(endpoint_id):
        return "ext-" + endpoint_id.removeprefix("workspace_")[:12]
    return "ext-" + endpoint_id


def matches(pattern: re.Pattern, value: object) -> bool:
    return isinstance(value, str) and len(value) <= 64 and bool(pattern.fullmatch(value))


def parse_binding(value: object) -> dict | None:
    if value is None:
        return None
    if not isinstance(value, Mapping):
        raise ValueError("Choose a valid integration binding by ID.")
    source = value.get("source")
    if source == "external-mcp" and set(value) in ({"source", "url"}, {"source", "url", "headers"}):
        url = value["url"]
        if not approved_https_url(url, (url,)):
            raise ValueError("Inline External MCP requires an exact operator-approved HTTPS URL.")
        return {**value, **({"headers": checked_auth_refs(value["headers"])} if "headers" in value else {})}
    fields = _FIELDS.get(source) if isinstance(source, str) else None
    if fields is None or set(value) != {"source", *fields} or any(
        not matches(pattern, value[key]) for key, pattern in fields.items()
    ):
        raise ValueError("Choose a valid integration binding. Use an endpoint ID or an inline External MCP URL, not both.")
    return dict(value)


def inline_endpoint_id(url: str, endpoints: Mapping) -> str | None:
    matching = [name for name, endpoint in endpoints.items() if endpoint.url == url]
    return matching[0] if len(matching) == 1 else None


def inline_mcp_server(binding: Mapping) -> dict:
    url = binding["url"]
    ident = inline_endpoint_id(url, load_endpoints())
    if not ident:
        raise ValueError("Inline External MCP requires exactly one matching operator-approved HTTPS URL.")
    headers = checked_auth_refs(binding.get("headers", {}), ident)
    return {POLICY_KEY: ident, "url": url, **({"headers": headers} if headers else {})}


def selected_ids(campaign: Mapping) -> list[str]:
    selected = campaign.get("integrations", [])
    return list(dict.fromkeys(canonical_integration_id(key) for key in selected if matches(IDENTIFIER, key))) \
        if isinstance(selected, list) else []


def saved_bindings(campaign: Mapping) -> dict:
    """Expand the shared Composio entry to per-app bindings for internal consumers."""
    raw = campaign.get(CONNECTIONS, {})
    if not isinstance(raw, Mapping):
        raise ValueError("The saved integration connections must map integration IDs to bindings.")
    bindings = {}
    for key, binding in raw.items():
        if key == COMPOSIO:
            if (not isinstance(binding, Mapping) or set(binding) != {"source", "integrations"}
                    or binding["source"] != COMPOSIO or not isinstance(binding["integrations"], list)
                    or not binding["integrations"]):
                raise ValueError("The shared Composio connection needs a list of integration IDs.")
            for member in binding["integrations"]:
                _add_binding(bindings, member, {"source": COMPOSIO})
            continue
        _add_binding(bindings, key, binding)
    return bindings


def _add_binding(bindings: dict, key: object, binding: object) -> None:
    if not isinstance(key, str) or not matches(IDENTIFIER, key) or key == COMPOSIO:
        raise ValueError("The saved integration connections have an invalid integration ID.")
    key = canonical_integration_id(key)
    if key in bindings:
        raise ValueError("The saved integration connections contain duplicate integration IDs.")
    bindings[key] = parse_binding(binding)


def pack_bindings(bindings: Mapping) -> dict:
    """Write one shared Composio route and retain explicit disconnects."""
    result = {}
    composio = []
    for key, binding in bindings.items():
        if binding and binding["source"] == COMPOSIO:
            composio.append(key)
        else:
            result[key] = binding
    if composio:
        result[COMPOSIO] = {"source": COMPOSIO, "integrations": sorted(composio)}
    return result


def effective_sources(campaign: Mapping) -> dict[str, str | None]:
    bindings = saved_bindings(campaign)
    return {key: (bindings[key]["source"] if bindings.get(key) else None) for key in selected_ids(campaign)}


def route_digest(campaign: Mapping) -> str:
    bindings = saved_bindings(campaign)
    data = {key: {"source": source, "binding": bindings.get(key)}
            for key, source in effective_sources(campaign).items()}
    return sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()


def routing_applied(campaign: Mapping) -> bool:
    return CONNECTIONS not in campaign or campaign.get(APPLIED) == route_digest(campaign)


def plan_review_fields(campaign: Mapping, now: datetime) -> dict:
    """Mark the campaign's plan as reviewed against the tools it selects now."""
    return {PLAN_TOOLS: effective_sources(campaign), PLAN_TOOLS_AT: now.isoformat(timespec="seconds")}


def validate_routing(campaign: Mapping) -> dict[str, str | None]:
    sources = effective_sources(campaign)
    catalog = integration_catalog()
    for key, binding in saved_bindings(campaign).items():
        if key not in sources:
            raise ValueError("Declare each connection in the campaign's integrations list.")
        if binding is None:
            continue
        if binding["source"] == "composio" and not catalog.get(key, {}).get("composio"):
            raise ValueError("The selected integration has no Composio toolkit.")
        if binding["source"] == "oma-managed" and (key not in CONNECTORS or binding["app_id"] != key
                                                     or not catalog.get(key, {}).get("local")):
            raise ValueError("The selected integration has no OMA-managed connector for that app.")
    return sources


def _composio_server(name: str, server: Mapping) -> bool:
    url = server.get("url")
    return name.casefold() == "composio" or (
        isinstance(url, str) and bool(re.match(r"https://(?:backend\.composio\.dev/tool_router/|connect\.composio\.dev/)", url, re.IGNORECASE))
    )


def routed_servers(campaign: Mapping, servers: Mapping, *, managed: bool = True) -> dict:
    if CONNECTIONS not in campaign:
        return dict(servers)
    sources = validate_routing(campaign)
    bindings = saved_bindings(campaign)
    effective = {
        name: config for name, config in servers.items()
        if not name.startswith(PRIVATE_PREFIXES)
        and ("composio" in sources.values() or not _composio_server(name, config))
    }
    if managed:
        for key, source in sources.items():
            if source == "external-mcp":
                binding = bindings[key]
                if WORKSPACE_ENDPOINT.fullmatch(binding.get("endpoint_id", "")):
                    # Only Workspace can grant this binding during a full campaign sync.
                    continue
                if EXTERNAL_PREFIX + key in effective:
                    raise ValueError("An operator MCP server conflicts with a managed integration name.")
                effective[EXTERNAL_PREFIX + key] = inline_mcp_server(binding) if "url" in binding else {
                    POLICY_KEY: binding["endpoint_id"],
                }
    return effective


def _role_connections(campaign: Mapping | None, agent: Mapping) -> dict:
    if campaign is None and agent.get("id") == "default":
        connections = agent.get(CONNECTIONS)
        if isinstance(connections, Mapping) and COMPOSIO in connections:
            # The default agent's connection defines the router, not an app selection.
            others = {key: value for key, value in connections.items() if key != COMPOSIO}
            agent = {CONNECTIONS: others} if others else {}
    overrides = saved_bindings(agent)
    if campaign is None:
        return {"integrations": list(overrides), **({CONNECTIONS: overrides} if CONNECTIONS in agent else {})}
    allowed = saved_bindings(campaign)
    combined = dict(allowed)
    for key, binding in overrides.items():
        original = allowed.get(key)
        # A stale role override must not re-enable a router the campaign did not select.
        if binding and binding["source"] == COMPOSIO and binding != original:
            continue
        if binding and binding != original and any(item and "url" in item for item in (original, binding)):
            raise ValueError("Set the inline External MCP destination in the campaign YAML, not in an agent override.")
        # Private credentials and publishing approvals are tied to the campaign's
        # exact managed destination, never to an agent-authored replacement.
        if binding != original and any(item and (
            item["source"] == "oma-managed" or WORKSPACE_ENDPOINT.fullmatch(item.get("endpoint_id", ""))
        ) for item in (original, binding)):
            raise ValueError("Change private MCP connections in Campaign → Tools, not in an agent override.")
        combined[key] = binding
    return {**campaign, CONNECTIONS: combined}


def role_routing(campaign: Mapping | None, defaults: Mapping, record: Mapping, native: Mapping) -> dict:
    """Compile bindings into the native profile without copying authored selections."""
    routes = _role_connections(campaign, record)
    managed = routed_servers(routes, defaults)
    previous = set(native.get(MANAGED_MCP, []))
    unmanaged = {name: server for name, server in native.get("mcp_servers", {}).items()
                 if name not in previous and not name.startswith(PRIVATE_PREFIXES)}
    if campaign is None and record.get("id") == "default":
        configured, router = default_composio_router(record)
        if configured:
            unmanaged.pop(COMPOSIO, None)
            if router is not None:
                managed[COMPOSIO] = router
    unmanaged = routed_servers(routes, unmanaged, managed=False)
    servers = {**unmanaged, **managed}
    return {
        **({"mcp_servers": servers} if servers or defaults or "mcp_servers" in native else {}),
        **({MANAGED_MCP: sorted(managed)} if managed or MANAGED_MCP in native else {}),
    }
