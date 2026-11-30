from threading import Lock

import pytest
from hermes_yaml import safe_dump, safe_load

from tests.oma_campaign_fixtures import bundle
from hermes_cli.oma_workspace import server

DEPLOYMENT = "74f98ef1-888f-4fb8-ad4e-89eb1c38ff1c"
BINDING = {"source": "oma-managed", "instance_id": "inst_0123456789ab", "app_id": "wordpress",
           "deployment_id": DEPLOYMENT}


@pytest.fixture
def campaign(tmp_path):
    root = tmp_path / "hermes" / "oma"
    path = root / "campaigns" / "test" / "config.yaml"
    path.parent.mkdir(parents=True)
    path.write_text(safe_dump({"id": "test", "name": "Test", "integrations": ["wordpress-com"]}))
    return root, path


def test_disconnect_is_explicit_and_revision_checked(campaign):
    root, path = campaign
    original = server.campaign_tool_connections(root, "test")
    result = server.update_campaign_integration_connection(root, "test", {
        "revision": original["revision"], "integration_id": "wordpress-com", "binding": None,
    }, Lock())
    assert result["revision"] != original["revision"]
    assert safe_load(path.read_text())["integration_connections"] == {"wordpress": None}
    assert safe_load(path.read_text())["integrations"] == ["wordpress"]
    current = server.campaign_tool_connections(root, "test")
    assert current["integrations"][0]["binding"] is None
    assert not current["integrations"][0]["applied"]
    with pytest.raises(server.WorkspaceError) as stale:
        server.update_campaign_integration_connection(root, "test", {
            "revision": original["revision"], "integration_id": "wordpress", "binding": None,
        }, Lock())
    assert stale.value.status == 409


def test_wordpress_credentials_are_private_and_target_is_exact(campaign, tmp_path, monkeypatch):
    from hermes_cli.oma_workspace import integration_bindings as bindings

    root, path = campaign
    private = tmp_path / "connector-private"
    private.mkdir(mode=0o700)
    monkeypatch.setenv("OMA_CONNECTOR_PRIVATE_DIR", str(private))
    active = {"deployment_id": DEPLOYMENT, "deployment_name": "Company Blog", "state": "running",
              "url": "https://blog.example.com"}
    inventory = {"initialized": True, "instance_id": BINDING["instance_id"],
                 "apps": [{"app_id": "wordpress", "deployment": active}]}
    monkeypatch.setattr(bindings, "load_inventory", lambda: inventory)
    password = "fixture-application-password"
    verified = []
    monkeypatch.setattr(bindings, "probe_wordpress", lambda *args: verified.append(args))
    before = server.campaign_tool_connections(root, "test")
    server.update_campaign_integration_connection(root, "test", {
        "revision": before["revision"], "integration_id": "wordpress", "binding": BINDING,
        "credentials": {"username": "publisher", "application_password": password},
    }, Lock())
    resolved = bindings.resolve_wordpress(root.parent, BINDING)
    assert resolved == {"deployment_name": "Company Blog", "url": active["url"],
                        "username": "publisher", "application_password": password}
    assert verified == [(active["url"], "publisher", password)]
    assert password not in path.read_text()
    assert password not in str(server.campaign_tool_connections(root, "test"))
    assert server.app_deployment_usage(root, DEPLOYMENT) == {"campaigns": [{"id": "test", "name": "Test"}]}
    active["deployment_id"] = "0ba41d54-aa5f-4a75-9251-ac967b195f54"
    with pytest.raises(ConnectionError, match="replaced"):
        bindings.resolve_wordpress(root.parent, BINDING)
    assert server.campaign_tool_connections(root, "test")["integrations"][0]["local_status"] == "replaced"


def test_explicit_routing_suppresses_inheritance_and_blocks_mixed_sources(tmp_path):
    from hermes_cli.config import atomic_config_write
    from hermes_cli.oma_campaigns.connection_state import role_routing
    from hermes_cli.oma_campaigns.defaults import snapshot

    atomic_config_write(tmp_path / "config.yaml", {"mcp_servers": {
        "composio": {"url": "https://backend.composio.dev/tool_router/v3/router/mcp"},
        "operator": {"url": "https://tools.example.com/mcp"},
    }})
    legacy, _ = snapshot(tmp_path, {"integrations": ["wordpress-com"]})
    assert "composio" in legacy["mcp_servers"]
    explicit = {"integrations": ["wordpress-com"], "integration_connections": {"wordpress": None}}
    defaults, _ = snapshot(tmp_path, explicit)
    routed = role_routing(explicit, defaults["mcp_servers"], {}, {})
    assert set(routed["mcp_servers"]) == {"operator"}
    with pytest.raises(ValueError, match="scoped Composio router"):
        role_routing({**explicit, "integrations": ["wordpress-com", "github"]}, defaults["mcp_servers"], {}, {})


