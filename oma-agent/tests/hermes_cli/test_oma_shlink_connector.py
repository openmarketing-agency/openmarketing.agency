"""Shlink as an OMA-managed API app: Connect stores its generated key, and shlink_api forwards REST calls with it."""

from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from threading import Thread

import pytest

from hermes_cli.oma_campaigns.connection_state import CONNECTORS
from hermes_cli.oma_workspace import app_api, integration_bindings as bindings
from hermes_cli.oma_workspace.managed_mcp import API_APPS

KEY = "k" * 63 + "_"
BINDING = {"source": "oma-managed", "instance_id": "inst_0123456789ab", "app_id": "shlink",
           "deployment_id": "55555555-5555-4555-8555-555555555555"}


class FakeShlink(BaseHTTPRequestHandler):
    def _reply(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(length)) if length else None
        self.server.calls.append((self.command, self.path, self.headers.get("Host"), self.headers.get("X-Api-Key"),
                                  self.headers.get("Authorization"), body))
        accepted = self.headers.get("X-Api-Key") == self.server.key
        reply = json.dumps({"shortUrl": "https://go.example.test/launch", "shortCode": "launch"} if accepted
                           else {"title": "Invalid API key", "status": 401}).encode()
        self.send_response((201 if self.command == "POST" else 200) if accepted else 401)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(reply)))
        self.end_headers()
        self.wfile.write(reply)

    do_GET = do_POST = do_PATCH = do_DELETE = _reply

    def log_message(self, format, *args):
        pass


@contextmanager
def shlink(key=KEY):
    server = ThreadingHTTPServer(("127.0.0.1", 0), FakeShlink)
    server.calls, server.key = [], key
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield server, f"http://go.localhost:{server.server_port}"
    finally:
        server.shutdown()
        thread.join(timeout=5)


@pytest.fixture
def deployed(monkeypatch, tmp_path):
    """A running Shlink deployment in the host inventory, and the Workspace's private credential directory."""
    private = tmp_path / "connector-private"
    private.mkdir(mode=0o700)
    monkeypatch.setenv("OMA_CONNECTOR_PRIVATE_DIR", str(private))
    home = tmp_path / "home"
    home.mkdir()

    def deploy(url):
        monkeypatch.setattr(bindings, "load_inventory", lambda: {
            "initialized": True, "instance_id": BINDING["instance_id"],
            "apps": [{"app_id": "shlink", "deployment": {"deployment_id": BINDING["deployment_id"], "state": "running", "url": url}}],
        })
    return home, deploy


def test_shlink_is_an_oma_managed_api_app():
    assert "shlink" in CONNECTORS and "shlink" in API_APPS
    [tool] = app_api.tools("shlink")
    assert tool["name"] == "shlink_api" and "/rest/v3/short-urls" in tool["description"]
    assert "file" not in tool["inputSchema"]["properties"], "Shlink takes no uploads"


def test_connect_stores_the_hosts_key_and_reuses_it_while_shlink_accepts_it(deployed, monkeypatch):
    home, deploy = deployed
    issued = []
    monkeypatch.setattr(bindings, "_provision_app_credentials", lambda binding: issued.append(binding) or {"api_key": KEY})
    with shlink() as (server, url):
        deploy(url)
        connected_url, fresh = bindings.preflight_shlink(home, BINDING, lambda: None)
        assert connected_url == url and fresh == bindings.ShlinkCredentials(KEY) and len(issued) == 1
        assert "k" * 10 not in repr(fresh), "the key never shows in a repr"
        bindings.save_credentials(home, BINDING, url, fresh)
        assert bindings.resolve_shlink(home, BINDING) == {"url": url, "api_key": KEY}
        # A stored key Shlink still accepts is kept; the host is not asked again.
        assert bindings.preflight_shlink(home, BINDING, lambda: None) == (url, None) and len(issued) == 1
        assert server.calls[0][:4] == ("GET", "/rest/v3/short-urls?itemsPerPage=1", f"go.localhost:{server.server_port}", KEY)


def test_connect_refuses_a_key_shlink_rejects_and_an_invalid_one_from_the_host(deployed, monkeypatch):
    home, deploy = deployed
    with shlink(key="rotated-elsewhere") as (_, url):
        deploy(url)
        monkeypatch.setattr(bindings, "_provision_app_credentials", lambda binding: {"api_key": KEY})
        with pytest.raises(ConnectionError, match="refused its generated API key"):
            bindings.preflight_shlink(home, BINDING, lambda: None)
        monkeypatch.setattr(bindings, "_provision_app_credentials", lambda binding: {"api_key": "short"})
        with pytest.raises(ConnectionError, match="could not provide the Shlink API key"):
            bindings.preflight_shlink(home, BINDING, lambda: None)
    with pytest.raises(ConnectionError, match="Connect Shlink"):
        bindings.resolve_shlink(home, BINDING)


def test_shlink_api_sends_the_key_as_its_header_and_only_reaches_rest_paths(monkeypatch):
    with shlink() as (server, url):
        monkeypatch.setitem(app_api.APPS["shlink"], "resolve", lambda _home, binding: {"url": url, "api_key": KEY})
        created = app_api.call(Path("/unused"), "shlink", BINDING, "demo__publisher", "shlink_api", {
            "method": "POST", "path": "/rest/v3/short-urls", "body": {"longUrl": "https://example.com/launch", "tags": ["launch"]}})
        assert not created.get("isError")
        assert json.loads(created["content"][0]["text"]) == {"status": 201, "body": {"shortUrl": "https://go.example.test/launch", "shortCode": "launch"}}
        for refused in ({"method": "GET", "path": "/launch"}, {"method": "GET", "path": "/rest/../admin"},
                        {"method": "POST", "path": "/rest/v3/short-urls", "file": "deck.pdf"}):
            assert app_api.call(Path("/unused"), "shlink", BINDING, "demo__publisher", "shlink_api", refused)["isError"]
        assert server.calls == [("POST", "/rest/v3/short-urls", f"go.localhost:{server.server_port}", KEY, None,
                                 {"longUrl": "https://example.com/launch", "tags": ["launch"]})]
