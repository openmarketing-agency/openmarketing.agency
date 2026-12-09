from base64 import b64encode
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import subprocess
import sys
from threading import Event, Lock, Thread
from types import SimpleNamespace
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pytest
from hermes_yaml import safe_dump, safe_load

from tests.oma_campaign_fixtures import bundle
from hermes_cli.oma_workspace import composio_status, server
from hermes_cli.oma_workspace import integration_bindings as bindings

DEPLOYMENT = "74f98ef1-888f-4fb8-ad4e-89eb1c38ff1c"
BINDING = {"source": "oma-managed", "instance_id": "inst_0123456789ab", "app_id": "wordpress",
           "deployment_id": DEPLOYMENT}


@pytest.fixture(autouse=True)
def no_cached_composio_answers(monkeypatch):
    monkeypatch.setattr(composio_status, "_ANSWERS", {})


@pytest.fixture
def campaign(tmp_path):
    root = tmp_path / "hermes" / "oma"
    path = root / "campaigns" / "test" / "config.yaml"
    path.parent.mkdir(parents=True)
    path.write_text(safe_dump({"id": "test", "name": "Test", "integrations": ["wordpress-com"]}))
    return root, path


@pytest.fixture
def managed_wordpress(tmp_path, monkeypatch):
    private = tmp_path / "connector-private"
    private.mkdir(mode=0o700)
    monkeypatch.setenv("OMA_CONNECTOR_PRIVATE_DIR", str(private))
    for role, token in (("INVENTORY", "8" * 64), ("PROVISION", "9" * 64)):
        key = tmp_path / f"{role}.key"
        key.write_text(token)
        key.chmod(0o600)
        monkeypatch.setenv(f"OMA_APP_MANAGER_{role}_KEY_FILE", str(key))
    state = {"posts": [], "probes": [], "listmonk_permissions": sorted(bindings.LISTMONK_SCOPES), "issued": {"username": "managed-publisher", "application_password": "issued-password",
                                                    "credential_id": "fixture-id"}}

    class Handler(BaseHTTPRequestHandler):
        def respond(self, status, payload):
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps(payload).encode())

        def do_GET(self):
            if self.path == "/apps":
                status = 200 if self.headers.get("Authorization") == "Bearer " + "8" * 64 else 401
                self.respond(status, state["inventory"])
            elif self.path == "/api/profile":
                assert self.headers["Host"] == f"listmonk.oma.localhost:{state['port']}"
                self.respond(200, {"data": {"username": state["issued"]["username"], "type": "api", "status": "enabled",
                                             "user_role": {"permissions": state["listmonk_permissions"]}}})
            elif self.path == "/api/campaigns?per_page=1&no_body=true":
                assert self.headers["Host"] == f"listmonk.oma.localhost:{state['port']}"
                state["probes"].append(self.headers["Authorization"])
                self.respond(200, {"data": {"results": []}})
            else:
                assert self.path.startswith("/?rest_route=%2Fwp%2Fv2%2Fusers%2Fme&")
                assert self.headers["Host"] == f"wordpress.oma.localhost:{state['port']}"
                state["probes"].append(self.headers["Authorization"])
                self.respond(*state.get("probe_responses", {}).get(self.headers["Authorization"],
                    (200, {"capabilities": {"edit_posts": True, "publish_posts": True}})))

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            state["posts"].append((self.path, self.headers.get("Authorization"), body))
            if on_provision := state.get("on_provision"):
                on_provision()
            if state.pop("drop_response", False):
                return
            self.respond(state.get("provision_status", 200), state["issued"])

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as bridge:
        state["port"] = bridge.server_port
        state["deployment"] = {"deployment_id": DEPLOYMENT, "deployment_name": "Old label", "state": "running",
                               "url": f"http://wordpress.oma.localhost:{bridge.server_port}"}
        state["inventory"] = {"initialized": True, "instance_id": BINDING["instance_id"], "apps": [
            {"app_id": "wordpress", "installable": True, "deployment": state["deployment"]}]}
        monkeypatch.setenv("OMA_APP_MANAGER_URL", f"http://127.0.0.1:{bridge.server_port}")
        thread = Thread(target=bridge.serve_forever, daemon=True)
        thread.start()
        try:
            yield state
        finally:
            bridge.shutdown()
            thread.join()


def _connect(root, path, *, binding=BINDING, campaign_id="test", **extra):
    return server.update_campaign_integration_connection(root, campaign_id, {
        "revision": sha256(path.read_bytes()).hexdigest(), "integration_id": "wordpress", "binding": binding, **extra,
    }, Lock())


def test_wordpress_explicit_connect_bootstraps_once_and_keeps_secrets_private(campaign, managed_wordpress):
    root, path = campaign
    state = managed_wordpress
    url = state["deployment"]["url"]
    rows = server.campaign_tool_connections(root, "test")["integrations"]
    with pytest.raises(ConnectionError):
        bindings.resolve_wordpress(root.parent, BINDING)
    assert state["posts"] == state["probes"] == []

    result = _connect(root, path)
    assert _connect(root, path) == result
    assert state["posts"] == [("/apps/credentials", "Bearer " + "9" * 64,
                              {key: value for key, value in BINDING.items() if key != "source"})]
    assert state["probes"] == ["Basic " + b64encode(b"managed-publisher:issued-password").decode()] * 2
    assert rows[0]["name"] == "WordPress"
    assert rows[0]["deployments"] == [{**state["posts"][0][2], "url": url, "state": "running"}]
    saved = safe_load(path.read_text())
    assert saved["integration_connections"] == {"wordpress": BINDING}
    assert bindings.resolve_wordpress(root.parent, BINDING) == {
        "url": url, "username": "managed-publisher", "application_password": "issued-password",
    }
    public = server.campaign_tool_connections(root, "test")["integrations"][0]
    assert public["local_status"] == "connected"
    assert not public["applied"]
    for secret in state["issued"].values():
        assert secret not in path.read_text()
        assert secret not in str((public, result))


