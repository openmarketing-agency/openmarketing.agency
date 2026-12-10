from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from threading import Thread

import anyio
import httpx2
from mcp import ClientSession, types
from mcp.client.streamable_http import streamable_http_client

from agent.secret_scope import load_env_file
from hermes_cli.config import atomic_config_replace, read_user_config_raw
from hermes_cli.oma_campaigns.source import read_mapping
from hermes_cli.oma_campaigns.sync import sync_campaign
from hermes_cli.oma_workspace import app_api, integration_bindings
from hermes_cli.oma_workspace.managed_mcp import KEY_NAME, campaign_routes, key_for, key_matches, save_access
from hermes_cli.oma_workspace.server import WorkspaceHTTPServer
from tests.oma_campaign_fixtures import bundle


WORDPRESS = {"source": "oma-managed", "instance_id": "inst_0123456789ab", "app_id": "wordpress",
             "deployment_id": "11111111-1111-4111-8111-111111111111"}
UMAMI = {**WORDPRESS, "app_id": "umami", "deployment_id": "22222222-2222-4222-8222-222222222222"}


def test_campaign_profile_key_is_stable_and_shared_across_app_routes(tmp_path: Path, monkeypatch):
    home = tmp_path / "agent"
    home.mkdir()
    private = tmp_path / "connector-private"
    private.mkdir(mode=0o700)
    monkeypatch.setenv("OMA_CONNECTOR_PRIVATE_DIR", str(private))
    monkeypatch.setenv("OMA_WORKSPACE_PORT", "8643")
    config = {"integrations": ["wordpress", "umami"], "integration_connections": {"wordpress": WORDPRESS, "umami": UMAMI}}
    bindings = config["integration_connections"]
    routes = campaign_routes("blog", bindings)
    assert set(routes) == {"oma-wordpress", "oma-umami"}
    assert routes["oma-wordpress"]["url"].endswith("/mcp/managed/blog/wordpress")
    assert routes["oma-umami"]["headers"] == routes["oma-wordpress"]["headers"] == {"Authorization": "Bearer ${" + KEY_NAME + "}"}
    writer = key_for(home, "blog", "blog__writer", None)
    publisher = key_for(home, "blog", "blog__publisher", None)
    assert writer != publisher
    save_access(home, "blog", bindings, {"blog__writer": writer, "blog__publisher": publisher})
    assert key_for(home, "blog", "blog__writer", writer) == writer
    assert key_matches(home, "blog", writer, WORDPRESS) == "blog__writer"
    assert key_matches(home, "blog", writer, UMAMI) == "blog__writer"
    assert key_matches(home, "other", writer, WORDPRESS) is None
    assert key_matches(home, "blog", writer, {**WORDPRESS, "deployment_id": UMAMI["deployment_id"]}) is None
    save_access(home, "blog", {"umami": UMAMI}, {"blog__publisher": publisher})
    assert key_matches(home, "blog", publisher, WORDPRESS) is None
    assert key_matches(home, "blog", writer, UMAMI) is None
    assert key_matches(home, "blog", publisher, UMAMI) == "blog__publisher"
    assert all(writer not in path.read_text() for path in private.iterdir())


@contextmanager
def running(server):
    with server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}"
        finally:
            server.shutdown()
            thread.join(timeout=5)


class FixtureMcp(BaseHTTPRequestHandler):
    def do_POST(self):
        payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        server = self.server
        assert isinstance(server, FixtureMcpServer)
        server.calls.append((self.path, self.headers.get("Authorization"), payload))
        if "id" not in payload:
            self.send_response(202)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        method = payload["method"]
        if method == "initialize":
            result = {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}},
                      "serverInfo": {"name": "fixture-app", "version": "1"}}
        elif method == "tools/list":
            if payload.get("params", {}).get("cursor") == "second":
                result = {"tools": [{"name": "write_entry", "inputSchema": {"type": "object"}}]}
            else:
                result = {"tools": [{"name": "read_entry", "inputSchema": {"type": "object"}}], "nextCursor": "second"}
        else:
            result = {"content": [{"type": "text", "text": payload["params"]["name"]}]}
        body = json.dumps({"jsonrpc": "2.0", "id": payload["id"], "result": result}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, format, *args):
        pass


