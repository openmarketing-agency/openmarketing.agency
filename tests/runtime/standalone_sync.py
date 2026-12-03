"""Exercise authenticated workspace HTTP against a disposable native profile."""

from hashlib import sha256
from http.client import HTTPConnection
import json
import os
from pathlib import Path
from secrets import token_hex
import sys
from tempfile import TemporaryDirectory
from threading import Thread
from unittest.mock import patch

from agent.runtime_scope import bind_profile_scope
from agent.secret_scope import load_env_file
from hermes_cli.config import atomic_config_replace
from hermes_cli.config_home import OMA_BASE_TOOLSETS, OMA_EAGER_TOOLSETS
from hermes_cli.oma_workspace.server import WorkspaceHTTPServer
from hermes_cli.runtime_provider import resolve_runtime_provider
from hermes_yaml import safe_load

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "oma-cli" / "runtime"))


WORKSPACE_KEY = token_hex(32)


def request(address, method, path, body=None, token=WORKSPACE_KEY):
    client = HTTPConnection(*address, timeout=10)
    headers = {"Content-Type": "application/json"} if body is not None else {}
    if token is not None:
        headers["Authorization"] = f"Bearer {token}"
    try:
        client.request(method, path, json.dumps(body) if body is not None else None,
                       headers)
        reply = client.getresponse()
        return reply.status, json.loads(reply.read())
    finally:
        client.close()


def post(address, agent, body):
    return request(address, "POST", f"/workspace/agents/{agent}/sync", body)


def synced_profile(model, *toolsets):
    """Expected native configuration after the agent adds its required toolsets."""
    return {
        "model": model,
        "agent": {"enabled_toolsets": list(dict.fromkeys((*toolsets, *OMA_BASE_TOOLSETS)))},
        "tools": {"tool_search": {"enabled": "on", "eager_toolsets": list(OMA_EAGER_TOOLSETS)}},
    }