def test_listmonk_connect_uses_managed_api_access_without_browser_credentials(campaign, managed_wordpress):
    root, path = campaign
    state = managed_wordpress
    profile = {**BINDING, "app_id": "listmonk"}
    path.write_text(safe_dump({"id": "test", "name": "Test", "integrations": ["listmonk"]}))
    url = f"http://listmonk.oma.localhost:{state['port']}"
    state["inventory"]["apps"] = [{"app_id": "listmonk", "installable": True,
                                    "deployment": {**state["deployment"], "url": url}}]
    state["issued"] = {"username": "oma_connect_" + "a" * 32, "api_token": "A" * 48}

    def connect():
        return server.update_campaign_integration_connection(root, "test", {
            "revision": sha256(path.read_bytes()).hexdigest(), "integration_id": "listmonk", "binding": profile,
        }, Lock())

    assert server.campaign_tool_connections(root, "test")["integrations"][0]["local_status"] == "running"
    assert state["posts"] == state["probes"] == []
    result = connect()
    assert connect() == result
    assert state["posts"] == [("/apps/credentials", "Bearer " + "9" * 64,
                               {key: value for key, value in profile.items() if key != "source"})]
    header = "Basic " + b64encode(f"{state['issued']['username']}:{state['issued']['api_token']}".encode()).decode()
    assert state["probes"] == [header, header]
    saved = safe_load(path.read_text())
    assert saved["integration_connections"] == {"listmonk": profile}
    public = server.campaign_tool_connections(root, "test")["integrations"][0]
    assert public["local_status"] == "connected"
    for secret in state["issued"].values():
        assert secret not in path.read_text()
        assert secret not in str((public, result))
    assert bindings.resolve_listmonk(root.parent, profile) == {"url": url, **state["issued"]}


def test_listmonk_connect_upgrades_a_read_only_credential_from_an_earlier_release(campaign, managed_wordpress):
    root, path = campaign
    state = managed_wordpress
    profile = {**BINDING, "app_id": "listmonk"}
    path.write_text(safe_dump({"id": "test", "name": "Test", "integrations": ["listmonk"],
                               "integration_connections": {"listmonk": profile}}))
    url = f"http://listmonk.oma.localhost:{state['port']}"
    state["inventory"]["apps"] = [{"app_id": "listmonk", "installable": True,
                                    "deployment": {**state["deployment"], "url": url}}]
    state["issued"] = {"username": "oma_connect_" + "a" * 32, "api_token": "A" * 48}
    bindings.save_credentials(root.parent, profile, url, bindings.ListmonkCredentials(**state["issued"]))
    state["listmonk_permissions"] = ["campaigns:get_all"]
    state["on_provision"] = lambda: state.update(listmonk_permissions=sorted(bindings.LISTMONK_SCOPES))
    server.update_campaign_integration_connection(root, "test", {
        "revision": sha256(path.read_bytes()).hexdigest(), "integration_id": "listmonk", "binding": profile,
    }, Lock())
    # The host upgrades the same API user in place.
    assert [route for route, _, _ in state["posts"]] == ["/apps/credentials"]
    assert bindings.resolve_listmonk(root.parent, profile) == {"url": url, **state["issued"]}


def test_workspace_provisioning_reads_the_supervisors_private_input_descriptor(managed_wordpress, tmp_path):
    key_file = tmp_path / "PROVISION.key"
    key_file.chmod(0o400)
    script = (
        "import os\n"
        "from hermes_cli.oma_workspace.integration_bindings import _provision_wordpress\n"
        f"binding = {BINDING!r}\n"
        "assert os.read(0, 1)\n"
        "assert _provision_wordpress(binding) == _provision_wordpress(binding)\n"
    )
    with key_file.open("rb") as stdin:
        subprocess.run([sys.executable, "-c", script], stdin=stdin, check=True, timeout=10,
                       env={**os.environ, "OMA_APP_MANAGER_PROVISION_KEY_FILE": "/proc/self/fd/0"})
    assert len(managed_wordpress["posts"]) == 2
    assert all(auth == "Bearer " + "9" * 64 for _, auth, _ in managed_wordpress["posts"])


@pytest.mark.parametrize("failure", ["browser-credentials", "wrong-instance", "replaced", "unhealthy", "unsafe-url",
                                     "no-sandbox", "no-key", "public-key-file", "stale-revision"])
def test_managed_wordpress_validates_intent_before_issuing(campaign, managed_wordpress, monkeypatch, tmp_path, failure):
    root, path = campaign
    before = path.read_bytes()
    extra = {}
    if failure == "browser-credentials":
        extra["credentials"] = {"username": "publisher", "application_password": "not-for-workspace-http"}
    elif failure == "wrong-instance":
        managed_wordpress["inventory"]["instance_id"] = "inst_0123456789ac"
    elif failure == "replaced":
        managed_wordpress["deployment"]["deployment_id"] = "0ba41d54-aa5f-4a75-9251-ac967b195f54"
    elif failure == "unhealthy":
        managed_wordpress["deployment"]["state"] = "stopped"
    elif failure == "unsafe-url":
        managed_wordpress["deployment"]["url"] = "http://blog.example.test"
    elif failure == "no-sandbox":
        monkeypatch.setenv("OMA_CONNECTOR_PRIVATE_DIR", str(root))
    elif failure == "no-key":
        monkeypatch.delenv("OMA_APP_MANAGER_PROVISION_KEY_FILE")
    elif failure == "public-key-file":
        (tmp_path / "PROVISION.key").chmod(0o644)
    else:
        extra["revision"] = "0" * 64
    with pytest.raises(server.WorkspaceError) as error:
        _connect(root, path, **extra)
    assert error.value.status == (409 if failure == "stale-revision" else 422)
    assert managed_wordpress["posts"] == managed_wordpress["probes"] == []
    assert path.read_bytes() == before