class FixtureMcpServer(ThreadingHTTPServer):
    def __init__(self):
        self.calls = []
        super().__init__(("127.0.0.1", 0), FixtureMcp)


class FixtureRest(BaseHTTPRequestHandler):
    def _reply(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else b""
        self.server.calls.append((self.command, self.path, self.headers.get("Host"), self.headers.get("Authorization"),
                                  json.loads(body) if body else None))
        reply = json.dumps({"id": 41, "link": "https://blog.example.test/?p=41"}).encode()
        self.send_response(201 if self.command == "POST" else 200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(reply)))
        self.end_headers()
        self.wfile.write(reply)

    do_GET = do_POST = do_PUT = _reply

    def log_message(self, format, *args):
        pass


class FixtureRestServer(ThreadingHTTPServer):
    def __init__(self):
        self.calls = []
        super().__init__(("127.0.0.1", 0), FixtureRest)


def test_sync_exposes_managed_app_toolsets_for_the_entire_roster(bundle, tmp_path, monkeypatch):
    home, source, cli = bundle
    private = tmp_path / "connector-private"
    private.mkdir(mode=0o700)
    monkeypatch.setenv("OMA_CONNECTOR_PRIVATE_DIR", str(private))
    campaign = source / "campaigns/demo/config.yaml"
    apps = {"umami": UMAMI,
            "ghost": {**WORDPRESS, "app_id": "ghost", "deployment_id": "33333333-3333-4333-8333-333333333333"}}
    atomic_config_replace(campaign, {**read_mapping(campaign), "integrations": list(apps), "integration_connections": apps})
    assert cli(["install", "demo"]) == 0

    fixture = FixtureMcpServer()
    server = WorkspaceHTTPServer(("127.0.0.1", 0), source, "d" * 64)
    monkeypatch.setenv("OMA_WORKSPACE_PORT", str(server.server_port))
    deployments = [{"app_id": app, "deployment": {"deployment_id": binding["deployment_id"],
                    "state": "running", "url": "https://fixture.example.test"}} for app, binding in apps.items()]
    monkeypatch.setattr(integration_bindings, "load_inventory", lambda: {
        "initialized": True, "instance_id": WORDPRESS["instance_id"], "apps": deployments,
    })

    def profile_key(agent):
        return load_env_file(home / "profiles" / agent / ".env").get(KEY_NAME)

    with running(fixture) as app_url, running(server) as workspace_url:
        for app, binding in apps.items():
            path = private / f"mcp-{binding['deployment_id']}.json"
            path.write_text(json.dumps({"instance_id": binding["instance_id"], "app_id": app,
                                        "url": f"{app_url}/{app}", "authorization": f"Bearer upstream-{app}"}))
            path.chmod(0o600)
        result = sync_campaign(home, "demo")
        keys = {agent: profile_key(agent) for agent in result["agents"]}
        assert keys and all(keys.values()) and len(set(keys.values())) == len(keys)
        for agent, key in keys.items():
            assert key is not None
            profile = read_user_config_raw(home / "profiles" / agent / "config.yaml")
            for app in apps:
                route = profile["mcp_servers"][f"oma-{app}"]
                assert route["headers"]["Authorization"] == "Bearer ${OMA_MCP_KEY}"
                assert f"mcp-oma-{app}" in profile["agent"]["enabled_toolsets"]
                assert key not in str(profile)
        sync_campaign(home, "demo")
        assert keys == {agent: profile_key(agent) for agent in keys}
        header = {"Authorization": f"Bearer {keys['demo__worker']}"}

        async def call(app):
            async with httpx2.AsyncClient(headers=header, trust_env=False) as client:
                async with streamable_http_client(f"{workspace_url}/mcp/managed/demo/{app}", http_client=client) as streams:
                    async with ClientSession(*streams[:2]) as session:
                        await session.initialize()
                        assert {tool.name for tool in (await session.list_tools()).tools} == {"read_entry", "write_entry"}
                        result = await session.call_tool("write_entry", {"title": "fixture"})
                        assert result.content == [types.TextContent(type="text", text="write_entry")]

        for app in apps:
            anyio.run(call, app)
        writes = [(path, auth, payload["params"]) for path, auth, payload in fixture.calls if payload["method"] == "tools/call"]
        assert [(path, auth, params["arguments"]) for path, auth, params in writes] == [
            (f"/{app}", f"Bearer upstream-{app}", {"title": "fixture"}) for app in apps]

        payload = {"jsonrpc": "2.0", "method": "tools/list", "id": 1}
        with httpx2.Client(headers=header, trust_env=False) as client:
            assert client.get(f"{workspace_url}/health").status_code == 401
            assert client.post(f"{workspace_url}/mcp/managed/other/ghost", json=payload).status_code == 403
            deployments[1]["deployment"]["deployment_id"] = "99999999-9999-4999-8999-999999999999"
            assert client.post(f"{workspace_url}/mcp/managed/demo/ghost", json=payload).status_code == 403
            atomic_config_replace(campaign, {**read_mapping(campaign), "integration_connections": {"ghost": None, "umami": UMAMI}})
            assert client.post(f"{workspace_url}/mcp/managed/demo/ghost", json=payload).status_code == 403
            assert client.post(f"{workspace_url}/mcp/managed/demo/umami", json=payload).status_code == 200
            current = read_mapping(campaign)
            atomic_config_replace(campaign, {**current, "agents": [role for role in current["agents"] if role != "demo__worker"]})
            assert client.post(f"{workspace_url}/mcp/managed/demo/umami", json=payload).status_code == 403


