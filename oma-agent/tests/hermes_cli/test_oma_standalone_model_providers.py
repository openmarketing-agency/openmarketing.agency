"""Standalone agents and campaign overrides accept every Hermes provider, including account sign-in."""

from hashlib import sha256
from pathlib import Path

import pytest

from hermes_cli.config import atomic_config_replace, read_user_config_raw
from hermes_cli.oma_workspace import model_catalog
from hermes_cli.oma_workspace.errors import WorkspaceError
from hermes_cli.oma_workspace.server import (
    load_standalone_models, update_campaign_configuration, update_standalone_model,
)
from tests.oma_campaign_fixtures import bundle  # noqa: F401 - pytest fixture

BASE_TOOLSETS = ["file", "terminal", "web", "skills", "memory", "session_search", "browser"]


@pytest.fixture
def root(tmp_path, monkeypatch):
    from hermes_cli.oma_campaigns.standalone import seed_standalone_agents

    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    for path in (tmp_path, tmp_path / "profiles" / "maintenance"):
        path.mkdir(parents=True, exist_ok=True)
        atomic_config_replace(path / "config.yaml", {
            "model": {"default": "openrouter/test", "provider": "openrouter", "base_url": "https://openrouter.ai/api/v1"},
            "agent": {"enabled_toolsets": BASE_TOOLSETS},
        })
        (path / "SOUL.md").write_text("Persona", encoding="utf-8")
    seed_standalone_agents(tmp_path, install_dir=Path(__file__).resolve().parents[2])
    return tmp_path / "oma"


@pytest.fixture
def signed_in(monkeypatch):
    state = {"value": True}
    monkeypatch.setattr(model_catalog, "signed_in", lambda home, provider: state["value"])
    return state


def _request(root, **fields):
    return {"revision": load_standalone_models(root)["revision"], "modelId": "gpt-5.5",
            "provider": "openai-codex", "baseUrl": "", **fields}


def _saved(root, agent_id):
    return read_user_config_raw(root / "agents" / agent_id / "config.yaml")["model"]


def test_account_provider_saves_without_key_or_base_url_once_signed_in(root, signed_in):
    signed_in["value"] = False
    with pytest.raises(WorkspaceError, match="Sign in"):
        update_standalone_model(root, _request(root))
    signed_in["value"] = True
    update_standalone_model(root, _request(root))
    for agent_id in ("default", "maintenance"):
        model = _saved(root, agent_id)
        assert (model["provider"], model["default"]) == ("openai-codex", "gpt-5.5")
        assert "base_url" not in model and "api_key" not in model


def test_account_provider_refuses_an_api_key(root, signed_in):
    with pytest.raises(WorkspaceError, match="API key"):
        update_standalone_model(root, _request(root, setModelKey=True))


def test_named_provider_may_omit_its_base_url_but_custom_may_not(root):
    update_standalone_model(root, _request(root, provider="anthropic", modelId="claude-sonnet-4-6", setModelKey=True))
    model = _saved(root, "default")
    assert model["api_key"] == "${" + model_catalog.credential_env("anthropic") + "}"
    assert "base_url" not in model
    with pytest.raises(WorkspaceError, match="base URL"):
        update_standalone_model(root, _request(root, provider="custom", setModelKey=True))


def _campaign(bundle_home):
    record = bundle_home / "oma" / "campaigns" / "demo" / "config.yaml"
    return record, sha256(record.read_bytes()).hexdigest()


def _override(revision, **fields):
    return {"revision": revision, "provider": "openai-codex", "modelId": "gpt-5.5", "baseUrl": "",
            "setModelKey": False, **fields}


def test_campaign_override_accepts_a_signed_in_account_provider(bundle, signed_in):  # noqa: F811
    home, source, _cli = bundle
    record, revision = _campaign(home)
    signed_in["value"] = False
    with pytest.raises(WorkspaceError, match="Sign in"):
        update_campaign_configuration(source, "demo", _override(revision))
    signed_in["value"] = True
    saved = update_campaign_configuration(source, "demo", _override(revision))
    assert (saved["provider"], saved["modelId"], saved["hasModelKey"]) == ("openai-codex", "gpt-5.5", False)
    model = read_user_config_raw(record)["model"]
    assert "api_key" not in model and "base_url" not in model


def test_campaign_override_stages_a_named_providers_key_without_a_base_url(bundle):  # noqa: F811
    home, source, _cli = bundle
    record, revision = _campaign(home)
    update_campaign_configuration(source, "demo", _override(
        revision, provider="anthropic", modelId="claude-sonnet-4-6", setModelKey=True))
    model = read_user_config_raw(record)["model"]
    assert model["api_key"] == "${" + model_catalog.credential_env("anthropic") + "}"
    assert "key_env" not in model and "base_url" not in model
    _record, revision = _campaign(home)
    with pytest.raises(WorkspaceError):
        update_campaign_configuration(source, "demo", _override(revision, provider="custom", setModelKey=True))