@pytest.mark.parametrize("failure", ["timeout", "bare-401", "permission", "revoked", "replacement-rejected", "commit"])
def test_connect_rotates_only_after_explicit_wordpress_rejection(campaign, managed_wordpress, monkeypatch, failure):
    root, path = campaign
    state = managed_wordpress
    _connect(root, path)
    before = path.read_bytes()
    old = bindings.resolve_wordpress(root.parent, BINDING)
    old_auth = "Basic " + b64encode(b"managed-publisher:issued-password").decode()
    state["issued"]["application_password"] = "rotated-password"
    state["probe_responses"] = {old_auth: (401, {"code": "incorrect_password"})}
    if failure == "timeout":
        import httpx

        def timed_out(*args, **kwargs):
            raise httpx.ReadTimeout("fixture timeout")

        monkeypatch.setattr(httpx.Client, "stream", timed_out)
    elif failure == "bare-401":
        state["probe_responses"][old_auth] = (401, {"code": "rest_not_logged_in"})
    elif failure == "permission":
        state["probe_responses"][old_auth] = (200, {"capabilities": {"edit_posts": True, "publish_posts": False}})
    elif failure == "replacement-rejected":
        new_auth = "Basic " + b64encode(b"managed-publisher:rotated-password").decode()
        state["probe_responses"][new_auth] = (401, {"code": "incorrect_password"})
    elif failure == "commit":
        def refuse_write(*args):
            raise OSError("fixture write failure")

        monkeypatch.setattr(server, "replace_file", refuse_write)

    if failure == "revoked":
        _connect(root, path)
        assert bindings.resolve_wordpress(root.parent, BINDING)["application_password"] == "rotated-password"
    else:
        with pytest.raises(server.WorkspaceError) as error:
            _connect(root, path)
        assert "rotated-password" not in str(error.value)
        assert bindings.resolve_wordpress(root.parent, BINDING) == old
    assert len(state["posts"]) == (2 if failure in {"revoked", "replacement-rejected", "commit"} else 1)
    assert path.read_bytes() == before


@pytest.mark.parametrize("failure", ["lost-response", "host-status", "extra-field", "target-changed", "revision-changed"])
def test_failed_wordpress_bootstrap_leaves_binding_and_retries_exact_tuple(campaign, managed_wordpress, failure):
    root, path = campaign
    state = managed_wordpress
    _connect(root, path, binding=None)
    before = path.read_bytes()
    if failure == "lost-response":
        state["drop_response"] = True
    elif failure == "host-status":
        state["provision_status"] = 307
    elif failure == "extra-field":
        state["issued"]["admin_password"] = "must-not-persist"
    elif failure == "target-changed":
        state["on_provision"] = lambda: state["deployment"].update(state="stopped")
    else:
        state["on_provision"] = lambda: path.write_bytes(before + b"# concurrent edit\n")
    with pytest.raises(server.WorkspaceError) as error:
        _connect(root, path)
    assert error.value.status == (409 if failure == "revision-changed" else 422)
    assert safe_load(path.read_bytes()) == safe_load(before)
    state["issued"].pop("admin_password", None)
    state["deployment"]["state"] = "running"
    state.pop("on_provision", None)
    state.pop("provision_status", None)
    with pytest.raises(ConnectionError):
        bindings.resolve_wordpress(root.parent, BINDING)
    _connect(root, path)
    assert len(state["posts"]) == 2 and state["posts"][0] == state["posts"][1]


def test_concurrent_campaign_connect_cannot_issue_until_first_commit(campaign, managed_wordpress, monkeypatch):
    root, path = campaign
    second = path.parent.parent / "second" / "config.yaml"
    second.parent.mkdir()
    second.write_text(safe_dump({"id": "second", "integrations": ["wordpress"]}))
    save = bindings.save_credentials
    writing, release = Event(), Event()

    def blocked_save(*args):
        writing.set()
        assert release.wait(5)
        return save(*args)

    monkeypatch.setattr(bindings, "save_credentials", blocked_save)
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(_connect, root, path)
        try:
            assert writing.wait(5)
            with pytest.raises(server.WorkspaceError) as error:
                _connect(root, second, campaign_id="second")
            assert error.value.status == 429
        finally:
            release.set()
        pending.result(timeout=5)
    _connect(root, second, campaign_id="second")
    assert len(managed_wordpress["posts"]) == 1


def test_clear_preserves_an_explicit_disconnect_and_checks_revision(campaign):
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
    assert current["integrations"][0]["explicit"]
    assert not current["integrations"][0]["applied"]
    with pytest.raises(server.WorkspaceError) as stale:
        server.update_campaign_integration_connection(root, "test", {
            "revision": original["revision"], "integration_id": "wordpress", "binding": None,
        }, Lock())
    assert stale.value.status == 409


def test_wordpress_credentials_are_private_and_target_is_exact(campaign, tmp_path, monkeypatch):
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
    bindings.save_credentials(root.parent, BINDING, active["url"], bindings.WordPressCredentials("publisher", password))
    [credential_file] = private.glob("*.json")
    legacy = credential_file.read_bytes()
    verified = []
    monkeypatch.setattr(bindings, "probe_wordpress", lambda *args: verified.append(args))
    before = server.campaign_tool_connections(root, "test")
    server.update_campaign_integration_connection(root, "test", {
        "revision": before["revision"], "integration_id": "wordpress", "binding": BINDING,
    }, Lock())
    resolved = bindings.resolve_wordpress(root.parent, BINDING)
    assert resolved == {"url": active["url"], "username": "publisher", "application_password": password}
    assert credential_file.read_bytes() == legacy
    assert verified == [(active["url"], "publisher", password)]
    assert password not in path.read_text()
    assert password not in str(server.campaign_tool_connections(root, "test"))
    assert server.app_deployment_usage(root, DEPLOYMENT) == {"campaigns": [{"id": "test", "name": "Test"}]}
    active["deployment_id"] = "0ba41d54-aa5f-4a75-9251-ac967b195f54"
    with pytest.raises(ConnectionError, match="replaced"):
        bindings.resolve_wordpress(root.parent, BINDING)
    assert server.campaign_tool_connections(root, "test")["integrations"][0]["local_status"] == "replaced"