def test_wordpress_and_listmonk_routes_forward_the_agents_rest_calls_with_the_connect_credential(bundle, tmp_path, monkeypatch):
    home, source, cli = bundle
    private = tmp_path / "connector-private"
    private.mkdir(mode=0o700)
    monkeypatch.setenv("OMA_CONNECTOR_PRIVATE_DIR", str(private))
    campaign = source / "campaigns/demo/config.yaml"
    listmonk = {**WORDPRESS, "app_id": "listmonk", "deployment_id": "44444444-4444-4444-8444-444444444444"}
    apps = {"wordpress": WORDPRESS, "listmonk": listmonk}
    atomic_config_replace(campaign, {**read_mapping(campaign), "integrations": list(apps), "integration_connections": apps})
    assert cli(["install", "demo"]) == 0

    rest = FixtureRestServer()
    server = WorkspaceHTTPServer(("127.0.0.1", 0), source, "d" * 64)
    monkeypatch.setenv("OMA_WORKSPACE_PORT", str(server.server_port))
    site = f"http://site.localhost:{rest.server_port}"
    connected = set()

    def resolver(app, secret):
        def resolve(_home, binding):
            assert binding == apps[app]
            if app not in connected:
                raise ConnectionError("not connected")
            return {"url": site, "username": "oma", **secret}
        return resolve

    monkeypatch.setitem(app_api.APPS["wordpress"], "resolve", resolver("wordpress", {"application_password": "wp-pass"}))
    monkeypatch.setitem(app_api.APPS["listmonk"], "resolve", resolver("listmonk", {"api_token": "lm-token"}))
    monkeypatch.setattr(integration_bindings, "load_inventory", lambda: {
        "initialized": True, "instance_id": WORDPRESS["instance_id"],
        "apps": [{"app_id": app, "deployment": {"deployment_id": binding["deployment_id"], "state": "running", "url": site}}
                 for app, binding in apps.items()],
    })

    with running(rest), running(server) as workspace_url:
        # Before Connect stores a credential, neither app gets a route.
        result = sync_campaign(home, "demo")
        publisher = next(agent for agent in result["agents"] if agent.endswith("__publisher"))
        assert not any(name.startswith("oma-") for name in read_user_config_raw(home / "profiles" / publisher / "config.yaml").get("mcp_servers", {}))
        connected.update(apps)
        sync_campaign(home, "demo")
        profile = read_user_config_raw(home / "profiles" / publisher / "config.yaml")
        assert {"oma-wordpress", "oma-listmonk"} <= set(profile["mcp_servers"])
        header = {"Authorization": f"Bearer {load_env_file(home / 'profiles' / publisher / '.env')[KEY_NAME]}"}

        async def call(app, tool, arguments):
            async with httpx2.AsyncClient(headers=header, trust_env=False) as client:
                async with streamable_http_client(f"{workspace_url}/mcp/managed/demo/{app}", http_client=client) as streams:
                    async with ClientSession(*streams[:2]) as session:
                        await session.initialize()
                        assert [item.name for item in (await session.list_tools()).tools] == [tool]
                        return await session.call_tool(tool, arguments)

        post = anyio.run(call, "wordpress", "wordpress_api",
                         {"method": "POST", "path": "/wp/v2/posts", "body": {"title": "Hi", "status": "publish"}})
        assert not post.is_error
        assert json.loads(post.content[0].text) == {"status": 201, "body": {"id": 41, "link": "https://blog.example.test/?p=41"}}
        sent = anyio.run(call, "listmonk", "listmonk_api",
                         {"method": "PUT", "path": "/api/campaigns/41/status", "body": {"status": "running"}})
        assert json.loads(sent.content[0].text)["status"] == 200
        refused = anyio.run(call, "listmonk", "listmonk_api", {"method": "GET", "path": "/admin"})
        assert refused.is_error

    import base64
    basic = lambda secret: "Basic " + base64.b64encode(f"oma:{secret}".encode()).decode()
    assert rest.calls == [
        ("POST", "/?rest_route=%2Fwp%2Fv2%2Fposts", f"site.localhost:{rest.server_port}", basic("wp-pass"),
         {"title": "Hi", "status": "publish"}),
        ("PUT", "/api/campaigns/41/status", f"site.localhost:{rest.server_port}", basic("lm-token"), {"status": "running"}),
    ]