def test_sync_reports_applied_and_preserves_unrelated_profile_servers(bundle):
    from hermes_cli.config import atomic_config_replace, read_user_config_raw
    from hermes_cli.oma_campaigns.source import read_mapping
    from hermes_cli.oma_campaigns.sync import sync_campaign

    home, source, main = bundle
    path = source / "campaigns/demo/config.yaml"
    composio = {"url": "https://backend.composio.dev/tool_router/v3/router/mcp"}
    atomic_config_replace(home / "config.yaml", {"mcp_servers": {"composio": composio}})
    atomic_config_replace(path, {**read_mapping(path), "integrations": ["wordpress-com"]})
    assert main(["install", "demo"]) == 0
    profile = home / "profiles/demo__publisher/config.yaml"
    native = read_user_config_raw(profile)
    assert native["mcp_servers"] == {"composio": composio}
    operator = {"url": "https://operator.example.test/mcp"}
    atomic_config_replace(profile, {**native, "mcp_servers": {**native["mcp_servers"], "manual": operator}})
    before = server.campaign_tool_connections(source, "demo")
    server.update_campaign_integration_connection(source, "demo", {
        "revision": before["revision"], "integration_id": "wordpress", "binding": None,
    }, Lock())
    assert not server.campaign_tool_connections(source, "demo")["integrations"][0]["applied"]
    sync_campaign(home, "demo")
    synced = read_user_config_raw(profile)
    assert synced["mcp_servers"] == {"manual": operator}
    assert "mcp-composio" not in synced["agent"]["enabled_toolsets"]
    assert "mcp-manual" in synced["agent"]["enabled_toolsets"]
    assert server.campaign_tool_connections(source, "demo")["integrations"][0]["applied"]


def test_wordpress_target_pins_only_localhost_http():
    from hermes_cli.oma_workspace.integration_bindings import wordpress_request_target

    assert wordpress_request_target("http://wordpress.oma.localhost:8075", "/wp/v2/users/me") == (
        "http://127.0.0.1:8075/", {"rest_route": "/wp/v2/users/me"}, {"Host": "wordpress.oma.localhost:8075"},
    )
    assert wordpress_request_target("https://blog.example.com/site", "/wp/v2/posts/25") == (
        "https://blog.example.com/site/", {"rest_route": "/wp/v2/posts/25"}, {},
    )
    for origin in ("http://blog.example.com", "http://127.0.0.1", "http://wordpress.localhost.example.com"):
        with pytest.raises(ValueError, match="HTTPS site or a loopback"):
            wordpress_request_target(origin, "/wp/v2/users/me")


def test_external_mcp_registry_is_optional_but_refuses_writable_or_symlinked_configuration(tmp_path, monkeypatch):
    from tools.mcp_approved_http import load_endpoints

    path = tmp_path / "registry.json"
    monkeypatch.setenv("OMA_EXTERNAL_MCP_ENDPOINTS_FILE", str(path))
    assert load_endpoints() == {}
    path.write_text("{}")
    path.chmod(0o666)
    with pytest.raises(ValueError, match="registry"):
        load_endpoints()
    path.chmod(0o644)
    link = path.with_name("link.json")
    link.symlink_to(path)
    monkeypatch.setenv("OMA_EXTERNAL_MCP_ENDPOINTS_FILE", str(link))
    with pytest.raises(ValueError, match="registry"):
        load_endpoints()


def test_external_mcp_transport_pins_destination_and_revokes_live_client(tmp_path, monkeypatch):
    import json
    import anyio
    import httpx2
    from tools.mcp_approved_http import approved_http_client, load_endpoints

    path = tmp_path / "registry.json"
    monkeypatch.setenv("OMA_EXTERNAL_MCP_ENDPOINTS_FILE", str(path))
    url = "https://external.example.test/mcp"
    path.write_text(json.dumps({"docs": {"name": "Docs", "url": url, "ip": "1.1.1.1"}}))
    seen = []

    def respond(request):
        seen.append((request.url.host, request.headers["Host"], request.extensions["sni_hostname"]))
        return httpx2.Response(302, headers={"Location": "https://other.example.test/mcp"})

    async def check():
        async with approved_http_client(httpx2, "docs", load_endpoints()["docs"],
                                        transport=httpx2.MockTransport(respond)) as client:
            with pytest.raises(httpx2.RequestError, match="redirects"):
                await client.post(url)
            with pytest.raises(httpx2.RequestError, match="no longer approved"):
                await client.get(url + "/other")
            path.write_text("{}")
            with pytest.raises(httpx2.RequestError, match="no longer approved"):
                await client.post(url)

    anyio.run(check)
    assert seen == [("1.1.1.1", "external.example.test", "external.example.test")]