def test_router_requires_a_saved_campaign_selection(tmp_path):
    from hermes_cli.config import atomic_config_write
    from hermes_cli.oma_campaigns.connection_state import role_routing
    from hermes_cli.oma_campaigns.defaults import snapshot

    atomic_config_write(tmp_path / "config.yaml", {"mcp_servers": {
        "composio": {"url": "https://backend.composio.dev/tool_router/v3/router/mcp"},
        "operator": {"url": "https://tools.example.com/mcp"},
    }})
    legacy, _ = snapshot(tmp_path, {"integrations": ["wordpress-com"]})
    assert "composio" in legacy["mcp_servers"]
    explicit = {"integrations": ["wordpress-com", "github"], "integration_connections": {"wordpress": None}}
    defaults, _ = snapshot(tmp_path, explicit)
    routed = role_routing(explicit, defaults["mcp_servers"], {}, {})
    assert set(routed["mcp_servers"]) == {"operator"}
    stale_override = {"integration_connections": {"github": {"source": "composio"}}}
    assert role_routing(explicit, defaults["mcp_servers"], stale_override, {}) == routed


def test_sync_keeps_one_shared_router_until_the_last_app_switches_source(bundle, monkeypatch, tmp_path):
    from agent.secret_scope import load_env_file
    from hermes_cli.config import atomic_config_replace, read_user_config_raw
    from hermes_cli.oma_campaigns.source import read_mapping
    from hermes_cli.oma_campaigns.sync import sync_campaign

    home, source, main = bundle
    path = source / "campaigns/demo/config.yaml"
    composio = {"url": "https://backend.composio.dev/tool_router/v3/router/mcp",
                "headers": {"x-api-key": "${COMPOSIO_API_KEY}"}}
    atomic_config_replace(home / "config.yaml", {"mcp_servers": {"composio": composio}})
    (home / ".env").write_text("COMPOSIO_API_KEY=ak_fixture\n")
    atomic_config_replace(path, {**read_mapping(path), "integrations": ["github", "slack", "wordpress"]})
    assert main(["install", "demo"]) == 0
    profile = home / "profiles/demo__publisher/config.yaml"
    native = read_user_config_raw(profile)
    assert "composio" not in native.get("mcp_servers", {})
    operator = {"url": "https://operator.example.test/mcp"}
    atomic_config_replace(profile, {**native, "mcp_servers": {"manual": operator}})
    monkeypatch.setattr(server, "query_campaign_composio", lambda _root, slugs, **_: (True, dict.fromkeys(slugs, True), None))
    registry = path.parent / "endpoints.json"
    registry.write_text('{"docs":{"name":"Approved Docs","url":"https://docs.example.test/mcp","ip":"1.1.1.1"}}')
    monkeypatch.setenv("OMA_EXTERNAL_MCP_ENDPOINTS_FILE", str(registry))
    monkeypatch.setattr(server, "check_tools", lambda *args, **kwargs: None)
    monkeypatch.setattr(bindings, "preflight_wordpress", lambda *args: ("https://blog.example.test/", None))
    private = tmp_path / "connector-private"
    private.mkdir(mode=0o700)
    monkeypatch.setenv("OMA_CONNECTOR_PRIVATE_DIR", str(private))

    def choose(app, binding):
        return server.update_campaign_integration_connection(source, "demo", {
            "revision": sha256(path.read_bytes()).hexdigest(), "integration_id": app, "binding": binding,
        }, Lock())

    def sync_and_check(apps):
        assert not all(row["applied"] for row in server.campaign_tool_connections(source, "demo")["integrations"])
        sync_campaign(home, "demo")
        saved = read_mapping(path)["integration_connections"]
        rows = server.campaign_tool_connections(source, "demo")["integrations"]
        assert all(row["applied"] for row in rows)
        assert [row["id"] for row in rows if row["effective_source"] == "composio"] == apps
        if apps:
            assert saved["composio"] == {"source": "composio", "integrations": apps}
        else:
            assert "composio" not in saved
        for agent in read_mapping(path)["agents"]:
            agent_profile = home / "profiles" / agent
            synced = read_user_config_raw(agent_profile / "config.yaml")
            assert synced.get("mcp_servers", {}).get("composio") == (composio if apps else None)
            assert ("mcp-composio" in synced["agent"]["enabled_toolsets"]) == bool(apps)
            assert load_env_file(agent_profile / ".env").get("COMPOSIO_API_KEY") == ("ak_fixture" if apps else None)
        assert read_user_config_raw(profile)["mcp_servers"]["manual"] == operator

    choose("github", {"source": "composio"})
    choose("slack", {"source": "composio"})
    choose("wordpress", BINDING)
    assert read_mapping(path)["integration_connections"] == {
        "composio": {"source": "composio", "integrations": ["github", "slack"]}, "wordpress": BINDING,
    }
    atomic_config_replace(path, {**read_mapping(path), "integration_connections": {
        "github": {"source": "composio"}, "slack": {"source": "composio"}, "wordpress": BINDING,
    }})
    sync_and_check(["github", "slack"])
    external = {"source": "external-mcp", "endpoint_id": "docs"}
    choose("github", external)
    sync_and_check(["slack"])
    choose("slack", external)
    sync_and_check([])
    assert read_mapping(path)["integration_connections"] == {"github": external, "slack": external, "wordpress": BINDING}
    assert load_env_file(home / ".env")["COMPOSIO_API_KEY"] == "ak_fixture"


