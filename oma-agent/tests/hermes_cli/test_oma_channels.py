"""Verify OMA messaging settings save privately and preserve the gateway's existing rules."""

from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from threading import Thread
from types import SimpleNamespace

import pytest

from agent.secret_scope import load_env_file
from gateway.config import Platform, load_gateway_config
from gateway.oma_notifications import OmaNotifications
from hermes_cli.oma_workspace import channels
from hermes_cli.oma_workspace.server import WorkspaceHTTPServer


def _connection(platform, **values):
    return {"kind": "connection", "platform": platform, "values": values}


def _route(chat_id, profile, expected=None, platform="telegram"):
    return {
        "kind": "route", "platform": platform, "chatId": chat_id,
        "profile": profile, "expectedProfile": expected,
    }


@pytest.fixture
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    (tmp_path / "config.yaml").write_text("# Keep this comment\nmodel: test\n")
    for agent in ("ops", "support"):
        profile = tmp_path / "profiles" / agent
        profile.mkdir(parents=True)
        (profile / "config.yaml").write_text("model: test\n")
    return tmp_path


def test_save_telegram_rotates_duplicates_and_keeps_other_env(home):
    env = home / ".env"
    original = '# agent keys\nOTHER_KEY="line 1\nline 2"\n'
    env.write_text(original + "TELEGRAM_BOT_TOKEN=old\nexport TELEGRAM_BOT_TOKEN = duplicate\n")
    token = "123456:" + "T" * 30
    result = channels.update_channel_settings(home, _connection("telegram", botToken=token, allowedUsers="17, 22, 17"))
    assert env.read_text() == original + f"TELEGRAM_ALLOWED_USERS=17,22\nTELEGRAM_BOT_TOKEN={token}\n"
    assert token not in json.dumps(result)
    assert result["connections"]["telegram"] == {
        "configured": True, "disabled": False, "state": None,
        "allowedUsers": "17,22", "savedFields": ["botToken"],
    }
    assert env.stat().st_mode & 0o077 == 0
    channels.update_channel_settings(home, _connection("telegram", allowedUsers="22"))
    assert f"TELEGRAM_BOT_TOKEN={token}" in env.read_text()


def test_telegram_save_automatically_authorizes_only_the_current_single_dm(home):
    token = "123456:" + "T" * 30
    channels.update_channel_settings(home, _connection("telegram", botToken=token, allowedUsers="17, 17"))
    notifications = OmaNotifications(home)

    def allowed_sources():
        return notifications.settings().destinations

    (target,) = allowed_sources()
    assert target.automatic
    assert (target.platform, target.chat_id, target.user_id) == ("telegram", "17", "17")
    dm = SimpleNamespace(platform=Platform.TELEGRAM, chat_id="17", user_id="17", chat_type="dm")
    assert target.admits(dm)
    assert not target.admits(SimpleNamespace(**{**vars(dm), "chat_type": "group"}))

    channels.update_channel_settings(home, _connection("telegram", allowedUsers="17, 22"))
    assert not allowed_sources()
    channels.update_channel_settings(home, _connection("telegram", allowedUsers="22"))
    (target,) = allowed_sources()
    assert target.user_id == "22"
    assert not target.admits(dm)


@pytest.mark.parametrize(("setting", "recipients"), [
    ("enabled: false", []),
    ("auto_direct_messages: false", []),
    ("auto_telegram_dm: false", []),
    ("destinations: [{platform: telegram, chat_id: '90', user_id: '90'}]", ["90"]),
])
def test_telegram_save_respects_manual_notification_settings(home, setting, recipients):
    (home / "config.yaml").write_text(f"gateway:\n  oma_notifications:\n    {setting}\n")
    channels.update_channel_settings(home, _connection("telegram", botToken="123456:" + "T" * 30, allowedUsers="17"))
    destinations = OmaNotifications(home).settings().destinations
    assert [target.user_id for target in destinations] == recipients
    assert all(not target.automatic for target in destinations)


