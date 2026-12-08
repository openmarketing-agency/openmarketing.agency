"""The model picker offers exactly this installation's Hermes providers, models and sign-in flows."""

from pathlib import Path

import pytest

from hermes_cli.oma_workspace import model_catalog
from hermes_cli.oma_workspace.errors import WorkspaceError

OPTIONS = {"providers": [
    {"slug": "openrouter", "name": "OpenRouter", "auth_type": "api_key", "models": ["deepseek/deepseek-v4.1-flash"]},
    {"slug": "openai-codex", "name": "OpenAI Codex", "auth_type": "oauth_external", "models": []},
    {"slug": "qwen-oauth", "name": "Qwen", "auth_type": "oauth_external", "models": []},
    {"slug": "custom", "name": "Custom endpoint", "models": []},
    {"slug": "my-proxy", "name": "My proxy", "is_user_defined": True, "api_url": "https://proxy.example.test/v1",
     "models": ["proxy-model"]},
]}
CARDS = {"providers": [
    {"id": "openai-codex", "flow": "device_code", "status": {"logged_in": True}},
    {"id": "qwen-oauth", "flow": "external", "status": {"logged_in": False}},
]}


@pytest.fixture
def dashboard(monkeypatch):
    calls = []

    def fake(home, path, method="GET", body=None, *, timeout=2):
        calls.append((path, method))
        return 200, CARDS if path == "/api/providers/oauth" else OPTIONS

    monkeypatch.setattr(model_catalog, "request_local_dashboard", fake)
    return calls


def test_catalog_lists_hermes_providers_with_their_sign_in_kind(dashboard, tmp_path):
    rows = {row["id"]: row for row in model_catalog.catalog(tmp_path)["providers"]}
    assert rows["openrouter"]["auth"] == "api_key"
    assert rows["openrouter"]["models"] == ["deepseek/deepseek-v4.1-flash"]
    codex = rows["openai-codex"]
    assert (codex["auth"], codex["signedIn"], codex["canSignIn"], codex["provider"]) == (
        "account", True, True, "openai-codex")
    assert len(codex["models"]) >= 1  # filled from Hermes' static catalog
    assert rows["qwen-oauth"]["auth"] == "unsupported"
    assert rows["custom"]["needsBaseUrl"] is True and rows["custom"]["auth"] == "api_key"
    assert ("/api/model/options?include_unconfigured=true", "GET") in dashboard


def test_a_signed_in_account_provider_stays_an_account_row(monkeypatch, tmp_path):
    """Once signed in, the dashboard lists the provider with models and no ``auth_type`` hint."""
    options = {"providers": [{"slug": "openai-codex", "name": "OpenAI Codex", "models": ["gpt-5.5"]}]}
    monkeypatch.setattr(model_catalog, "request_local_dashboard",
                        lambda home, path, **_: (200, CARDS if path == "/api/providers/oauth" else options))
    codex = {row["id"]: row for row in model_catalog.catalog(tmp_path)["providers"]}["openai-codex"]
    assert (codex["auth"], codex["signedIn"], codex["needsBaseUrl"]) == ("account", True, False)


def test_a_refresh_asks_the_dashboard_to_rediscover_models(dashboard, tmp_path):
    """Account-only models (GPT-6.2 on Codex) appear only after live discovery, not from a cold cache."""
    model_catalog.catalog(tmp_path, refresh=True)
    assert ("/api/model/options?include_unconfigured=true&refresh=true", "GET") in dashboard


def test_hermes_custom_providers_are_offered_as_custom_endpoints(dashboard, tmp_path):
    rows = {row["id"]: row for row in model_catalog.catalog(tmp_path)["providers"]}
    proxy = rows["my-proxy"]
    assert (proxy["provider"], proxy["baseUrl"], proxy["models"], proxy["needsBaseUrl"]) == (
        "custom", "https://proxy.example.test/v1", ["proxy-model"], True)


def test_catalog_rejects_a_malformed_dashboard_reply(monkeypatch, tmp_path):
    monkeypatch.setattr(model_catalog, "request_local_dashboard", lambda *a, **k: (200, {"providers": "nope"}))
    with pytest.raises(WorkspaceError) as caught:
        model_catalog.catalog(tmp_path)
    assert caught.value.status == 502


def test_credential_env_follows_the_hermes_registry():
    assert model_catalog.credential_env("custom") == "HERMES_MODEL_API_KEY"
    assert model_catalog.credential_env("openrouter") == "OPENROUTER_API_KEY"
    assert model_catalog.credential_env("openai-codex") is None
    assert model_catalog.account_provider("openai-codex") and not model_catalog.account_provider("openrouter")


def test_profiles_read_the_default_profiles_account_sign_in(tmp_path, monkeypatch):
    """Console signs in once, on the default profile; maintenance and campaign profiles reuse it."""
    from agent.runtime_scope import bind_profile_scope
    from hermes_cli import auth

    monkeypatch.setattr(Path, "home", lambda: tmp_path / "user")
    root = tmp_path / "oma-home"
    profile = root / "profiles" / "maintenance"
    profile.mkdir(parents=True)
    (profile / "config.yaml").write_text("model: {provider: openai-codex, default: gpt-5.5}\n", encoding="utf-8")
    monkeypatch.setenv("HERMES_HOME", str(root))
    auth._save_active_provider_state("openai-codex", {"tokens": {"access_token": "fixture", "refresh_token": "r"}})
    with bind_profile_scope(profile, hydrate_secrets=False):
        state = auth._load_provider_state(auth._load_auth_store(), "openai-codex")
    assert state["tokens"]["access_token"] == "fixture"


TOKEN = "sk-ant-oat01-not-a-real-token"


@pytest.mark.parametrize("model", [
    {"provider": "anthropic"},
    {"provider": "anthropic", "base_url": "https://api.anthropic.com"},
])
def test_a_claude_token_is_accepted_on_anthropics_own_endpoint(model):
    model_catalog.check_claude_token(model, TOKEN)


@pytest.mark.parametrize("model", [
    # A third-party Anthropic-compatible gateway would receive the token as x-api-key.
    {"provider": "anthropic", "base_url": "https://gateway.example.com/anthropic"},
    {"provider": "anthropic", "base_url": "https://api.anthropic.com.evil.example"},
    {"provider": "custom", "base_url": "https://proxy.example.test/v1"},
    {"provider": "openrouter"},
])
def test_a_claude_token_is_refused_anywhere_else(model):
    with pytest.raises(WorkspaceError) as error:
        model_catalog.check_claude_token(model, TOKEN)
    assert error.value.status == 422


def test_ordinary_keys_are_not_checked():
    model_catalog.check_claude_token({"provider": "anthropic", "base_url": "https://gateway.example.com"}, "sk-ant-api03-x")
    model_catalog.check_claude_token({"provider": "openrouter"}, "sk-or-v1-x")