def test_campaign_sync_compiles_an_inline_external_mcp_only_for_an_approved_url(bundle, monkeypatch, tmp_path):
    from agent.secret_scope import load_env_file
    from hermes_cli.config import atomic_config_replace, read_user_config_raw
    from hermes_cli.oma_campaigns.source import read_mapping
    from hermes_cli.oma_campaigns.sync import sync_campaign

    home, source, main = bundle
    path = source / "campaigns/demo/config.yaml"
    atomic_config_replace(path, {**read_mapping(path), "integrations": ["github"]})
    assert main(["install", "demo"]) == 0
    url = "https://docs.example.test/mcp"
    key = "OMA_DIRECT_MCP_DOCS__API_KEY"
    headers = {"authorization": "Bearer ${" + key + "}"}
    direct = {"source": "external-mcp", "url": url, "headers": headers}
    config = read_mapping(path)
    atomic_config_replace(path, {**config, "integration_connections": {"github": direct}})
    registry = tmp_path / "endpoints.json"
    monkeypatch.setenv("OMA_EXTERNAL_MCP_ENDPOINTS_FILE", str(registry))
    with pytest.raises(ValueError, match="operator-approved"):
        sync_campaign(home, "demo")

    registry.write_text(json.dumps({"docs": {"name": "Docs", "url": url, "ip": "1.1.1.1"}}))
    other_key = "OMA_DIRECT_MCP_DOCS_OTHER__API_KEY"
    misbound = {**direct, "headers": {"authorization": "Bearer ${" + other_key + "}"}}
    atomic_config_replace(path, {**config, "integration_connections": {"github": misbound}})
    with pytest.raises(ValueError, match="endpoint-scoped"):
        sync_campaign(home, "demo")
    atomic_config_replace(path, {**config, "integration_connections": {"github": direct}})
    sync_campaign(home, "demo")
    for agent in config["agents"]:
        profile = home / "profiles" / agent / "config.yaml"
        assert read_user_config_raw(profile)["mcp_servers"]["oma-external-github"] == {
            "oma_approved_endpoint": "docs", "url": url, "headers": headers,
        }
    row, = server.campaign_tool_connections(source, "demo")["integrations"]
    assert row["binding"] == {"source": "external-mcp", "endpoint_id": "docs"}
    assert read_mapping(path)["integration_connections"] == {"github": direct}
    for agent in config["agents"]:
        assert key not in load_env_file(home / "profiles" / agent / ".env")

    worker = source / "agents/demo__worker/config.yaml"
    atomic_config_replace(worker, {**read_mapping(worker), "integration_connections": {"github": None}})
    monkeypatch.setenv("PYTHONPATH", str(Path(server.__file__).resolve().parents[2]))
    request = {"revision": sha256(path.read_bytes()).hexdigest(), "env": {key: "secret_fixture"}}
    with pytest.raises(server.WorkspaceError, match="Only supply credentials referenced"):
        server.sync_campaign_configuration(source, "demo", {**request, "env": {other_key: "unrelated_fixture"}})
    server.sync_campaign_configuration(source, "demo", request)
    for agent in config["agents"]:
        stored = load_env_file(home / "profiles" / agent / ".env")
        assert stored.get(key) == (None if agent == "demo__worker" else "secret_fixture")
    assert "secret_fixture" not in path.read_text()


def test_external_only_integration_can_connect_and_sync_registered_endpoint(bundle, monkeypatch, tmp_path):
    from hermes_cli.config import atomic_config_replace, read_user_config_raw
    from hermes_cli.oma_campaigns.integrations import integration_catalog
    from hermes_cli.oma_campaigns.source import read_mapping
    from hermes_cli.oma_campaigns.sync import sync_campaign

    home, source, main = bundle
    path = source / "campaigns/demo/config.yaml"
    # The built-in catalog currently has no external-only entry. Exercise one without tying
    # the contract to whether a future catalog entry also gains a local or Composio provider.
    key = "fixture-external-docs"
    monkeypatch.setitem(integration_catalog(), key, {"name": "Fixture Documents", "composio": None})
    atomic_config_replace(path, {**read_mapping(path), "integrations": [key, "github"]})
    assert main(["install", "demo"]) == 0
    profile = home / "profiles/demo__publisher/config.yaml"
    native = read_user_config_raw(profile)
    manual = {"url": "https://operator.example.test/mcp"}
    atomic_config_replace(profile, {**native, "mcp_servers": {**native.get("mcp_servers", {}), "manual": manual}})

    registry = tmp_path / "registry.json"
    monkeypatch.setenv("OMA_EXTERNAL_MCP_ENDPOINTS_FILE", str(registry))
    [row, _] = server.campaign_tool_connections(source, "demo")["integrations"]
    assert row["name"] == "Fixture Documents" and row["local"] is False and row["composio"] is None
    assert row["external_endpoints"] == []
    url = "https://docs.example.test/mcp"
    registry.write_text(json.dumps({"docs": {"name": "Approved Docs", "url": url, "ip": "1.1.1.1"}}))
    [row, other] = server.campaign_tool_connections(source, "demo")["integrations"]
    assert row["external_endpoints"] == other["external_endpoints"] == [{"id": "docs", "name": "Approved Docs"}]
    checked = []

    def check_endpoint(target, *, endpoint_id, endpoint):
        checked.append((target, endpoint_id, endpoint.url))

    monkeypatch.setattr(server, "check_tools", check_endpoint)

    def choose(binding, integration_id=key):
        return server.update_campaign_integration_connection(source, "demo", {
            "revision": sha256(path.read_bytes()).hexdigest(), "integration_id": integration_id, "binding": binding,
        }, Lock())

    approved = {"source": "external-mcp", "endpoint_id": "docs"}
    with pytest.raises(server.WorkspaceError, match="operator-approved"):
        choose({**approved, "endpoint_id": "unregistered"})
    with pytest.raises(server.WorkspaceError, match="not both"):
        choose({**approved, "url": url})
    with pytest.raises(server.WorkspaceError, match="campaign YAML"):
        choose({"source": "external-mcp", "url": url})
    choose(approved)
    assert checked == [(url, "docs", url)]
    saved, unselected = server.campaign_tool_connections(source, "demo")["integrations"]
    assert saved["binding"] == approved and not saved["applied"]
    assert unselected["effective_source"] is None

    sync_campaign(home, "demo")
    synced = read_user_config_raw(profile)
    assert synced["mcp_servers"] == {"manual": manual, f"oma-external-{key}": {"oma_approved_endpoint": "docs"}}
    assert f"mcp-oma-external-{key}" in synced["agent"]["enabled_toolsets"]
    applied, _ = server.campaign_tool_connections(source, "demo")["integrations"]
    assert applied["applied"]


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
                               "integration_connections": {"github": {"source": "composio"}}}))
    default = root / "agents/default/config.yaml"
    default.parent.mkdir(parents=True)
    default.write_text(safe_dump({"id": "default", "composio_router": {
        "url": "https://backend.composio.dev/tool_router/id/mcp", "headers": {"x-api-key": "${COMPOSIO_API_KEY}"},
    }}))
    (root.parent / ".env").write_text("COMPOSIO_API_KEY=ak_fixture\n")
    monkeypatch.setattr(bindings, "load_inventory", lambda: {"initialized": True, "instance_id": BINDING["instance_id"],
        "apps": [{"app_id": "wordpress", "deployment": {"deployment_id": DEPLOYMENT, "state": "running",
                  "deployment_name": "Blog", "url": "https://blog.example.test"}}]})

    def unavailable(_url, _headers, toolkits, **_):
        assert toolkits == ["github", "wordpress_com"]
        raise server.MCPCheckError("Unavailable")

    monkeypatch.setattr(composio_status, "toolkit_connections", unavailable)
    result = server.campaign_tool_connections(root, "test")
    assert result["configured"] and result["connections"] == {}
    rows = {row["id"]: row for row in result["integrations"]}
    assert rows["wordpress"]["local_status"] == "running"
    assert rows["wordpress"]["composio_status"] == "not-selected"
    assert rows["github"]["composio_status"] == "unavailable"


