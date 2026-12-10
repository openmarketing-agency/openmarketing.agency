"""External MCP OAuth: discovery, client registration and token exchange run in the Workspace, the browser
redirect returns through Console's callback, and tokens stay in the protected connector directory."""

import json
import socket
from urllib.parse import parse_qs, urlsplit

import httpx2
import pytest

from hermes_cli.oma_workspace.server import WorkspaceHTTPServer
from tests.hermes_cli.test_oma_managed_mcp import running
from tests.waiting import wait_until
from tools import mcp_approved_http

ADMIN_PATH = "/workspace/external-mcps"
URL = "https://mcp.example.test/analytics"
CALLBACK = "https://console.example.test/api/external-mcps/oauth/callback"
TOKEN = "fixture-access-token-do-not-disclose"
REFRESH = "fixture-refresh-token-do-not-disclose"


@pytest.fixture
def workspace(tmp_path, monkeypatch):
    private = tmp_path / "protected"
    private.mkdir(mode=0o700)
    key = private / "external-mcp-admin.key"
    key.write_text("e" * 64)
    key.chmod(0o400)
    monkeypatch.setenv("OMA_CONNECTOR_PRIVATE_DIR", str(private))
    monkeypatch.setenv("OMA_EXTERNAL_MCP_ADMIN_KEY_FILE", str(key))
    original_dns = socket.getaddrinfo

    def dns(host, port, *args, **kwargs):
        if host == "127.0.0.1":
            return original_dns(host, port, *args, **kwargs)
        assert host.rstrip(".") in {"mcp.example.test", "auth.example.test"} and port == 443
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("8.8.4.4", port))]

    monkeypatch.setattr(socket, "getaddrinfo", dns)
    return private, {"Authorization": "Bearer " + "d" * 64, "X-OMA-External-MCP-Admin": "e" * 64}


def _mcp_reply(request):
    payload = json.loads(request.content)
    if "id" not in payload:
        return httpx2.Response(202)
    result = {
        "initialize": {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}},
                       "serverInfo": {"name": "fixture", "version": "1"}},
        "tools/list": {"tools": [{"name": "read_report", "inputSchema": {"type": "object"}}]},
    }[payload["method"]]
    return httpx2.Response(200, json={"jsonrpc": "2.0", "id": payload["id"], "result": result})


class OAuthUpstream:
    """An MCP resource server plus its authorization server, both behind the pinned transport."""

    def __init__(self):
        self.registrations = []
        self.token_requests = []

    def __call__(self, request):
        host, path = request.headers["host"], request.url.path
        assert str(request.url).startswith("https://8.8.4.4/")
        if host == "mcp.example.test" and path == "/analytics":
            if request.method != "POST":
                return httpx2.Response(405)
            if request.headers.get("authorization") != f"Bearer {TOKEN}":
                return httpx2.Response(401, headers={"WWW-Authenticate": (
                    'Bearer resource_metadata="https://mcp.example.test/.well-known/oauth-protected-resource/analytics"')})
            return _mcp_reply(request)
        assert "authorization" not in request.headers or host == "auth.example.test"
        if host == "mcp.example.test" and path == "/.well-known/oauth-protected-resource/analytics":
            return httpx2.Response(200, json={"resource": URL, "authorization_servers": ["https://auth.example.test"]})
        if host == "auth.example.test" and path == "/.well-known/oauth-authorization-server":
            return httpx2.Response(200, json={
                "issuer": "https://auth.example.test", "authorization_endpoint": "https://auth.example.test/authorize",
                "token_endpoint": "https://auth.example.test/token",
                "registration_endpoint": "https://auth.example.test/register",
                "response_types_supported": ["code"], "grant_types_supported": ["authorization_code", "refresh_token"],
                "code_challenge_methods_supported": ["S256"], "token_endpoint_auth_methods_supported": ["none"]})
        if host == "auth.example.test" and path == "/register":
            body = json.loads(request.content)
            self.registrations.append(body)
            return httpx2.Response(201, json={**body, "client_id": "fixture-client"})
        if host == "auth.example.test" and path == "/token":
            self.token_requests.append(parse_qs(request.content.decode()))
            return httpx2.Response(200, json={"access_token": TOKEN, "token_type": "Bearer", "expires_in": 3600,
                                              "refresh_token": REFRESH})
        return httpx2.Response(404)