def test_slack_requires_both_token_types_and_keeps_saved_tokens_private(home):
    env = home / ".env"
    bot_token, app_token = "xoxb-123-456-FIXTURE", "xapp-1-APP-FIXTURE"
    users = "U012ABC3456, W012ABC3456, U012ABC3456"
    with pytest.raises(channels.ChannelSettingsError) as missing:
        channels.update_channel_settings(home, _connection("slack", botToken=bot_token, allowedUsers=users))
    assert missing.value.status == 422
    with pytest.raises(channels.ChannelSettingsError):
        channels.update_channel_settings(home, _connection(
            "slack", botToken=app_token, appToken=bot_token, allowedUsers=users,
        ))
    assert not env.exists()
    result = channels.update_channel_settings(home, _connection(
        "slack", botToken=bot_token, appToken=app_token, allowedUsers=users,
    ))
    assert result["connections"]["slack"] == {
        "configured": True, "disabled": False, "state": None,
        "allowedUsers": "U012ABC3456,W012ABC3456", "savedFields": ["botToken", "appToken"],
    }
    assert bot_token not in json.dumps(result) and app_token not in json.dumps(result)
    channels.update_channel_settings(home, _connection("slack", allowedUsers="W012ABC3456"))
    assert f"SLACK_BOT_TOKEN={bot_token}" in env.read_text()
    assert f"SLACK_APP_TOKEN={app_token}" in env.read_text()


def test_discord_saves_the_token_and_snowflake_allowlist(home):
    token = "discord-fixture-" + "T" * 30
    user = "284102345871466496"
    result = channels.update_channel_settings(home, _connection("discord", botToken=token, allowedUsers=user))
    assert result["connections"]["discord"]["configured"]
    assert result["connections"]["discord"]["allowedUsers"] == user
    assert token not in json.dumps(result)
    assert load_env_file(home / ".env")["DISCORD_BOT_TOKEN"] == token
    with pytest.raises(channels.ChannelSettingsError):
        channels.update_channel_settings(home, _connection("discord", allowedUsers="test-user"))
    assert load_env_file(home / ".env")["DISCORD_ALLOWED_USERS"] == user


def test_signal_projects_the_local_endpoint_and_rejects_other_urls(home):
    account = "+15551234567"
    allowed = "+15557654321, a6d4cf7f-eeee-452b-abcc-8a6f6b7f5539"
    url = "http://127.0.0.1:8080"
    result = channels.update_channel_settings(home, _connection(
        "signal", httpUrl=url, account=account, allowedUsers=allowed,
    ))
    assert result["connections"]["signal"]["publicFields"] == {"httpUrl": url, "account": account}
    path = home / ".env"
    assert load_env_file(path)["SIGNAL_ALLOWED_USERS"] == allowed.replace(" ", "")
    before = path.read_bytes()
    for invalid_url in ("http://example.test:8080", "http://localhost:99999", "http://localhost:8080/other"):
        with pytest.raises(channels.ChannelSettingsError):
            channels.update_channel_settings(home, _connection("signal", httpUrl=invalid_url, allowedUsers=allowed))
        assert path.read_bytes() == before
    path.write_text(path.read_text().replace(url, "https://user:private@signal.example.test"))
    result = channels.update_channel_settings(home, _connection("signal", allowedUsers=account))
    assert result["connections"]["signal"]["publicFields"] == {"account": account}
    assert "private@signal.example.test" not in json.dumps(result)