@pytest.mark.parametrize("inline", [False, True])
def test_external_mcp_runtime_uses_same_policy_as_probes(tmp_path, monkeypatch, inline):
    import json
    import anyio
    from tools import mcp_approved_http as policy
    from tools.mcp_tool import MCPServerTask, sdk_httpx

    path = tmp_path / "registry.json"
    monkeypatch.setenv("OMA_EXTERNAL_MCP_ENDPOINTS_FILE", str(path))
    url = "https://docs.example.test/mcp"
    endpoint = {"name": "Docs", "url": url, "ip": "1.1.1.1"}
    path.write_text(json.dumps({"docs": endpoint}))
    client_factory = policy.approved_http_client
    httpx = sdk_httpx()
    seen = []

    def respond(request):
        assert request.url.host == "1.1.1.1"
        assert request.headers["Host"] == "docs.example.test"
        assert request.headers.get("Authorization") == ("Bearer fixture-auth" if inline else None)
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

    monkeypatch.setattr(policy, "approved_http_client", lambda sdk, key, endpoint, **options:
                        client_factory(sdk, key, endpoint, transport=sdk.MockTransport(respond), **options))

    async def check():
        task = MCPServerTask("oma-external-wordpress")
        config = {policy.POLICY_KEY: "docs", "headers": {"Authorization": "Bearer fixture-auth"}}
        if inline:
            config["url"] = url
        try:
            with anyio.fail_after(5):
                await task.start(config)
            assert task.session is not None
        finally:
            await task.shutdown()
        if inline:
            path.write_text(json.dumps({"docs": {**endpoint, "url": "https://new.example.test/mcp"}}))
            with pytest.raises(ValueError, match="no longer matches"):
                await MCPServerTask("oma-external-wordpress")._run_approved_http(config)

    anyio.run(check)
    assert set(seen) == {"initialize", "notifications/initialized", "tools/list"}


def test_default_agent_saves_composio_with_other_connections():
    from hermes_cli.oma_campaigns.connection_state import role_routing
    from hermes_cli.oma_campaigns.schema import validate_record

    router = {"url": "https://connect.composio.dev/mcp", "headers": {"x-api-key": "${COMPOSIO_API_KEY}"}}
    record = {"id": "default", "name": "Default", "description": "Default agent", "campaign_id": None,
              "integration_connections": {"slack": None}}
    server.update_default_composio_server(record, router["url"], "x-api-key", "fixture")
    assert record["integration_connections"] == {"slack": None, "composio": {"source": "composio", **router}}
    assert "composio_router" not in record
    validate_record("agent", record, "default")
    assert server.default_composio_server(record) == {"url": router["url"], "hasKey": True, "header": "x-api-key"}
    assert role_routing(None, {}, record, {})["mcp_servers"] == {"composio": router}

    server.update_default_composio_server(record, "", None, None)
    assert record["integration_connections"] == {"slack": None, "composio": None}
    validate_record("agent", record, "default")
    assert server.default_composio_server(record) is None
    assert role_routing(None, {}, record, {"mcp_servers": {"composio": router}})["mcp_servers"] == {}


def test_default_agent_reads_the_legacy_composio_router_layout_only_when_exact():
    from hermes_cli.oma_workspace.server import default_composio_server, legacy_default_composio_router

    router = {"url": "https://backend.composio.dev/tool_router/abc/mcp", "headers": {"x-api-key": "${COMPOSIO_API_KEY}"}}
    legacy = {"mcp_servers": {"composio": router}}
    assert legacy_default_composio_router(legacy) == router
    assert default_composio_server(legacy) == {"url": router["url"], "hasKey": True, "header": "x-api-key"}
    # The current field wins, and near-miss layouts are not taken for setup's router.
    assert default_composio_server({**legacy, "composio_router": {**router, "headers": {}}})["hasKey"] is False
    assert default_composio_server({**legacy, "composio_router": router,
                                    "integration_connections": {"composio": None}}) is None
    for record in ({"mcp_servers": {"composio": router, "other": router}},
                   {"mcp_servers": {"composio": {**router, "timeout": 5}}},
                   {"mcp_servers": {"composio": {**router, "headers": {"x-api-key": "literal-key"}}}},
                   {"mcp_servers": {"composio": {**router, "headers": {**router["headers"], "x-extra": "1"}}}}):
        assert legacy_default_composio_router(record) is None