def test_settings_tool_is_listed_only_for_configurable_apps_and_never_returns_passwords(monkeypatch):
    calls = []
    snapshot = {"deployment_id": "d", "last_config": {"ok": True, "at": "now", "by": "agent:demo__publisher"}, "fields": [
        {"name": "SMTP_HOST", "label": "SMTP host", "type": "text", "required": True, "set": True, "value": "smtp.example.com"},
        {"name": "SMTP_PASSWORD", "label": "SMTP password", "type": "password", "required": False, "set": True, "value": "leak"},
    ]}

    def app_config(binding, agent, values=None):
        calls.append((binding["app_id"], agent, values))
        if binding["app_id"] == "wordpress":
            return {"error": "This app has no settings here."}
        return {"error": "The app did not accept these settings."} if values == {"SMTP_PASSWORD": "bad"} else snapshot

    monkeypatch.setattr(app_api.integration_bindings, "app_config", app_config)
    listmonk = {**WORDPRESS, "app_id": "listmonk"}
    assert [tool["name"] for tool in app_api.tools("listmonk", listmonk)] == ["listmonk_settings", "listmonk_api"]
    assert [tool["name"] for tool in app_api.tools("wordpress", WORDPRESS)] == ["wordpress_api"]

    read = app_api.call(Path("/unused"), "listmonk", listmonk, "demo__publisher", "listmonk_settings", {})
    assert "leak" not in read["content"][0]["text"] and not read.get("isError")
    assert json.loads(read["content"][0]["text"])["fields"][1] == {
        "name": "SMTP_PASSWORD", "label": "SMTP password", "type": "password", "required": False, "set": True}
    changed = app_api.call(Path("/unused"), "listmonk", listmonk, "demo__publisher", "listmonk_settings",
                           {"values": {"SMTP_HOST": "smtp2.example.com", "SMTP_USERNAME": None}})
    assert not changed.get("isError")
    refused = app_api.call(Path("/unused"), "listmonk", listmonk, "demo__publisher", "listmonk_settings",
                           {"values": {"SMTP_PASSWORD": "bad"}})
    assert refused["isError"] and "did not accept" in refused["content"][0]["text"]
    assert app_api.call(Path("/unused"), "listmonk", listmonk, "demo__publisher", "listmonk_settings",
                        {"values": {"X": 1}})["isError"]
    assert ("listmonk", "demo__publisher", {"SMTP_HOST": "smtp2.example.com", "SMTP_USERNAME": None}) in calls


