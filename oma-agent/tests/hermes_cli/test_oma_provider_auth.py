"""Console relays only device-code sign-in for providers Hermes can sign in from the dashboard."""

import pytest

from hermes_cli.oma_workspace import model_catalog, provider_auth
from hermes_cli.oma_workspace.errors import WorkspaceError

SESSION = "s" * 22


@pytest.fixture
def dashboard(monkeypatch):
    calls = []
    replies = {
        ("POST", "/api/providers/oauth/openai-codex/start"): (200, {
            "session_id": SESSION, "user_code": "ABCD-EFGH", "verification_url": "https://auth.openai.com/codex/device",
            "expires_in": 900, "poll_interval": 5}),
        ("GET", f"/api/providers/oauth/openai-codex/poll/{SESSION}"): (200, {"status": "error", "error_message": "x"}),
        ("DELETE", f"/api/providers/oauth/sessions/{SESSION}"): (200, {"ok": True}),
        ("DELETE", "/api/providers/oauth/openai-codex"): (200, {"ok": True}),
    }

    def fake(home, path, method="GET", body=None, *, timeout=2):
        calls.append((method, path))
        return replies[(method, path)]

    monkeypatch.setattr(provider_auth, "request_local_dashboard", fake)
    monkeypatch.setattr(model_catalog, "device_sign_in", lambda home, provider: provider == "openai-codex")
    return calls


def test_start_poll_cancel_and_sign_out(dashboard, tmp_path):
    started = provider_auth.update(tmp_path, {"action": "start", "provider": "openai-codex"})
    assert started == {"sessionId": SESSION, "userCode": "ABCD-EFGH",
                       "verificationUrl": "https://auth.openai.com/codex/device", "expiresIn": 900, "pollInterval": 5}
    polled = provider_auth.update(tmp_path, {"action": "poll", "provider": "openai-codex", "sessionId": SESSION})
    assert polled["status"] == "error" and "x" not in polled["message"]  # provider error text is never relayed
    assert provider_auth.update(tmp_path, {"action": "cancel", "sessionId": SESSION})["status"] == "cancelled"
    assert provider_auth.update(tmp_path, {"action": "disconnect", "provider": "openai-codex"})["status"] == "signed_out"


def test_a_non_https_verification_link_is_refused(dashboard, monkeypatch, tmp_path):
    monkeypatch.setattr(provider_auth, "request_local_dashboard", lambda *a, **k: (200, {
        "session_id": SESSION, "user_code": "A", "verification_url": "http://phish.example/device"}))
    with pytest.raises(WorkspaceError) as caught:
        provider_auth.update(tmp_path, {"action": "start", "provider": "openai-codex"})
    assert caught.value.status == 502


@pytest.mark.parametrize("request_body", [
    {"action": "start", "provider": "anthropic"},  # external flow: no Console sign-in
    {"action": "poll", "provider": "openai-codex", "sessionId": "../../x"},
    {"action": "start", "provider": "openai-codex", "extra": 1},
    {"action": "nope"},
])
def test_rejects_unsupported_requests_before_calling_the_dashboard(dashboard, tmp_path, request_body):
    with pytest.raises(WorkspaceError) as caught:
        provider_auth.update(tmp_path, request_body)
    assert caught.value.status == 422 and dashboard == []