def test_composio_is_the_default_source_for_connected_toolkits(campaign, monkeypatch):
    from threading import Lock

    root, path = campaign
    path.write_text(safe_dump({
        "id": "test", "integrations": ["github", "google-search-console", "google-analytics", "gmail", "hacker-news"],
        "tool_suggestions": ["github", "slack", "workspace-only-test-provider", "composio"],
        "integration_connections": {
            "google-analytics": {"source": "external-mcp", "endpoint_id": "docs"},
            "google-search-console": None,
        },
    }))
    default = root / "agents/default/config.yaml"
    default.parent.mkdir(parents=True)
    default.write_text(safe_dump({"id": "default", "integration_connections": {"composio": {
        "source": "composio", "url": "https://connect.composio.dev/mcp",
        "headers": {"x-consumer-api-key": "${COMPOSIO_API_KEY}"},
    }}}))
    (root.parent / ".env").write_text("COMPOSIO_API_KEY=ck_fixture\n")
    reported = {"github": True, "google_search_console": True, "google_analytics": True, "gmail": False, "slack": True}
    probes = []

    def check(_url, _headers, toolkits, *, names):
        assert names["github"] == "GitHub"
        probes.append(toolkits)
        return {slug: reported[slug] for slug in toolkits if slug in reported}

    monkeypatch.setattr(composio_status, "toolkit_connections", check)

    before = path.read_bytes()
    token = "c" * 64
    with server.WorkspaceHTTPServer(("127.0.0.1", 0), root, token) as http:
        thread = Thread(target=http.serve_forever, daemon=True)
        thread.start()
        url = f"http://127.0.0.1:{http.server_port}/workspace/campaigns/test/tool-connections"
        headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
        try:
            with urlopen(Request(url, headers=headers), timeout=5) as response:
                report = json.load(response)
                assert not report["integrations"][0]["explicit"]
                assert "slack" not in report["connections"]
            assert path.read_bytes() == before
            with pytest.raises(HTTPError) as invalid:
                urlopen(Request(url, headers=headers, data=b'{"integration_id":"github"}'), timeout=5)
            assert invalid.value.code == 422
            assert path.read_bytes() == before
            with urlopen(Request(url, headers=headers, data=b"{}"), timeout=5) as response:
                refreshed = json.load(response)
            assert len(probes) == 1, "the refresh reuses the cached lookup, also after persisting defaults"
            with urlopen(Request(url, headers=headers, data=b'{"fresh": true}'), timeout=5) as response:
                assert json.load(response)["revision"] == refreshed["revision"]
            assert len(probes) == 2, "Check again asks Composio"
        finally:
            http.shutdown()
            thread.join()
    rows = {row["id"]: row for row in refreshed["integrations"]}
    # Connected and unset: defaults to Composio.
    assert rows["github"]["binding"] == {"source": "composio"} and rows["github"]["composio_status"] == "connected"
    # Not connected in Composio, no toolkit, or an explicit saved choice: left alone.
    assert rows["google-search-console"]["binding"] is None
    assert rows["google-search-console"]["explicit"]
    assert rows["gmail"]["binding"] is None
    assert rows["hacker-news"]["binding"] is None
    assert rows["google-analytics"]["binding"] == {"source": "external-mcp", "endpoint_id": "docs"}
    assert set(rows) == {"github", "google-search-console", "google-analytics", "gmail", "hacker-news"}
    assert safe_load(path.read_text())["integration_connections"]["composio"] == {"source": "composio", "integrations": ["github"]}

    server.update_campaign_integration_connection(
        root, "test", {"revision": refreshed["revision"], "integration_id": "github", "binding": None}, Lock()
    )
    disconnected = path.read_bytes()
    rows = {row["id"]: row for row in server.campaign_tool_connections(root, "test", Lock())["integrations"]}
    assert rows["github"]["binding"] is None and rows["github"]["explicit"]
    assert rows["google-search-console"]["binding"] is None and rows["google-search-console"]["explicit"]
    assert path.read_bytes() == disconnected


def test_connecting_a_declared_toolkit_saves_its_binding(campaign, monkeypatch):
    root, path = campaign
    path.write_text("id: test\n# Preserve campaign notes\nintegrations: [gmail, slack]\n"
                    "integration_connections: {gmail: null}\n")
    before = path.read_bytes()
    probes = []

    def check(_root, slugs, **_):
        probes.append(slugs)
        assert path.read_bytes() == before
        return True, {"slack": True}, None

    monkeypatch.setattr(server, "query_campaign_composio", check)
    token = "d" * 64
    with server.WorkspaceHTTPServer(("127.0.0.1", 0), root, token) as http:
        thread = Thread(target=http.serve_forever, daemon=True)
        thread.start()
        try:
            url = f"http://127.0.0.1:{http.server_port}/workspace/campaigns/test/integration-connection"
            payload = json.dumps({"revision": sha256(before).hexdigest(), "integration_id": "slack",
                                  "binding": {"source": "composio"}}).encode()
            headers = {"Content-Type": "application/json"}
            with pytest.raises(HTTPError) as unauthorized:
                urlopen(Request(url, headers=headers, data=payload), timeout=5)
            assert unauthorized.value.code == 401
            assert probes == []
            with urlopen(Request(url, headers={**headers, "Authorization": f"Bearer {token}"}, data=payload), timeout=5) as response:
                assert json.load(response) == {"revision": sha256(path.read_bytes()).hexdigest()}
        finally:
            http.shutdown()
            thread.join()

    assert probes == [["slack"]]
    assert "# Preserve campaign notes" in path.read_text()
    assert safe_load(path.read_text()) == {"id": "test", "integrations": ["gmail", "slack"],
                                          "integration_connections": {"gmail": None, "composio": {"source": "composio",
                                                                                                  "integrations": ["slack"]}}}
    monkeypatch.setattr(server, "query_campaign_composio", lambda _root, slugs, **_: (True, {"slack": True}, None))
    [_, slack] = server.campaign_tool_connections(root, "test")["integrations"]
    assert slack["explicit"] and not slack["applied"]


