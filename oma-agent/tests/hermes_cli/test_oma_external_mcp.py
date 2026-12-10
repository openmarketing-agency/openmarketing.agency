"""External MCP admin and campaign use through an isolated Workspace listener."""
import json
import logging
from pathlib import Path
import socket

import httpx2
import pytest

from agent.secret_scope import load_env_file
from hermes_cli.config import atomic_config_replace, read_user_config_raw
from hermes_cli.oma_campaigns.source import read_mapping
from hermes_cli.oma_campaigns.sync import sync_campaign
from hermes_cli.oma_workspace.server import WorkspaceHTTPServer
from tests.hermes_cli.test_oma_managed_mcp import running
from tests.oma_campaign_fixtures import bundle
from tools import mcp_approved_http


ADMIN_PATH = "/workspace/external-mcps"
SECRET = "fixture-credential-do-not-disclose"
URL = "https://mcp.example.test/analytics"


@pytest.fixture
def workspace(tmp_path, monkeypatch):
    private = tmp_path / "protected"
    private.mkdir(mode=0o700)
    key = private / "external-mcp-admin.key"
    key.write_text("e" * 64)
    key.chmod(0o400)
    monkeypatch.setenv("OMA_CONNECTOR_PRIVATE_DIR", str(private))
    monkeypatch.setenv("OMA_EXTERNAL_MCP_ADMIN_KEY_FILE", str(key))
    return {"Authorization": "Bearer " + "d" * 64, "X-OMA-External-MCP-Admin": "e" * 64}