def test_google_chat_uses_pubsub_project_and_keeps_the_key_private(home):
    key = {
        "type": "service_account",
        "client_email": "chat-bot@example-project.iam.gserviceaccount.com",
        "private_key": "-----BEGIN PRIVATE KEY-----\nZml4dHVyZS1rZXk=\n-----END PRIVATE KEY-----\n",
        "token_uri": "https://oauth2.googleapis.com/token",
        "universe_domain": "googleapis.com",
        "private_key_id": "ab12",
    }
    name = "projects/example-project/subscriptions/chat-events"
    fields = {"subscriptionName": name, "allowedUsers": "user@example.test"}
    path = home / ".env"
    with pytest.raises(channels.ChannelSettingsError):
        channels.update_channel_settings(home, _connection(
            "google_chat", serviceAccountJson=json.dumps({**key, "token_uri": "https://example.test"}), **fields,
        ))
    assert not path.exists()
    result = channels.update_channel_settings(home, _connection(
        "google_chat", serviceAccountJson=json.dumps(key, indent=2), **fields,
    ))
    assert result["connections"]["google_chat"]["configured"]
    assert result["connections"]["google_chat"]["publicFields"] == {"subscriptionName": name}
    assert "Zml4dHVyZS1rZXk=" not in json.dumps(result)
    assert key["client_email"] not in json.dumps(result)
    assert load_env_file(path)["GOOGLE_CHAT_PROJECT_ID"] == "example-project"
    stored = json.loads(load_env_file(path)["GOOGLE_CHAT_SERVICE_ACCOUNT_JSON"])
    assert stored["private_key"] == key["private_key"]
    assert stored["token_uri"] == key["token_uri"]
    channels.update_channel_settings(home, _connection("google_chat", allowedUsers="other@example.test"))
    assert json.loads(load_env_file(path)["GOOGLE_CHAT_SERVICE_ACCOUNT_JSON"]) == stored


def test_save_cloud_requires_complete_signed_webhook_configuration(home):
    env = home / ".env"
    access_token, secret, verify_token = "EAA" + "V" * 30, "9" * 32, "verify-" + "V" * 16
    values = {"phoneNumberId": "123456789012345", "accessToken": access_token, "allowedUsers": "15551234567"}
    with pytest.raises(channels.ChannelSettingsError) as missing:
        channels.update_channel_settings(home, _connection("whatsapp_cloud", **values, verifyToken=verify_token))
    assert missing.value.status == 422
    assert not env.exists()
    result = channels.update_channel_settings(home, _connection(
        "whatsapp_cloud", **values, appSecret=secret, verifyToken=verify_token,
    ))
    assert result["connections"]["whatsapp_cloud"]["configured"]
    assert result["phoneNumberId"] == values["phoneNumberId"]
    assert all(value not in json.dumps(result) for value in (access_token, secret, verify_token))
    assert "WHATSAPP_CLOUD_WEBHOOK_HOST=127.0.0.1" in env.read_text()
    before = env.read_bytes()
    with pytest.raises(channels.ChannelSettingsError):
        channels.update_channel_settings(home, _connection("whatsapp_cloud", **{**values, "allowedUsers": "*"}))
    assert env.read_bytes() == before


def test_routes_keep_advanced_rules_and_detect_concurrent_changes(home):
    config = home / "config.yaml"
    config.write_text(config.read_text() + """gateway:
  multiplex_profiles: true
  profile_routes:
    - {platform: telegram, chat_id: "-10017", thread_id: "7", profile: support}
    - {platform: discord, chat_id: "55", profile: ops}
""")
    result = channels.update_channel_settings(home, _route("-10017", "ops"))
    assert result["routes"] == [{"platform": "telegram", "chatId": "-10017", "profile": "ops"}]
    assert result["profiles"] == ["default", "ops", "support"]
    assert "# Keep this comment" in config.read_text()
    assert load_gateway_config().profile_routes[0].thread_id == "7"
    result = channels.update_channel_settings(home, _route("-10017", "support", "ops"))
    assert result["routes"][0]["profile"] == "support"
    with pytest.raises(channels.ChannelSettingsError) as stale:
        channels.update_channel_settings(home, _route("-10017", None, "ops"))
    assert stale.value.status == 409
    with pytest.raises(channels.ChannelSettingsError):
        channels.update_channel_settings(home, _route("19", "../../not-a-profile"))
    result = channels.update_channel_settings(home, _route("-10017", None, "support"))
    assert result["routes"] == []
    assert [route.platform for route in load_gateway_config().profile_routes] == ["telegram", "discord"]