with TemporaryDirectory(prefix="oma-agent-sync-") as temporary:
    os.chdir(temporary)
    home = Path(temporary).resolve()

    native = home / "config.yaml"
    atomic_config_replace(native, {"model": "before", "agent": {"enabled_toolsets": ["file"]}})
    root = home / "oma"
    record = root / "agents" / "default" / "config.yaml"
    record.parent.mkdir(parents=True)
    atomic_config_replace(record, {"id": "default", "name": "Default", "description": "Test agent", "campaign_id": None,
                                   "model": "after", "agent": {"enabled_toolsets": ["file", "web"]},
                                   "oma_skills": ["fixture"]})
    skill = home / "oma-bundle" / "skills" / "fixture" / "SKILL.md"
    skill.parent.mkdir(parents=True)
    skill.write_text("---\nname: fixture\ndescription: Test skill\n---\nFixture instructions\n", encoding="utf-8")
    with WorkspaceHTTPServer(("127.0.0.1", 0), root, WORKSPACE_KEY) as server:
        address = server.server_address
        worker = Thread(target=server.serve_forever)
        worker.start()
        try:
            assert request(address, "GET", "/health", token=None)[0] == 401
            assert request(address, "POST", "/workspace/agents/default/sync", {}, token=token_hex(32))[0] == 401
            assert safe_load(native.read_bytes())["model"] == "before"
            stale = post(address, "default", {"revision": "0" * 64})
            assert stale[0] == 409, stale
            assert post(address, "default", {"model": "ignored"})[0] == 422
            assert post(address, "demo__worker", {})[0] == 404
            assert safe_load(native.read_bytes())["model"] == "before"
            status, result = post(address, "default", {})
            revision = sha256(record.read_bytes()).hexdigest()
            assert (status, result) == (200, {"id": "default", "revision": revision}), (status, result)
            assert safe_load(native.read_bytes()) == synced_profile("after", "file", "web")
            installed = home / "skills" / "fixture" / "SKILL.md"
            assert installed.read_bytes() == skill.read_bytes()
            atomic_config_replace(record, {**safe_load(record.read_bytes()), "oma_skills": []})
            assert post(address, "default", {})[0] == 200
            assert not installed.exists() and skill.exists()

            endpoint = "/workspace/agents/model"
            base_url = "https://openrouter.ai/api/v1"
            missing = {"revision": "0" * 64, "modelId": "not-applied", "provider": "openrouter", "baseUrl": base_url}
            assert request(address, "POST", endpoint, missing)[0] == 404
            maintenance = home / "profiles" / "maintenance" / "config.yaml"
            maintenance.parent.mkdir(parents=True)
            previous = {"model": {"default": "old-maintenance", "provider": "custom", "api_key": "${FIXTURE_KEY}"},
                        "agent": {"enabled_toolsets": ["terminal"]}}
            atomic_config_replace(maintenance, previous)
            saved_maintenance = root / "agents" / "maintenance" / "config.yaml"
            saved_maintenance.parent.mkdir()
            atomic_config_replace(saved_maintenance, {"id": "maintenance", "name": "Maintenance",
                                  "description": "Test agent", "campaign_id": None})
            baseline = request(address, "GET", "/workspace")[1]["standaloneModels"]
            assert baseline["default"]["modelId"] == "after"
            assert baseline["maintenance"]["modelId"] == "old-maintenance"
            assert baseline["maintenance"]["provider"] == "custom"
            assert "FIXTURE_KEY" not in json.dumps(baseline)
            payload = {"revision": baseline["revision"], "modelId": "provider/new-model",
                       "provider": "openrouter", "baseUrl": base_url}
            assert request(address, "POST", endpoint, {**payload, "profile": "demo__worker"})[0] == 422
            assert request(address, "POST", endpoint, {**payload, "modelId": "${INVALID}"})[0] == 422
            for invalid in ("", "http://openrouter.ai/api/v1", "https://user@openrouter.ai/api/v1"):
                assert request(address, "POST", endpoint, {**payload, "baseUrl": invalid})[0] == 422
            assert request(address, "POST", endpoint, {**payload, "provider": "custom", "baseUrl": ""})[0] == 422
            status, staged = request(address, "POST", endpoint, payload)
            assert status == 200, staged
            assert request(address, "POST", endpoint, payload)[0] == 409
            expected = {"default": payload["modelId"], "provider": "openrouter", "base_url": base_url}
            for agent_id, path in (("default", record), ("maintenance", saved_maintenance)):
                assert safe_load(path.read_bytes())["model"] == expected
                assert staged["revisions"][agent_id] == sha256(path.read_bytes()).hexdigest()
            assert safe_load(native.read_bytes())["model"] == "after"
            assert safe_load(maintenance.read_bytes()) == previous
            assert post(address, "default", {"revision": staged["revisions"]["default"]})[0] == 200
            assert safe_load(maintenance.read_bytes()) == previous
            assert post(address, "maintenance", {"revision": staged["revisions"]["maintenance"]})[0] == 200
            assert safe_load(native.read_bytes()) == synced_profile(expected, "file", "web")
            assert safe_load(maintenance.read_bytes()) == synced_profile(expected, "terminal")

            key = "sk-or-v1-test-standalone-key"
            key_env = {"HERMES_MODEL_API_KEY": key}
            settings = request(address, "GET", "/workspace")[1]["standaloneModels"]
            reasoning = "xhigh"
            payload = {**payload, "revision": settings["revision"], "setModelKey": True, "reasoningEffort": reasoning}
            assert request(address, "POST", endpoint, {**payload, "reasoningEffort": {"default": "none"}})[0] == 422
            assert request(address, "POST", endpoint, {**payload, "reasoningEffort": "show"})[0] == 422
            assert request(address, "POST", endpoint, {**payload, "provider": "openai-codex"})[0] == 422
            status, staged = request(address, "POST", endpoint, payload)
            assert status == 200
            default_revision = staged["revisions"]["default"]
            assert post(address, "default", {"revision": default_revision, "env": {"PATH": key}})[0] == 422
            assert post(address, "default", {"env": key_env})[0] == 422
            assert post(address, "default", {"revision": default_revision, "env": {"HERMES_MODEL_API_KEY": "bad\nkey"}})[0] == 422
            assert post(address, "default", {"revision": "0" * 64, "env": key_env})[0] == 409
            assert not (home / ".env").exists()
            for agent_id, saved, profile_config in (("default", record, native), ("maintenance", saved_maintenance, maintenance)):
                saved_record = safe_load(saved.read_bytes())
                assert saved_record["agent"]["reasoning_effort"] == reasoning
                assert saved_record["model"] == {**expected, "api_key": "${OPENROUTER_API_KEY}"}
                status, response = post(address, agent_id, {"revision": staged["revisions"][agent_id], "env": key_env})
                assert status == 200 and "env" not in response
                assert key.encode() not in saved.read_bytes() and key.encode() not in profile_config.read_bytes()
                assert "OPENROUTER_API_KEY" in safe_load(saved.read_bytes())["available-keys"]
                native_record = safe_load(profile_config.read_bytes())
                assert native_record["agent"]["reasoning_effort"] == reasoning
                assert native_record["model"] == saved_record["model"]
                assert load_env_file(profile_config.parent / ".env")["OPENROUTER_API_KEY"] == key
                with bind_profile_scope(profile_config.parent):
                    runtime = resolve_runtime_provider(requested="openrouter", target_model=expected["default"])
                    assert runtime["api_key"] == key

            settings = request(address, "GET", "/workspace")[1]["standaloneModels"]
            assert all(settings[name]["reasoningEffort"] == reasoning for name in ("default", "maintenance"))
            assert key not in json.dumps(settings)
            status, rotated = request(address, "POST", endpoint, {**payload, "revision": settings["revision"]})
            assert status == 200 and rotated["revisions"] != staged["revisions"]
            assert post(address, "maintenance", {"revision": staged["revisions"]["maintenance"], "env": key_env})[0] == 409
            new_key = "sk-or-v1-test-rotated-key"
            for name, profile in (("default", home), ("maintenance", maintenance.parent)):
                assert post(address, name, {"revision": rotated["revisions"][name],
                                            "env": {"HERMES_MODEL_API_KEY": new_key}})[0] == 200
                assert load_env_file(profile / ".env")["OPENROUTER_API_KEY"] == new_key

            # A failed native sync must leave the key previously accepted by that profile in place.
            saved = record.read_bytes()
            atomic_config_replace(record, {**safe_load(saved), "oma_skills": ["missing-fixture"]})
            failed = post(address, "default", {"revision": sha256(record.read_bytes()).hexdigest(), "env": key_env})
            assert failed[0] == 422
            assert load_env_file(home / ".env")["OPENROUTER_API_KEY"] == new_key
            record.write_bytes(saved)

            with bind_profile_scope(home):
                runtime = resolve_runtime_provider(requested="openrouter", target_model=expected["default"])
                assert runtime["api_key"] == new_key

            # Exercise both legacy aliases with a model-only save and the existing profile credentials.
            for alias, saved, profile_config in (("key_env", record, native), ("api_key_env", saved_maintenance, maintenance)):
                for path in (saved, profile_config):
                    config = safe_load(path.read_bytes())
                    config["model"] = {**expected, alias: "OPENROUTER_API_KEY"}
                    atomic_config_replace(path, config)
            settings = request(address, "GET", "/workspace")[1]["standaloneModels"]
            model_only = {field: value for field, value in payload.items() if field != "setModelKey"}
            status, migrated = request(address, "POST", endpoint, {**model_only, "revision": settings["revision"]})
            assert status == 200
            for name, saved, profile_config in (("default", record, native), ("maintenance", saved_maintenance, maintenance)):
                assert post(address, name, {"revision": migrated["revisions"][name]})[0] == 200
                for path in (saved, profile_config):
                    assert safe_load(path.read_bytes())["model"] == {**expected, "api_key": "${OPENROUTER_API_KEY}"}
                assert load_env_file(profile_config.parent / ".env")["OPENROUTER_API_KEY"] == new_key

            import bootstrap
            bootstrap.bootstrap_native(home, "127.0.0.1", 8642, provision_missing=True)
            assert load_env_file(home / ".env")["OPENROUTER_API_KEY"] == new_key
            assert safe_load(native.read_bytes())["model"] == {**expected, "api_key": "${OPENROUTER_API_KEY}"}

            current = request(address, "GET", "/workspace")[1]["standaloneModels"]["revision"]
            custom = {**payload, "revision": current, "provider": "custom", "baseUrl": "https://example.invalid/v1"}
            custom["reasoningEffort"] = ""
            status, staged = request(address, "POST", endpoint, custom)
            assert status == 200
            for name, profile_config in (("default", native), ("maintenance", maintenance)):
                assert post(address, name, {"revision": staged["revisions"][name], "env": key_env})[0] == 200
                assert safe_load(profile_config.read_bytes())["agent"]["reasoning_effort"] == ""
            custom_model = {"provider": "custom", "default": expected["default"], "base_url": custom["baseUrl"],
                            "api_key": "${HERMES_MODEL_API_KEY}"}
            for path in (record, native, saved_maintenance, maintenance):
                assert safe_load(path.read_bytes())["model"] == custom_model
            assert load_env_file(maintenance.parent / ".env")["HERMES_MODEL_API_KEY"] == key
            with bind_profile_scope(maintenance.parent):
                runtime = resolve_runtime_provider(requested="custom", target_model=expected["default"])
                assert runtime["base_url"] == custom["baseUrl"] and runtime["api_key"] == key

            current = request(address, "GET", "/workspace")[1]["standaloneModels"]["revision"]
            openai = {**payload, "revision": current, "provider": "openai-api", "baseUrl": "https://api.openai.com/v1"}
            status, staged = request(address, "POST", endpoint, openai)
            assert status == 200
            openai_key = "sk-fixture-openai-test-key"
            for name, profile_config in (("default", native), ("maintenance", maintenance)):
                status, _ = post(address, name, {"revision": staged["revisions"][name],
                                                "env": {"HERMES_MODEL_API_KEY": openai_key}})
                assert status == 200
                assert safe_load(profile_config.read_bytes())["model"] == {
                    "provider": "openai-api", "default": expected["default"], "base_url": openai["baseUrl"],
                    "api_key": "${OPENAI_API_KEY}",
                }
                with bind_profile_scope(profile_config.parent):
                    runtime = resolve_runtime_provider(requested="openai-api", target_model=expected["default"])
                    assert runtime["api_key"] == openai_key

            # Agent setup's Composio MCP server goes only to the default agent, with its key in the profile env.
            # The console picks the header from the key prefix: ck_ uses x-consumer-api-key and ak_ uses x-api-key.
            settings = request(address, "GET", "/workspace")[1]["standaloneModels"]
            assert (settings["composioUrl"], settings["hasComposioKey"]) == ("", False)
            composio_url = "https://connect.composio.dev/mcp"
            consumer_key = "ck_fixture-consumer-key"
            composio = {**openai, "revision": settings["revision"], "composioUrl": composio_url}
            assert request(address, "POST", endpoint, composio)[0] == 422
            assert request(address, "POST", endpoint, {**composio, "composioUrl": composio_url + "?key=1",
                                                       "setComposioKey": "x-consumer-api-key"})[0] == 422
            assert request(address, "POST", endpoint, {**composio, "composioUrl": "",
                                                       "setComposioKey": "x-consumer-api-key"})[0] == 422
            for header in (True, "x-user-api-key", "authorization"):
                assert request(address, "POST", endpoint, {**composio, "setComposioKey": header})[0] == 422
            status, staged = request(address, "POST", endpoint, {**composio, "setComposioKey": "x-consumer-api-key"})
            assert status == 200, staged
            server_config = {"url": composio_url, "headers": {"x-consumer-api-key": "${COMPOSIO_API_KEY}"}}
            connections = {"composio": {"source": "composio", **server_config}}
            saved = safe_load(record.read_bytes())
            assert saved["integration_connections"] == connections
            assert "composio_router" not in saved
            assert "mcp_servers" not in safe_load(saved_maintenance.read_bytes())
            composio_env = {"env": {"COMPOSIO_API_KEY": consumer_key}}
            assert post(address, "maintenance", {"revision": staged["revisions"]["maintenance"], **composio_env})[0] == 422
            assert post(address, "default", composio_env)[0] == 422
            assert post(address, "default", {"revision": staged["revisions"]["default"], **composio_env})[0] == 200
            assert post(address, "maintenance", {"revision": staged["revisions"]["maintenance"]})[0] == 200
            assert safe_load(native.read_bytes())["mcp_servers"] == {"composio": server_config}
            assert "mcp-composio" in safe_load(native.read_bytes())["agent"]["enabled_toolsets"]
            assert load_env_file(home / ".env")["COMPOSIO_API_KEY"] == consumer_key
            assert "COMPOSIO_API_KEY" not in load_env_file(maintenance.parent / ".env")
            assert "mcp_servers" not in safe_load(maintenance.read_bytes())
            settings = request(address, "GET", "/workspace")[1]["standaloneModels"]
            assert (settings["composioUrl"], settings["hasComposioKey"]) == (composio_url, True)
            assert consumer_key not in json.dumps(settings)
            # The saved key is kept when the URL is unchanged, and a new URL needs a key.
            assert request(address, "POST", endpoint, {**composio, "revision": settings["revision"],
                                                       "composioUrl": "https://other.example.com/mcp"})[0] == 422
            status, staged = request(address, "POST", endpoint, {**composio, "revision": settings["revision"]})
            assert status == 200, staged
            assert safe_load(record.read_bytes())["integration_connections"] == connections
            # Older saves migrate even on a model-only update, with no key rotation.
            for legacy in ({"composio_router": server_config}, {"mcp_servers": {"composio": server_config}}):
                saved = safe_load(record.read_bytes())
                del saved["integration_connections"]
                atomic_config_replace(record, {**saved, **legacy})
                settings = request(address, "GET", "/workspace")[1]["standaloneModels"]
                assert (settings["composioUrl"], settings["hasComposioKey"]) == (composio_url, True)
                status, staged = request(address, "POST", endpoint, {**openai, "revision": settings["revision"]})
                assert status == 200, staged
                saved = safe_load(record.read_bytes())
                assert saved["integration_connections"] == connections
                assert not saved.keys() & legacy.keys()
                assert post(address, "default", {"revision": staged["revisions"]["default"]})[0] == 200
                assert load_env_file(home / ".env")["COMPOSIO_API_KEY"] == consumer_key
            # A project key replaces the consumer header with x-api-key.
            settings = request(address, "GET", "/workspace")[1]["standaloneModels"]
            status, staged = request(address, "POST", endpoint, {**composio, "revision": settings["revision"],
                                                                 "setComposioKey": "x-api-key"})
            assert status == 200, staged
            project_config = {"url": composio_url, "headers": {"x-api-key": "${COMPOSIO_API_KEY}"}}
            assert safe_load(record.read_bytes())["integration_connections"] == {
                "composio": {"source": "composio", **project_config},
            }
            project_key = "ak_fixture-project-key"
            assert post(address, "default", {"revision": staged["revisions"]["default"],
                                             "env": {"COMPOSIO_API_KEY": project_key}})[0] == 200
            assert safe_load(native.read_bytes())["mcp_servers"] == {"composio": project_config}
            assert load_env_file(home / ".env")["COMPOSIO_API_KEY"] == project_key
            assert request(address, "GET", "/workspace")[1]["standaloneModels"]["hasComposioKey"] is True
            # Clearing the URL removes the server from the record and, on sync, from the native profile.
            settings = request(address, "GET", "/workspace")[1]["standaloneModels"]
            status, staged = request(address, "POST", endpoint, {**composio, "revision": settings["revision"],
                                                                 "composioUrl": ""})
            assert status == 200, staged
            assert safe_load(record.read_bytes())["integration_connections"] == {"composio": None}
            assert post(address, "default", {"revision": staged["revisions"]["default"]})[0] == 200
            assert not safe_load(native.read_bytes()).get("mcp_servers")
            assert request(address, "GET", "/workspace")[1]["standaloneModels"]["composioUrl"] == ""

            config = safe_load(saved_maintenance.read_bytes())
            config["model"] = {"default": expected["default"], "api_key": "${TEST_MODEL_KEY}"}
            servers = {
                "example": {"url": "https://example.invalid/mcp", "headers": {"X-Key": "${TEST_MCP_KEY}"}},
                "disabled": {"enabled": False, "headers": {"X-Key": "${TEST_DISABLED_KEY}"}},
            }
            atomic_config_replace(saved_maintenance, config)
            atomic_config_replace(maintenance, {**safe_load(maintenance.read_bytes()), "mcp_servers": servers})
            default_env = (home / ".env").read_bytes()
            profile_env = maintenance.parent / ".env"
            profile_env.write_text("KEEP_KEY=keep-me\n", encoding="utf-8")
            body = {"env": {"TEST_MODEL_KEY": "new-model-secret", "TEST_MCP_KEY": "new-mcp-secret",
                    "TEST_DISABLED_KEY": "ignored", "TEST_UNREFERENCED_KEY": "ignored"}}
            assert post(address, "maintenance", {**body, "revision": "0" * 64})[0] == 409
            assert post(address, "maintenance", {**body, "env": {"TEST_MODEL_KEY": "bad\nvalue"}})[0] == 422
            assert post(address, "maintenance", {"env": {**body["env"], "PATH": "invalid-override"}})[0] == 422
            assert load_env_file(profile_env) == {"KEEP_KEY": "keep-me"}
            status, result = post(address, "maintenance", body)
            latest = sha256(saved_maintenance.read_bytes()).hexdigest()
            assert (status, result) == (200, {"id": "maintenance", "revision": latest})
            expected = {"KEEP_KEY": "keep-me", **body["env"]}
            assert load_env_file(profile_env) == expected
            assert (home / ".env").read_bytes() == default_env
            assert safe_load(saved_maintenance.read_bytes()) == {
                **config, "all-keys": sorted(expected), "available-keys": sorted(expected),
            }
            assert safe_load(maintenance.read_bytes())["model"] == config["model"]
            assert safe_load(maintenance.read_bytes())["mcp_servers"] == servers
            assert post(address, "maintenance", {"env": {}})[0] == 200
            assert load_env_file(profile_env)["TEST_MODEL_KEY"] == "new-model-secret"

            from hermes_cli.oma_campaigns.install import install

            campaign = root / "campaigns" / "seo" / "config.yaml"
            campaign.parent.mkdir(parents=True)
            role = root / "agents" / "seo__orchestrator"
            role.mkdir()
            (role / "SOUL.md").write_text("Coordinate the campaign.\n", encoding="utf-8")
            atomic_config_replace(role / "config.yaml", {
                "id": "seo__orchestrator", "name": "Orchestrator", "description": "Test role.",
                "campaign_id": "seo", "agent": {"enabled_toolsets": ["kanban"]},
            })
            publisher = root / "agents" / "seo__publisher"
            publisher.mkdir()
            (publisher / "SOUL.md").write_text("Publish approved campaign content.\n", encoding="utf-8")
            atomic_config_replace(publisher / "config.yaml", {
                "id": "seo__publisher", "name": "Publisher", "description": "Test publishing role.",
                "campaign_id": "seo", "agent": {"enabled_toolsets": ["kanban"]},
            })
            campaign_config = {"id": "seo", "name": "SEO", "description": "Test campaign.",
                               "agents": ["seo__orchestrator", "seo__publisher"],
                               "orchestrator": "seo__orchestrator",
                               "integrations": ["google-analytics"], "model": ""}
            atomic_config_replace(campaign, campaign_config)
            with patch.dict(os.environ, {"HOME": str(home), "HERMES_HOME": str(home),
                                         "HERMES_DISABLE_LAZY_INSTALLS": "1"}):
                assert install(home, "seo")["lifecycle_state"] == "paused"
                lifecycle = "/workspace/campaigns/seo/lifecycle"
                assert request(address, "PUT", lifecycle, {"state": "resumed", "env": {}})[0] == 422
                no_model = request(address, "PUT", lifecycle, {"state": "resumed"})
                assert no_model[0] == 409 and no_model[1]["missing_model"] is True, no_model
                assert no_model[1]["state"] == "paused"
                atomic_config_replace(campaign, {**safe_load(campaign.read_bytes()), "model": "fixture-model"})
                sync = {"revision": sha256(campaign.read_bytes()).hexdigest(), "env": {"EXTRA_TOOL_TOKEN": "extra-fixture"}}
                assert request(address, "POST", "/workspace/campaigns/seo/sync", sync)[0] == 200
                assert load_env_file(home / "profiles/seo__orchestrator/.env")["EXTRA_TOOL_TOKEN"] == "extra-fixture"
                assert safe_load(campaign.read_bytes())["available-keys"] == ["EXTRA_TOOL_TOKEN"]
                for state in ("resumed", "paused"):
                    status, current = request(address, "PUT", lifecycle, {"state": state})
                    assert status == 200 and current["state"] == state, (status, current)
                    assert "missingIntegrations" not in current
                assert safe_load(campaign.read_bytes())["integrations"] == ["google-analytics"]
        finally:
            server.shutdown()
            worker.join()
print("Standalone agent sync passed over authenticated HTTP")