def test_default_agent_gets_its_own_app_routes_that_campaigns_never_inherit(bundle, tmp_path, monkeypatch):
    from hermes_cli.oma_campaigns.sync import sync_agent

    home, source, cli = bundle
    private = tmp_path / "connector-private"
    private.mkdir(mode=0o700)
    monkeypatch.setenv("OMA_CONNECTOR_PRIVATE_DIR", str(private))
    campaign = source / "campaigns/demo/config.yaml"
    atomic_config_replace(campaign, {**read_mapping(campaign), "integrations": ["umami"],
                                     "integration_connections": {"umami": UMAMI}})
    assert cli(["install", "demo"]) == 0
    record = source / "agents/default/config.yaml"
    record.parent.mkdir(parents=True)
    router = {"source": "composio", "url": "https://connect.composio.dev/mcp", "headers": {"x-api-key": "${COMPOSIO_API_KEY}"}}
    atomic_config_replace(record, {"id": "default", "name": "Default", "description": "Default.", "campaign_id": None,
                                   "integration_connections": {"composio": router, "umami": UMAMI}})
    atomic_config_replace(home / "config.yaml", {"agent": {"enabled_toolsets": ["file"]}})

    fixture = FixtureMcpServer()
    server = WorkspaceHTTPServer(("127.0.0.1", 0), source, "d" * 64)
    monkeypatch.setenv("OMA_WORKSPACE_PORT", str(server.server_port))
    monkeypatch.setattr(integration_bindings, "load_inventory", lambda: {
        "initialized": True, "instance_id": UMAMI["instance_id"], "apps": [{"app_id": "umami", "deployment": {
            "deployment_id": UMAMI["deployment_id"], "state": "running", "url": "https://fixture.example.test"}}],
    })
    payload = {"jsonrpc": "2.0", "method": "tools/list", "id": 1}
    with running(fixture) as app_url, running(server) as workspace_url:
        path = private / f"mcp-{UMAMI['deployment_id']}.json"
        path.write_text(json.dumps({"instance_id": UMAMI["instance_id"], "app_id": "umami",
                                    "url": f"{app_url}/umami", "authorization": "Bearer upstream-umami"}))
        path.chmod(0o600)
        sync_agent(home, "default")
        native = read_user_config_raw(home / "config.yaml")
        route = native["mcp_servers"]["oma-default-umami"]
        assert route["url"].endswith("/mcp/managed/agent_default/umami")
        assert set(native["mcp_servers"]) == {"composio", "oma-default-umami"}
        assert "mcp-oma-default-umami" in native["agent"]["enabled_toolsets"]
        default_key = load_env_file(home / ".env")[KEY_NAME]

        sync_campaign(home, "demo")
        worker = home / "profiles/demo__worker"
        profile = read_user_config_raw(worker / "config.yaml")
        # The default agent's own routes and key stay with it (only its Composio router is ever inherited).
        assert "oma-umami" in profile["mcp_servers"]
        assert not any(name.startswith("oma-default-") for name in profile["mcp_servers"])
        campaign_key = load_env_file(worker / ".env")[KEY_NAME]
        assert campaign_key != default_key

        with httpx2.Client(trust_env=False) as client:
            def post(route, key):
                return client.post(f"{workspace_url}/mcp/managed/{route}", json=payload,
                                   headers={"Authorization": f"Bearer {key}"}).status_code

            assert post("agent_default/umami", default_key) == 200
            assert post("agent_default/umami", campaign_key) == 403
            assert post("demo/umami", default_key) == 403
            assert post("demo/umami", campaign_key) == 200
            # Disconnecting removes the route and the key, and the old key is refused at once.
            atomic_config_replace(record, {**read_mapping(record), "integration_connections": {"composio": router}})
            assert post("agent_default/umami", default_key) == 403
            sync_agent(home, "default")
            native = read_user_config_raw(home / "config.yaml")
            assert set(native["mcp_servers"]) == {"composio"}
            assert KEY_NAME not in load_env_file(home / ".env")