def test_existing_route_layout_and_whatsapp_chat_aliases(home):
    config = home / "config.yaml"
    config.write_text(config.read_text() + """profile_routes:
  - {platform: whatsapp, chat_id: "15551234567@s.whatsapp.net", profile: ops}
""")
    result = channels.update_channel_settings(home, _route("15551234567", "support", "ops", "whatsapp"))
    assert result["routes"] == [{"platform": "whatsapp", "chatId": "15551234567@s.whatsapp.net", "profile": "support"}]
    assert load_gateway_config().profile_routes[0].profile == "support"


def test_slack_routes_use_conversation_ids_and_keep_thread_rules(home):
    config = home / "config.yaml"
    config.write_text(config.read_text() + """gateway:
  multiplex_profiles: true
  profile_routes:
    - {platform: slack, guild_id: T012ABC3456, chat_id: C012ABC3456, thread_id: "123.456", profile: support}
""")
    result = channels.update_channel_settings(home, _route("C012ABC3456", "ops", platform="slack"))
    assert result["routes"] == [{"platform": "slack", "chatId": "C012ABC3456", "profile": "ops"}]
    thread, conversation = load_gateway_config().profile_routes
    assert (thread.guild_id, thread.thread_id, thread.profile) == ("T012ABC3456", "123.456", "support")
    assert (conversation.chat_id, conversation.profile) == ("C012ABC3456", "ops")
    with pytest.raises(channels.ChannelSettingsError):
        channels.update_channel_settings(home, _route("U012ABC3456", "ops", platform="slack"))
    channels.update_channel_settings(home, _route("D012ABC3456", "support", platform="slack"))
    result = channels.update_channel_settings(home, _route("C012ABC3456", None, "ops", "slack"))
    assert result["routes"] == [{"platform": "slack", "chatId": "D012ABC3456", "profile": "support"}]


def test_known_chats_and_live_status_come_from_the_default_gateway(home, monkeypatch):
    (home / "channel_directory.json").write_text(json.dumps({"platforms": {
        "telegram": [{"id": "-10017:7", "thread_id": "7", "name": "Team / Offsite"}],
        "slack": [
            {"id": "C012ABC3456", "name": "general"},
            {"id": "C012ABC3456:123.456", "thread_id": "123.456", "name": "general / topic"},
            {"id": "D012ABC3456:123.456", "thread_id": "123.456", "name": "Ops / topic"},
        ],
        "discord": [{"id": "55", "name": "Internal"}],
    }}))
    snapshot = {
        "pid": 123, "served_profiles": ["default", "ops"],
        "platforms": {
            "telegram": {"state": "connected", "error_message": "private details"},
            "discord": {"state": "fatal", "error_code": "discord_intents_required", "error_message": "private details"},
        },
    }
    monkeypatch.setattr(channels, "read_runtime_status", lambda _path: snapshot)
    monkeypatch.setattr(channels, "resolve_gateway_liveness", lambda **_kwargs: SimpleNamespace(
        running=True, runtime=None, pid=123,
    ))
    settings = channels.read_channel_settings(home)
    assert settings["chats"] == {
        "telegram": [{"id": "-10017", "name": "Team"}],
        "slack": [{"id": "C012ABC3456", "name": "general"}, {"id": "D012ABC3456", "name": "Ops"}],
        "whatsapp": [],
        "whatsapp_cloud": [],
    }
    assert settings["servedProfiles"] == ["default", "ops"]
    assert settings["connections"]["telegram"]["state"] == "connected"
    assert settings["connections"]["discord"]["issue"] == "discord_intents_required"
    assert "private details" not in json.dumps(settings)