def test_legacy_suggestion_does_not_allow_connecting_an_undeclared_toolkit(campaign, monkeypatch):
    root, path = campaign
    path.write_text(safe_dump({"id": "test", "integrations": ["gmail"], "tool_suggestions": ["slack"]}))
    before = path.read_bytes()
    def fail(*args):
        pytest.fail("An undeclared integration must be rejected before provider preflight")

    monkeypatch.setattr(server, "query_campaign_composio", fail)
    request = {"revision": sha256(before).hexdigest(), "integration_id": "slack",
               "binding": {"source": "composio"}}
    with pytest.raises(server.WorkspaceError, match="declared by this campaign") as failed:
        server.update_campaign_integration_connection(root, "test", request, Lock())
    assert failed.value.status == 422
    assert path.read_bytes() == before


@pytest.mark.parametrize("binding", [BINDING, {"source": "external-mcp", "endpoint_id": "docs"}])
def test_local_and_external_choices_require_a_declared_integration(campaign, managed_wordpress, monkeypatch, binding):
    root, path = campaign
    record = {"id": "test", "integrations": ["gmail"]}
    path.write_text(safe_dump(record))
    monkeypatch.setattr(server, "_external_endpoint_choices", lambda home: {"docs": SimpleNamespace(name="Docs")})
    before = path.read_bytes()
    [selected] = server.campaign_tool_connections(root, "test", Lock())["integrations"]
    assert selected["id"] == "gmail" and selected["external_endpoints"] == [{"id": "docs", "name": "Docs"}]
    with pytest.raises(server.WorkspaceError, match="declared by this campaign") as failed:
        _connect(root, path, binding=binding)
    assert failed.value.status == 422
    assert managed_wordpress["posts"] == managed_wordpress["probes"] == []
    assert path.read_bytes() == before

    record["integrations"].append("wordpress")
    path.write_text(safe_dump(record))
    _connect(root, path)

    saved = safe_load(path.read_text())
    assert saved["integrations"] == ["gmail", "wordpress"]
    assert saved["integration_connections"] == {"wordpress": BINDING}
    assert len(managed_wordpress["posts"]) == len(managed_wordpress["probes"]) == 1


def test_toolkit_connections_counts_a_toolkit_that_needs_no_sign_in(monkeypatch):
    """Composio lists no accounts for a no-sign-in toolkit; its search says it's ready, and only that adds a connection."""
    import contextlib

    import mcp
    import mcp.client.streamable_http as streamable_http
    from hermes_cli.oma_workspace import custom_mcp

    calls = []
    listing = {"results": {
        "gmail": {"toolkit": "gmail", "status": "active", "accounts": [{"status": "ACTIVE"}]},
        "toolfound_mcp": {"toolkit": "toolfound_mcp", "status": "initiated", "accounts": []},
        "bing_webmaster_tools": {"toolkit": "bing_webmaster_tools", "status": "initiated", "accounts": []},
    }}
    search = {"data": {"toolkit_connection_statuses": [
        {"toolkit": "toolfound_mcp", "has_active_connection": True,
         "status_message": "This toolkit does not require authentication. Tools are ready to use."},
        {"toolkit": "bing_webmaster_tools", "has_active_connection": False},
        # Semantic search also reports toolkits nobody asked about; they are ignored.
        {"toolkit": "serpapi", "has_active_connection": True},
    ]}}

    class Session:
        def __init__(self, *_):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_):
            return False

        async def initialize(self):
            pass

        async def call_tool(self, name, arguments):
            calls.append((name, arguments))
            body = listing if name == custom_mcp.COMPOSIO_CONNECTIONS else search
            return SimpleNamespace(is_error=False, structured_content=None, content=[SimpleNamespace(text=json.dumps(body))])

    @contextlib.asynccontextmanager
    async def streams(*_, **__):
        yield (None, None, None)

    monkeypatch.setattr(mcp, "ClientSession", Session)
    monkeypatch.setattr(streamable_http, "streamable_http_client", streams)
    names = {"toolfound_mcp": "Toolfound MCP", "bing_webmaster_tools": "Bing Webmaster Tools"}
    result = custom_mcp.toolkit_connections("https://router.example.test/mcp", {"x-consumer-api-key": "ck_fixture"},
                                            ["gmail", "toolfound_mcp", "bing_webmaster_tools"], names=names)
    assert result == {"gmail": True, "toolfound_mcp": True, "bing_webmaster_tools": False}
    # Only the toolkits the list didn't confirm are searched, by name, and only read-only actions are used.
    assert calls[0] == (custom_mcp.COMPOSIO_CONNECTIONS, {"toolkits": [
        {"name": slug, "action": "list"} for slug in ["bing_webmaster_tools", "gmail", "toolfound_mcp"]]})
    assert calls[1] == (custom_mcp.COMPOSIO_SEARCH, {"queries": [
        {"use_case": "use the Bing Webmaster Tools toolkit"}, {"use_case": "use the Toolfound MCP toolkit"}]})

    # A failed search leaves the list's answer.
    search.clear()
    calls.clear()
    assert custom_mcp.toolkit_connections("https://router.example.test/mcp", {}, ["gmail", "toolfound_mcp"]) == \
        {"gmail": True, "toolfound_mcp": False}
