"""OMA-managed OpenScreen: endpoint registration, long calls, and Workspace's file tools."""

from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
from threading import Thread

import pytest

from hermes_cli.oma_workspace import integration_bindings, managed_mcp, managed_mcp_protocol, openscreen_files
from hermes_cli.oma_workspace.managed_mcp import CALL_TIMEOUTS, Upstream, campaign_routes, register_upstream, upstream


OPENSCREEN = {"source": "oma-managed", "instance_id": "inst_0123456789ab", "app_id": "openscreen",
              "deployment_id": "33333333-3333-4333-8333-333333333333"}
UMAMI = {**OPENSCREEN, "app_id": "umami", "deployment_id": "22222222-2222-4222-8222-222222222222"}
KEY = "Bearer " + "k" * 64


@pytest.fixture
def private(tmp_path: Path, monkeypatch):
    directory = tmp_path / "connector-private"
    directory.mkdir(mode=0o700)
    monkeypatch.setenv("OMA_CONNECTOR_PRIVATE_DIR", str(directory))
    monkeypatch.setenv("OMA_WORKSPACE_PORT", "8643")
    home = tmp_path / "agent"
    home.mkdir()
    return home, directory


def test_only_openscreen_routes_get_a_long_call_budget_on_both_sides(private):
    routes = campaign_routes("launch", {"openscreen": OPENSCREEN, "umami": UMAMI})
    assert routes["oma-openscreen"]["timeout"] == CALL_TIMEOUTS["openscreen"] + 60 == 1860
    assert "timeout" not in routes["oma-umami"]
    assert routes["oma-openscreen"]["url"] == "http://127.0.0.1:8643/mcp/managed/launch/openscreen"


def test_register_upstream_writes_a_private_record_and_restores_on_an_invalid_issue(private):
    home, directory = private
    endpoint = register_upstream(home, OPENSCREEN, "http://127.0.0.1:8090/openscreen/mcp", KEY)
    assert endpoint == Upstream("http://127.0.0.1:8090/openscreen/mcp", KEY, "openscreen", 1800)
    record = directory / f"mcp-{OPENSCREEN['deployment_id']}.json"
    assert record.stat().st_mode & 0o777 == 0o600
    assert upstream(home, OPENSCREEN).timeout == 1800
    # Cleartext to anything but loopback is refused, and the previous record survives.
    with pytest.raises(ConnectionError):
        register_upstream(home, OPENSCREEN, "http://openscreen.example.test/mcp", KEY)
    assert json.loads(record.read_text())["url"] == "http://127.0.0.1:8090/openscreen/mcp"
    with pytest.raises(ValueError):
        register_upstream(home, {**OPENSCREEN, "source": "composio"}, "http://127.0.0.1:8090/openscreen/mcp", KEY)


def test_only_private_route_apps_may_use_a_literal_loopback_url():
    private = "http://127.0.0.1:8090/openscreen"
    assert integration_bindings.site_url(private, private_route=True) == private
    assert integration_bindings.site_url(private) is None  # WordPress and the others keep their rule
    assert integration_bindings.site_url("http://10.0.0.5:8090/openscreen", private_route=True) is None
    row = integration_bindings.deployment_row("inst_0123456789ab", {"app_id": "openscreen", "deployment": {
        "deployment_id": OPENSCREEN["deployment_id"], "state": "healthy", "url": private}})
    assert row["url"] == private and row["state"] == "running"
    other = integration_bindings.deployment_row("inst_0123456789ab", {"app_id": "umami", "deployment": {
        "deployment_id": UMAMI["deployment_id"], "state": "healthy", "url": private}})
    assert other["url"] is None