@pytest.mark.parametrize(("platform", "credentials"), [
    ("telegram", {"TELEGRAM_BOT_TOKEN": "123456:" + "T" * 30}),
    ("discord", {"DISCORD_BOT_TOKEN": "discord-fixture-" + "T" * 30}),
    ("signal", {"SIGNAL_HTTP_URL": "http://127.0.0.1:8080", "SIGNAL_ACCOUNT": "+15551234567"}),
    ("whatsapp", {"WHATSAPP_ENABLED": "true", "WHATSAPP_MODE": "self-chat"}),
    ("slack", {"SLACK_BOT_TOKEN": "xoxb-BOT-FIXTURE", "SLACK_APP_TOKEN": "xapp-APP-FIXTURE"}),
])
def test_disconnect_and_reconnect_preserve_saved_setup(home, monkeypatch, platform, credentials):
    env = home / ".env"
    original = "".join(f"{name}={value}\n" for name, value in credentials.items())
    env.write_text(original)
    for name, value in credentials.items():
        monkeypatch.setenv(name, value)

    config = home / "config.yaml"
    # A top-level adapter setting wins over the nested block.
    config.write_text(f"# Keep this comment\nplatforms:\n  {platform}:\n    enabled: true\n{platform}:\n  enabled: true\n")
    request = {"kind": "enabled", "platform": platform, "enabled": False}
    result = channels.update_channel_settings(home, request)
    assert result["connections"][platform]["disabled"]
    assert result["connections"][platform]["configured"]
    assert not load_gateway_config().platforms[Platform(platform)].enabled
    assert f"platforms:\n  {platform}:\n    enabled: true" in config.read_text()

    result = channels.update_channel_settings(home, {**request, "enabled": True})
    assert not result["connections"][platform]["disabled"]
    assert load_gateway_config().platforms[Platform(platform)].enabled
    assert env.read_text() == original
    assert "# Keep this comment" in config.read_text()


def test_connection_toggle_rejects_unknown_channels_and_managed_settings(home, monkeypatch):
    config = home / "config.yaml"
    original = config.read_text()
    request = {"kind": "enabled", "platform": "telegram", "enabled": False}
    for invalid in ({**request, "platform": "google_chat"}, {**request, "enabled": 0}, {**request, "profile": "ops"}):
        with pytest.raises(channels.ChannelSettingsError) as error:
            channels.update_channel_settings(home, invalid)
        assert error.value.status == 422

    monkeypatch.setattr(channels.managed_scope, "is_key_managed", lambda key: key == "gateway.telegram.enabled")
    with pytest.raises(channels.ChannelSettingsError) as error:
        channels.update_channel_settings(home, request)
    assert error.value.status == 409
    assert config.read_text() == original


def test_private_workspace_channel_endpoint_requires_auth_and_redacts_updates(home):
    key = "a" * 64
    token = "123456:" + "T" * 30
    with WorkspaceHTTPServer(("127.0.0.1", 0), home / "oma", key) as server:
        worker = Thread(target=server.serve_forever)
        worker.start()
        try:
            def request(method, body=None, headers=None):
                conn = HTTPConnection(*server.server_address, timeout=5)
                try:
                    conn.request(method, "/workspace/channels", body, headers or {})
                    response = conn.getresponse()
                    return response.status, response.read().decode()
                finally:
                    conn.close()

            headers = {"Authorization": f"Bearer {key}", "Content-Type": "application/json"}
            body = json.dumps(_connection("telegram", botToken=token, allowedUsers="17"))
            assert request("GET")[0] == 401
            assert request("PUT", body)[0] == 401
            assert not (home / ".env").exists()
            status, response = request("PUT", body, headers)
            assert status == 200 and token not in response
            assert json.loads(response)["connections"]["telegram"]["configured"]
            assert token not in request("GET", headers=headers)[1]
            toggle = json.dumps({"kind": "enabled", "platform": "telegram", "enabled": False})
            assert request("PUT", toggle)[0] == 401
            status, response = request("PUT", toggle, headers)
            assert status == 200 and token not in response
            assert json.loads(response)["connections"]["telegram"]["disabled"]
        finally:
            server.shutdown()
            worker.join()