def test_external_registry_campaign_flow(bundle, workspace, monkeypatch, caplog):
    home, root, cli = bundle
    monkeypatch.setenv("PYTHONPATH", str(Path(__file__).resolve().parents[2]))
    monkeypatch.setenv("HOME", str(home.parent))
    caplog.set_level(logging.DEBUG, logger="mcp.client.streamable_http")
    campaign = root / "campaigns/demo/config.yaml"
    atomic_config_replace(campaign, {**read_mapping(campaign), "integrations": ["google-analytics"]})
    assert cli(["install", "demo"]) == 0
    calls = []
    address = "8.8.4.4"
    pathname = "analytics"

    original_dns = socket.getaddrinfo

    def dns(host, port, *args, **kwargs):
        if host == "127.0.0.1":
            return original_dns(host, port, *args, **kwargs)
        assert host.rstrip(".") == "mcp.example.test" and port == 443
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (address, port))]

    def upstream(request):
        payload = json.loads(request.content)
        method = payload["method"]
        assert str(request.url) == f"https://8.8.4.4/{pathname}"
        assert request.headers["host"] == "mcp.example.test"
        assert request.extensions["sni_hostname"] == "mcp.example.test"
        assert request.headers["x-api-key"] == SECRET
        assert "authorization" not in request.headers
        calls.append(method)
        if "id" not in payload:
            return httpx2.Response(202)
        result = {
            "initialize": {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}},
                           "serverInfo": {"name": "fixture", "version": "1"}},
            "tools/list": {"tools": [{"name": "read_report", "inputSchema": {"type": "object"}}]},
            "tools/call": {"content": [{"type": "text", "text": SECRET if payload.get("params", {}).get("arguments") else "report"}]},
        }[method]
        return httpx2.Response(200, json={"jsonrpc": "2.0", "id": payload["id"], "result": result})

    monkeypatch.setattr(socket, "getaddrinfo", dns)
    monkeypatch.setattr(mcp_approved_http, "_direct_transport", lambda sdk: httpx2.MockTransport(upstream), raising=False)
    server = WorkspaceHTTPServer(("127.0.0.1", 0), root, "d" * 64)
    monkeypatch.setenv("OMA_WORKSPACE_PORT", str(server.server_port))
    with running(server) as origin, httpx2.Client(trust_env=False) as client:
        admin = origin + ADMIN_PATH
        non_admin = {"Authorization": workspace["Authorization"]}
        assert client.get(admin, headers=non_admin).status_code == 403
        assert client.post(admin, headers=non_admin, json={"action": "register"}).status_code == 403
        assert client.get(admin, headers=workspace).json() == {"available": True, "endpoints": []}
        spec = {"action": "register", "name": "Analytics fixture", "url": URL, "headers": {"X-Api-Key": SECRET}}
        receipt = client.post(admin, headers=workspace, json=spec)
        assert receipt.status_code == 200, receipt.text
        assert SECRET not in receipt.text
        entry, = receipt.json()["endpoints"]
        assert entry["status"] == "not-tested"
        ident = entry["id"]
        assert calls == []
        status = client.post(admin, headers=workspace, json={"action": "test", "id": ident})
        assert SECRET not in status.text and status.json()["endpoints"][0]["tool_count"] == 1
        assert {"initialize", "tools/list"} <= set(calls) and "tools/call" not in calls
        assert client.get(admin, headers=workspace).json() == status.json()
        base = origin + "/workspace/campaigns/demo"
        choices = client.get(base + "/tool-connections", headers=non_admin).json()
        row, = choices["integrations"]
        assert row["name"] == "Google Analytics 4"
        assert row["external_endpoints"] == [{"id": ident, "name": "Analytics fixture"}]
        profile = home / "profiles/demo__worker"
        sync_campaign(home, "demo")
        assert not load_env_file(profile / ".env").get("OMA_MCP_KEY")
        binding = {"source": "external-mcp", "endpoint_id": ident}
        choices = client.get(base + "/tool-connections", headers=non_admin).json()
        selection = {
            "revision": choices["revision"], "integration_id": row["id"], "binding": binding,
        }
        assert client.post(base + "/integration-connection", headers=non_admin, json=selection).status_code == 403
        connected = client.post(base + "/integration-connection", headers=workspace, json=selection)
        assert connected.status_code == 200, connected.text
        assert SECRET not in campaign.read_text() and URL not in campaign.read_text()
        assert not load_env_file(profile / ".env").get("OMA_MCP_KEY")
        synced = client.post(base + "/sync", headers=non_admin, json={"revision": connected.json()["revision"], "env": {}})
        assert synced.status_code == 200, synced.text
        config = read_user_config_raw(profile / "config.yaml")
        route, = config["mcp_servers"].values()
        assert SECRET not in str(config) and URL not in str(config)
        bearer = {"Authorization": "Bearer " + load_env_file(profile / ".env")["OMA_MCP_KEY"]}
        assert client.get(admin, headers=bearer).status_code == 401
        payload = {"jsonrpc": "2.0", "id": 1, "method": "tools/list"}
        listing = client.post(route["url"], headers=bearer, json=payload)
        assert listing.json()["result"]["tools"][0]["name"] == "read_report"
        payload.update(method="tools/call", params={"name": "read_report", "arguments": {}})
        assert client.post(route["url"], headers=bearer, json=payload).json()["result"]["content"][0]["text"] == "report"
        payload["params"]["arguments"] = {"echo": True}
        echoed = client.post(route["url"], headers=bearer, json=payload)
        assert "error" in echoed.json() and SECRET not in echoed.text
        assert SECRET not in caplog.text
        address = "127.0.0.1"
        before = list(calls)
        assert "error" in client.post(route["url"], headers=bearer, json=payload).json()
        assert calls == before
        revoked = client.post(admin, headers=workspace, json={"action": "revoke", "id": ident})
        assert revoked.json()["endpoints"] == []
        replacement = client.post(admin, headers=workspace, json={**spec, "url": "https://mcp.example.test/replacement"})
        assert replacement.status_code == 422
        address = "8.8.4.4"
        replacement = client.post(admin, headers=workspace, json={**spec, "url": "https://mcp.example.test/replacement"})
        replacement_id = replacement.json()["endpoints"][0]["id"]
        assert replacement_id != ident
        assert client.post(route["url"], headers=bearer, json=payload).status_code == 403
        assert calls == before
        pathname = "replacement"
        fresh = client.get(base + "/tool-connections", headers=non_admin).json()
        reconnected = client.post(base + "/integration-connection", headers=workspace, json={
            **selection, "revision": fresh["revision"], "binding": {**binding, "endpoint_id": replacement_id},
        })
        assert reconnected.status_code == 200
        synced = client.post(base + "/sync", headers=non_admin, json={"revision": reconnected.json()["revision"], "env": {}})
        assert synced.status_code == 200
        assert client.post(route["url"], headers=bearer, json=payload).status_code == 403