def test_preflight_registers_the_host_issued_endpoint_and_probes_it(private, monkeypatch):
    home, directory = private
    row = {"url": "http://127.0.0.1:8090/openscreen"}
    issued = {"url": "http://127.0.0.1:8090/openscreen/mcp", "authorization": KEY}
    probed = []
    monkeypatch.setattr(integration_bindings, "_managed_target", lambda binding, app, name: (dict(binding), row))
    monkeypatch.setattr(integration_bindings, "_provision_app_credentials", lambda binding: dict(issued))
    monkeypatch.setattr(managed_mcp_protocol, "probe", probed.append)
    assert integration_bindings.preflight_openscreen(home, OPENSCREEN, lambda: None) == (row["url"], None)
    assert probed[0].url == issued["url"] and probed[0].timeout == 1800
    assert (directory / f"mcp-{OPENSCREEN['deployment_id']}.json").exists()
    # The host must issue this deployment's own private route and a well-formed bearer.
    for bad in ({**issued, "url": "http://127.0.0.1:8090/other/mcp"}, {**issued, "authorization": "Bearer short"},
                {**issued, "extra": "x"}):
        monkeypatch.setattr(integration_bindings, "_provision_app_credentials", lambda binding, bad=bad: dict(bad))
        with pytest.raises(ConnectionError):
            integration_bindings.preflight_openscreen(home, OPENSCREEN, lambda: None)
    monkeypatch.setattr(integration_bindings, "_managed_target",
                        lambda binding, app, name: (dict(binding), {"url": "https://openscreen.example.test"}))
    with pytest.raises(ConnectionError):
        integration_bindings.preflight_openscreen(home, OPENSCREEN, lambda: None)


def test_dispatch_adds_workspace_file_tools_and_answers_them_locally(monkeypatch):
    async def invoke(endpoint, method, params):
        assert method == "tools/list"
        return {"tools": [{"name": "exportVideo", "inputSchema": {"type": "object"}}]}

    monkeypatch.setattr(managed_mcp_protocol, "_invoke", invoke)
    endpoint = Upstream("http://127.0.0.1:8090/openscreen/mcp", KEY, "openscreen", 1800, "launch__demo-builder")
    calls = []
    local = (openscreen_files.TOOLS, lambda name, arguments: calls.append((name, arguments)) or {"content": []})
    status, reply = managed_mcp_protocol.dispatch(endpoint, {"jsonrpc": "2.0", "id": 1, "method": "tools/list"}, local=local)
    assert status == 200
    assert [tool["name"] for tool in reply["result"]["tools"]] == ["exportVideo", "saveExport", "uploadMedia"]
    status, reply = managed_mcp_protocol.dispatch(endpoint, {"jsonrpc": "2.0", "id": 2, "method": "tools/call",
                                                             "params": {"name": "saveExport", "arguments": {"path": "/srv/oma-media/a.mp4"}}},
                                                  local=local)
    assert status == 200 and calls == [("saveExport", {"path": "/srv/oma-media/a.mp4"})]