def test_personal_whatsapp_pairing_uses_only_local_dashboard_and_redacts_link_data(home, monkeypatch):
    pytest.importorskip("qrcode")
    key = "a" * 64
    token = "dashboard-fixture"
    pairing_id = "p" * 22
    base = "/api/messaging/whatsapp/onboarding/"
    (home / ".oma-dashboard-token").write_text(token)
    calls = []

    class Dashboard(BaseHTTPRequestHandler):
        def handle_pairing(self):
            payload = self.rfile.read(int(self.headers.get("Content-Length", "0")))
            calls.append((self.command, self.path, json.loads(payload) if payload else None,
                          self.headers.get("X-Hermes-Session-Token")))
            if self.path in (base + "start", base + pairing_id) and self.command != "DELETE":
                status = "starting" if self.command == "POST" else "waiting"
                data = {"status": status, "pairing_id": pairing_id, "mode": "self-chat",
                        "qr_payload": "qr-fixture", "account_name": "private-account-name"}
            else:
                data = {"ok": True}
            self.send_response(200)
            self.end_headers()
            self.wfile.write(json.dumps(data).encode())

        do_GET = do_POST = do_DELETE = handle_pairing

    with (HTTPServer(("127.0.0.1", 0), Dashboard) as dashboard,
          WorkspaceHTTPServer(("127.0.0.1", 0), home / "oma", key) as workspace):
        monkeypatch.setenv("HERMES_DASHBOARD_PORT", str(dashboard.server_port))
        workers = [Thread(target=server.serve_forever) for server in (dashboard, workspace)]
        for worker in workers:
            worker.start()
        try:
            def request(body, authorized=True):
                headers = {"Content-Type": "application/json"}
                if authorized:
                    headers["Authorization"] = f"Bearer {key}"
                conn = HTTPConnection(*workspace.server_address, timeout=5)
                try:
                    conn.request("POST", "/workspace/channels/whatsapp", json.dumps(body), headers)
                    response = conn.getresponse()
                    assert response.getheader("Cache-Control") == "no-store"
                    return response.status, json.loads(response.read())
                finally:
                    conn.close()

            start = {"action": "start", "reset": False}
            assert request(start, authorized=False)[0] == 401
            assert request({**start, "profile": "ops"})[0] == 422
            assert request({"action": "status", "pairingId": "../start"})[0] == 422
            assert not calls
            assert request(start) == (200, {"pairingId": pairing_id, "state": "starting", "qr": None, "error": None})
            status, result = request({"action": "status", "pairingId": pairing_id})
            assert status == 200 and result["state"] == "waiting"
            assert len(result["qr"]) == 29
            assert all(len(row) == 29 and set(row) <= {"0", "1"} for row in result["qr"])
            assert all(secret not in json.dumps(result) for secret in (token, "qr-fixture", "private-account-name"))
            assert request({"action": "apply", "pairingId": pairing_id}) == (200, {"ok": True})
            assert request({"action": "cancel", "pairingId": pairing_id}) == (200, {"ok": True})
            assert calls == [
                ("POST", base + "start", {"mode": "self-chat", "reset_session": False}, token),
                ("GET", base + pairing_id, None, token),
                ("POST", base + pairing_id + "/apply", {"mode": "self-chat", "restart_gateway": False}, token),
                ("DELETE", base + pairing_id, None, token),
            ]
        finally:
            for server in (dashboard, workspace):
                server.shutdown()
            for worker in workers:
                worker.join()