def test_oauth_endpoint_authorizes_through_the_console_callback(workspace, tmp_path, monkeypatch):
    private, admin_headers = workspace
    upstream = OAuthUpstream()
    monkeypatch.setattr(mcp_approved_http, "_direct_transport", lambda _sdk: httpx2.MockTransport(upstream))
    home = tmp_path / "agent"
    with running(WorkspaceHTTPServer(("127.0.0.1", 0), home / "oma", "d" * 64)) as origin, \
            httpx2.Client(trust_env=False, timeout=60) as client:
        admin = origin + ADMIN_PATH

        def post(body):
            response = client.post(admin, headers=admin_headers, json=body)
            assert TOKEN not in response.text and REFRESH not in response.text
            return response

        registered = post({"action": "register", "name": "OAuth fixture", "url": URL, "auth": "oauth"})
        assert registered.status_code == 200, registered.text
        entry, = registered.json()["endpoints"]
        assert (entry["auth"], entry["authorized"], entry["has_headers"]) == ("oauth", False, False)
        ident = entry["id"]
        assert post({"action": "register", "name": "Mixed", "url": URL, "auth": "oauth",
                     "headers": {"x-api-key": "k"}}).status_code == 422

        # Without a sign-in, runtime calls never start a browser flow.
        assert post({"action": "test", "id": ident}).json()["endpoints"][0]["status"] == "failed"
        assert upstream.registrations == []

        started = post({"action": "authorize", "id": ident, "redirect_uri": CALLBACK})
        assert started.status_code == 200, started.text
        flow = started.json()["flow"]
        assert flow["status"] == "authorization_required", flow
        authorization = urlsplit(flow["authorization_url"])
        assert (authorization.scheme, authorization.netloc, authorization.path) == (
            "https", "auth.example.test", "/authorize")
        query = parse_qs(authorization.query)
        assert query["redirect_uri"] == [CALLBACK] and query["code_challenge_method"] == ["S256"]
        assert upstream.registrations[0]["redirect_uris"] == [CALLBACK]

        assert post({"action": "oauth-callback", "state": "forged", "code": "x"}).status_code == 404
        delivered = post({"action": "oauth-callback", "state": query["state"][0], "code": "fixture-code"})
        assert delivered.status_code == 200, delivered.text
        # Once the owner is back, the flow reads as in progress until it ends; Console keeps polling only then.
        returned = post({"action": "oauth-status", "id": ident, "flow_id": flow["flow_id"]}).json()["flow"]
        assert returned["status"] in ("starting", "approved") and returned["authorization_url"] is None, returned

        def approved():
            status = post({"action": "oauth-status", "id": ident, "flow_id": flow["flow_id"]}).json()
            return status if status["flow"]["status"] in ("approved", "error") else None

        final = wait_until(approved, timeout=30)
        assert final["flow"]["status"] == "approved"
        endpoint, = final["endpoints"]
        assert (endpoint["authorized"], endpoint["status"], endpoint["tool_count"]) == (True, "ready", 1)
        assert upstream.token_requests[0]["code"] == ["fixture-code"]
        tokens = private / "mcp-tokens" / f"{ident}.json"
        assert tokens.exists() and TOKEN in tokens.read_text()
        assert not [path for path in home.rglob("*") if path.is_file() and TOKEN in path.read_text(errors="ignore")]

        # Later calls reuse the stored token without another authorization.
        assert post({"action": "test", "id": ident}).json()["endpoints"][0]["status"] == "ready"
        assert len(upstream.token_requests) == 1

        assert post({"action": "revoke", "id": ident}).json()["endpoints"] == []
        assert not tokens.exists()


def test_authorize_requires_a_console_callback_and_an_oauth_endpoint(workspace, tmp_path, monkeypatch):
    _private, admin_headers = workspace
    monkeypatch.setattr(mcp_approved_http, "_direct_transport", lambda _sdk: pytest.fail("unexpected upstream call"))
    with running(WorkspaceHTTPServer(("127.0.0.1", 0), tmp_path / "agent/oma", "d" * 64)) as origin, \
            httpx2.Client(trust_env=False) as client:
        admin = origin + ADMIN_PATH
        oauth = client.post(admin, headers=admin_headers,
                            json={"action": "register", "name": "OAuth", "url": URL, "auth": "oauth"}).json()
        headers = client.post(admin, headers=admin_headers,
                              json={"action": "register", "name": "Headers", "url": URL}).json()
        ids = {row["name"]: row["id"] for row in headers["endpoints"]}
        assert {row["name"] for row in oauth["endpoints"]} == {"OAuth"}
        for redirect in ("http://console.example.test/api/external-mcps/oauth/callback",
                         "https://console.example.test/elsewhere"):
            response = client.post(admin, headers=admin_headers,
                                   json={"action": "authorize", "id": ids["OAuth"], "redirect_uri": redirect})
            assert response.status_code == 422
        response = client.post(admin, headers=admin_headers,
                               json={"action": "authorize", "id": ids["Headers"], "redirect_uri": CALLBACK})
        assert response.status_code == 422
