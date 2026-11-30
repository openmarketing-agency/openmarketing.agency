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
from hermes_cli.oma_workspace import integration_bindings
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


def test_sync_exposes_managed_app_toolsets_for_the_entire_roster(bundle, tmp_path, monkeypatch):
    home, source, cli = bundle
    private = tmp_path / "connector-private"
    private.mkdir(mode=0o700)
    monkeypatch.setenv("OMA_CONNECTOR_PRIVATE_DIR", str(private))
    campaign = source / "campaigns/demo/config.yaml"
    apps = {"wordpress": WORDPRESS, "umami": UMAMI,
            "ghost": {**WORDPRESS, "app_id": "ghost", "deployment_id": "33333333-3333-4333-8333-333333333333"},
            "listmonk": {**WORDPRESS, "app_id": "listmonk", "deployment_id": "44444444-4444-4444-8444-444444444444"}}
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
            assert client.post(f"{workspace_url}/mcp/managed/other/wordpress", json=payload).status_code == 403
            deployments[0]["deployment"]["deployment_id"] = "99999999-9999-4999-8999-999999999999"
            assert client.post(f"{workspace_url}/mcp/managed/demo/wordpress", json=payload).status_code == 403
            atomic_config_replace(campaign, {**read_mapping(campaign), "integration_connections": {"wordpress": None, "umami": UMAMI}})
            assert client.post(f"{workspace_url}/mcp/managed/demo/wordpress", json=payload).status_code == 403
            assert client.post(f"{workspace_url}/mcp/managed/demo/umami", json=payload).status_code == 200
            current = read_mapping(campaign)
            atomic_config_replace(campaign, {**current, "agents": [role for role in current["agents"] if role != "demo__worker"]})
            assert client.post(f"{workspace_url}/mcp/managed/demo/umami", json=payload).status_code == 403