def test_inventory_uses_only_the_dedicated_bridge_key_and_never_follows_redirects(tmp_path, monkeypatch):
    import json
    from http.server import BaseHTTPRequestHandler, HTTPServer
    from threading import Thread

    from hermes_cli.oma_workspace.integration_bindings import load_inventory

    token = "8" * 64
    key_file = tmp_path / "inventory.key"
    key_file.write_text(token)
    hits = []
    inventory = {"instance_id": BINDING["instance_id"], "initialized": True, "apps": [
        {"app_id": "wordpress", "deployment": None, "installable": True},
    ]}

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            hits.append((self.path, self.headers.get("Authorization")))
            self.send_response(200 if len(hits) == 1 else 307)
            self.send_header("Location", "/not-inventory")
            self.end_headers()
            if len(hits) == 1:
                self.wfile.write(json.dumps(inventory).encode())

    with HTTPServer(("127.0.0.1", 0), Handler) as bridge:
        monkeypatch.setenv("OMA_APP_MANAGER_URL", f"http://127.0.0.1:{bridge.server_port}")
        monkeypatch.setenv("OMA_APP_MANAGER_INVENTORY_KEY_FILE", str(key_file))
        thread = Thread(target=bridge.serve_forever, daemon=True)
        thread.start()
        try:
            assert load_inventory() == inventory
            with pytest.raises(ConnectionError, match="inventory"):
                load_inventory()
            assert hits == [("/apps", f"Bearer {token}")] * 2
        finally:
            bridge.shutdown()
            thread.join()


def test_selected_composio_failure_does_not_hide_running_wordpress(campaign, monkeypatch):
    from hermes_cli.oma_workspace import integration_bindings as bindings

    root, path = campaign
    path.write_text(safe_dump({"id": "test", "integrations": ["wordpress-com", "github"],
                               "integration_connections": {"wordpress": None}}))
    default = root / "agents/default/config.yaml"
    default.parent.mkdir(parents=True)
    default.write_text(safe_dump({"id": "default", "composio_router": {
        "url": "https://backend.composio.dev/tool_router/id/mcp", "headers": {"x-api-key": "${COMPOSIO_API_KEY}"},
    }}))
    (root.parent / ".env").write_text("COMPOSIO_API_KEY=ak_fixture\n")
    monkeypatch.setattr(bindings, "load_inventory", lambda: {"initialized": True, "instance_id": BINDING["instance_id"],
        "apps": [{"app_id": "wordpress", "deployment": {"deployment_id": DEPLOYMENT, "state": "running",
                  "deployment_name": "Blog", "url": "https://blog.example.test"}}]})

    def unavailable(_url, _headers, toolkits):
        assert toolkits == ["github"]
        raise server.MCPCheckError("Unavailable")

    monkeypatch.setattr(server, "toolkit_connections", unavailable)
    result = server.campaign_tool_connections(root, "test")
    assert result["configured"] and result["connections"] == {}
    rows = {row["id"]: row for row in result["integrations"]}
    assert rows["wordpress"]["local_status"] == "running"
    assert rows["wordpress"]["composio_status"] == "not-selected"
    assert rows["github"]["composio_status"] == "unavailable"


def test_external_mcp_runtime_uses_same_policy_as_probes(tmp_path, monkeypatch):
    import json
    import anyio
    from tools import mcp_approved_http as policy
    from tools.mcp_tool import MCPServerTask, sdk_httpx

    path = tmp_path / "registry.json"
    monkeypatch.setenv("OMA_EXTERNAL_MCP_ENDPOINTS_FILE", str(path))
    path.write_text(json.dumps({"docs": {"name": "Docs", "url": "https://docs.example.test/mcp", "ip": "1.1.1.1"}}))
    client_factory = policy.approved_http_client
    httpx = sdk_httpx()
    seen = []

    def respond(request):
        assert request.url.host == "1.1.1.1"
        assert request.headers["Host"] == "docs.example.test"
        assert "Authorization" not in request.headers
        if request.method == "GET":  # Optional SSE notification stream.
            return httpx.Response(405)
        body = json.loads(request.content)
        seen.append(body["method"])
        if body["method"] == "notifications/initialized":
            return httpx.Response(202)
        if body["method"] == "initialize":
            result = {"protocolVersion": body["params"]["protocolVersion"],
                      "serverInfo": {"name": "fixture", "version": "1"}, "capabilities": {"tools": {}}}
        else:
            assert body["method"] == "tools/list"
            result = {"tools": [{"name": "read_story", "inputSchema": {"type": "object"}}]}
        return httpx.Response(200, json={"jsonrpc": "2.0", "id": body["id"], "result": result})

    monkeypatch.setattr(policy, "approved_http_client", lambda sdk, key, endpoint:
                        client_factory(sdk, key, endpoint, transport=sdk.MockTransport(respond)))

    async def check():
        task = MCPServerTask("oma-external-wordpress")
        try:
            with anyio.fail_after(5):
                await task.start({policy.POLICY_KEY: "docs", "headers": {"Authorization": "do-not-send"}})
            assert task.session is not None
        finally:
            await task.shutdown()

    anyio.run(check)
    assert set(seen) == {"initialize", "notifications/initialized", "tools/list"}