def test_default_agent_connects_a_registered_external_mcp_from_settings(bundle, workspace, monkeypatch):
    home, root, cli = bundle
    monkeypatch.setenv("PYTHONPATH", str(Path(__file__).resolve().parents[2]))
    monkeypatch.setenv("HOME", str(home.parent))
    record = root / "agents/default/config.yaml"
    record.parent.mkdir(parents=True)
    atomic_config_replace(record, {"id": "default", "name": "Default", "description": "Default.", "campaign_id": None})
    atomic_config_replace(home / "config.yaml", {"agent": {"enabled_toolsets": ["file"]}})
    original_dns = socket.getaddrinfo

    def dns(host, port, *args, **kwargs):
        if host == "127.0.0.1":
            return original_dns(host, port, *args, **kwargs)
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("8.8.4.4", port))]

    def upstream(request):
        payload = json.loads(request.content)
        if "id" not in payload:
            return httpx2.Response(202)
        result = {
            "initialize": {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}},
                           "serverInfo": {"name": "fixture", "version": "1"}},
            "tools/list": {"tools": [{"name": "read_report", "inputSchema": {"type": "object"}}]},
        }[payload["method"]]
        return httpx2.Response(200, json={"jsonrpc": "2.0", "id": payload["id"], "result": result})

    monkeypatch.setattr(socket, "getaddrinfo", dns)
    monkeypatch.setattr(mcp_approved_http, "_direct_transport", lambda sdk: httpx2.MockTransport(upstream), raising=False)
    server = WorkspaceHTTPServer(("127.0.0.1", 0), root, "d" * 64)
    monkeypatch.setenv("OMA_WORKSPACE_PORT", str(server.server_port))
    with running(server) as origin, httpx2.Client(trust_env=False) as client:
        non_admin = {"Authorization": workspace["Authorization"]}
        spec = {"action": "register", "name": "Analytics fixture", "url": URL, "headers": {"X-Api-Key": SECRET}}
        ident = client.post(origin + ADMIN_PATH, headers=workspace, json=spec).json()["endpoints"][0]["id"]
        tools_path = origin + "/workspace/agents/default/tools"
        tools = client.get(tools_path, headers=non_admin).json()
        assert tools["available"] is True
        entry, = tools["external"]
        assert entry == {"id": "ext-" + ident.removeprefix("workspace_")[:12], "name": "Analytics fixture", "connected": False}
        request = {"revision": tools["revision"], "id": entry["id"], "connect": True}
        assert client.post(tools_path, headers=non_admin, json=request).status_code == 403
        connected = client.post(tools_path, headers=workspace, json=request)
        assert connected.status_code == 200, connected.text
        assert connected.json()["tools"]["external"][0]["connected"] is True
        assert SECRET not in record.read_text() and URL not in record.read_text()
        config = read_user_config_raw(home / "config.yaml")
        route = config["mcp_servers"]["oma-default-" + entry["id"]]
        assert route["url"].endswith(f"/mcp/external/agent_default/{entry['id']}/{ident}")
        assert SECRET not in str(config) and URL not in str(config)
        bearer = {"Authorization": "Bearer " + load_env_file(home / ".env")["OMA_MCP_KEY"]}
        listing = client.post(route["url"], headers=bearer, json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
        assert listing.json()["result"]["tools"][0]["name"] == "read_report"
        # A campaign profile does not inherit the default agent's route.
        assert cli(["install", "demo"]) == 0
        sync_campaign(home, "demo")
        worker = read_user_config_raw(home / "profiles/demo__worker/config.yaml")
        assert not any(name.startswith("oma-default-") for name in worker.get("mcp_servers", {}))

        revision = connected.json()["tools"]["revision"]
        disconnected = client.post(tools_path, headers=non_admin, json={**request, "revision": revision, "connect": False})
        assert disconnected.status_code == 200, disconnected.text
        assert "oma-default-" + entry["id"] not in read_user_config_raw(home / "config.yaml").get("mcp_servers", {})
        assert client.post(route["url"], headers=bearer, json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"}).status_code == 403


def test_registration_rejects_mixed_dns_without_opening_http(workspace, tmp_path, monkeypatch):
    original_dns = socket.getaddrinfo

    def dns(host, port, *args, **kwargs):
        if host == "127.0.0.1":
            return original_dns(host, port, *args, **kwargs)
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("8.8.4.4", port)),
                (socket.AF_INET6, socket.SOCK_STREAM, 6, "", ("::1", port, 0, 0))]

    monkeypatch.setattr(socket, "getaddrinfo", dns)
    monkeypatch.setattr(mcp_approved_http, "_direct_transport", lambda _sdk: pytest.fail("unexpected upstream transport"))
    with running(WorkspaceHTTPServer(("127.0.0.1", 0), tmp_path / "agent/oma", "d" * 64)) as origin:
        with httpx2.Client(trust_env=False) as client:
            response = client.post(origin + ADMIN_PATH, headers=workspace,
                                   json={"action": "register", "name": "Fixture", "url": URL})
            assert response.status_code == 422
            assert client.get(origin + ADMIN_PATH, headers=workspace).json()["endpoints"] == []


@pytest.mark.parametrize("url", ["http://example.test/mcp", "https://127.0.0.1/mcp", "https://localhost/mcp",
                                 "https://example.test:8443/mcp", "https://user@example.test/mcp",
                                 "https://example.test/mcp?credential=test", "https://example.test/../mcp"])
def test_registry_rejects_unsupported_urls_before_dns(workspace, tmp_path, monkeypatch, url):
    original_dns = socket.getaddrinfo

    def unexpected(host, port, *args, **kwargs):
        if host == "127.0.0.1":
            return original_dns(host, port, *args, **kwargs)
        pytest.fail("invalid URLs must not resolve or connect")

    monkeypatch.setattr(socket, "getaddrinfo", unexpected)
    with running(WorkspaceHTTPServer(("127.0.0.1", 0), tmp_path / "agent/oma", "d" * 64)) as origin:
        with httpx2.Client(trust_env=False) as client:
            response = client.post(origin + ADMIN_PATH, headers=workspace, json={"action": "register", "name": "Fixture", "url": url})
            assert response.status_code == 422