class FileServer(BaseHTTPRequestHandler):
    files: dict = {}
    seen: list = []

    def log_message(self, *args):
        pass

    def do_GET(self):
        self.seen.append(("GET", self.path, self.headers.get("Authorization")))
        body = self.files.get(self.path)
        if body is None:
            self.send_response(404)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_PUT(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        self.seen.append(("PUT", self.path, self.headers.get("Authorization")))
        self.files[self.path] = body
        self.send_response(200)
        self.send_header("Content-Length", "2")
        self.end_headers()
        self.wfile.write(b"{}")


@contextmanager
def file_server():
    FileServer.files, FileServer.seen = {}, []
    server = ThreadingHTTPServer(("127.0.0.1", 0), FileServer)
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield server.server_port
    finally:
        server.shutdown()
        server.server_close()


def agent_home(tmp_path: Path, agent: str) -> Path:
    home = tmp_path / "hermes"
    (home / "oma" / "agents" / agent / "saves").mkdir(parents=True)
    return home


def test_save_export_streams_into_only_the_calling_agents_saves(tmp_path: Path):
    agent = "launch__demo-builder"
    home = agent_home(tmp_path, agent)
    with file_server() as port:
        endpoint = Upstream(f"http://127.0.0.1:{port}/openscreen/mcp", KEY, "openscreen", 1800, agent)
        FileServer.files["/openscreen/files/launch__demo-builder/demo.mp4"] = b"\x00mp4" * 1000
        result = openscreen_files.call(home, endpoint, "saveExport", {"path": "/srv/oma-media/launch__demo-builder/demo.mp4"})
        payload = json.loads(result["content"][0]["text"])
        saved = home / "oma" / "agents" / agent / "saves" / "openscreen" / "demo.mp4"
        assert payload == {"savedTo": str(saved), "bytes": 4000}
        assert saved.read_bytes() == b"\x00mp4" * 1000
        assert FileServer.seen[-1] == ("GET", "/openscreen/files/launch__demo-builder/demo.mp4", KEY)
        # Renamed on request; nothing left behind from the download.
        openscreen_files.call(home, endpoint, "saveExport", {"path": "/srv/oma-media/launch__demo-builder/demo.mp4",
                                                              "name": "launch-demo.mp4"})
        assert sorted(p.name for p in saved.parent.iterdir()) == ["demo.mp4", "launch-demo.mp4"]
        for bad in ({"path": "/etc/passwd"}, {"path": "/srv/oma-media/../etc/passwd"},
                    {"path": "/srv/oma-media/a.mp4", "name": "../x.mp4"}, {"path": "/srv/oma-media/a.mp4", "name": "run.sh"}):
            assert openscreen_files.call(home, endpoint, "saveExport", bad)["isError"] is True
        missing = openscreen_files.call(home, endpoint, "saveExport", {"path": "/srv/oma-media/none.mp4"})
        assert missing["isError"] is True and "no file" in missing["content"][0]["text"]
        unbound = Upstream(endpoint.url, KEY, "openscreen", 1800, "")
        assert openscreen_files.call(home, unbound, "saveExport", {"path": "/srv/oma-media/a.mp4"})["isError"] is True


def test_save_export_refuses_a_symlinked_saves_folder(tmp_path: Path):
    agent = "launch__demo-builder"
    home = agent_home(tmp_path, agent)
    outside = tmp_path / "outside"
    outside.mkdir()
    (home / "oma" / "agents" / agent / "saves" / "openscreen").symlink_to(outside)
    with file_server() as port:
        endpoint = Upstream(f"http://127.0.0.1:{port}/openscreen/mcp", KEY, "openscreen", 1800, agent)
        FileServer.files["/openscreen/files/a.mp4"] = b"x"
        assert openscreen_files.call(home, endpoint, "saveExport", {"path": "/srv/oma-media/a.mp4"})["isError"] is True
    assert list(outside.iterdir()) == []


def test_upload_media_sends_a_saves_file_into_the_agents_inputs(tmp_path: Path):
    agent = "launch__demo-builder"
    home = agent_home(tmp_path, agent)
    saves = home / "oma" / "agents" / agent / "saves"
    (saves / "audio").mkdir()
    (saves / "audio" / "voiceover.m4a").write_bytes(b"voice" * 100)
    (saves / "notes.txt").write_text("not media")
    (tmp_path / "secret.mp3").write_bytes(b"secret")
    os.symlink(tmp_path / "secret.mp3", saves / "linked.mp3")
    with file_server() as port:
        endpoint = Upstream(f"http://127.0.0.1:{port}/openscreen/mcp", KEY, "openscreen", 1800, agent)
        result = openscreen_files.call(home, endpoint, "uploadMedia", {"file": "audio/voiceover.m4a"})
        assert json.loads(result["content"][0]["text"]) == {"path": f"/srv/oma-media/inputs/{agent}/voiceover.m4a", "bytes": 500}
        assert FileServer.files[f"/openscreen/files/inputs/{agent}/voiceover.m4a"] == b"voice" * 100
        assert FileServer.seen[-1][2] == KEY
        for bad in ("notes.txt", "linked.mp3", "../secret.mp3", "/etc/passwd", "audio/../../secret.mp3", "missing.mp3"):
            assert openscreen_files.call(home, endpoint, "uploadMedia", {"file": bad})["isError"] is True
    assert b"secret" not in b"".join(FileServer.files.values())
