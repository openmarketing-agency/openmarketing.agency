from unittest.mock import AsyncMock, MagicMock

import pytest

from gateway.config import PlatformConfig
from plugins.platforms.whatsapp.adapter import WhatsAppAdapter
from tests.gateway.test_whatsapp_formatting import _AsyncCM, _make_adapter


@pytest.mark.asyncio
async def test_oma_alert_uses_only_the_authenticated_whatsapp_self_chat(tmp_path):
    adapter = _make_adapter()
    adapter._bridge_token = "fixture-bridge-token"
    adapter._session_path = tmp_path
    health = {"status": "connected", "session": str(tmp_path), "selfChatJid": "15551234567@s.whatsapp.net"}
    adapter._probe_bridge_health = AsyncMock(return_value=(True, health))

    assert await adapter.oma_notification_dm("") == health["selfChatJid"]

    adapter._probe_bridge_health.return_value = (False, health)
    assert await adapter.oma_notification_dm("") is None
    adapter._probe_bridge_health.return_value = (True, {**health, "session": str(tmp_path / "other")})
    assert await adapter.oma_notification_dm("") is None
    adapter._probe_bridge_health.return_value = (True, {**health, "status": "disconnected"})
    assert await adapter.oma_notification_dm("") is None
    adapter._probe_bridge_health.return_value = (True, {**health, "selfChatJid": "15551234567@g.us"})
    assert await adapter.oma_notification_dm("") is None


@pytest.mark.asyncio
async def test_oma_alert_text_and_images_require_the_same_whatsapp_self_chat(tmp_path, monkeypatch):
    from plugins.platforms.whatsapp import adapter as whatsapp_adapter

    adapter = _make_adapter()
    resp = MagicMock(status=200)
    resp.json = AsyncMock(return_value={"success": True})
    adapter._http_session.post = MagicMock(return_value=_AsyncCM(resp))
    image_path = tmp_path / "preview.png"
    image_path.write_bytes(b"image")
    monkeypatch.setattr(whatsapp_adapter, "cache_image_from_url", AsyncMock(return_value=str(image_path)))

    metadata = {"oma_whatsapp_self_chat": True}
    assert (await adapter.send("15551234567@s.whatsapp.net", "A post needs approval", metadata=metadata)).success
    assert (await adapter.send_image("15551234567@s.whatsapp.net", "https://example.test/preview.png",
                                     metadata=metadata)).success
    for call in adapter._http_session.post.call_args_list:
        assert call.kwargs["json"]["selfChatOnly"] is True
        assert call.kwargs["json"]["chatId"] == "15551234567@s.whatsapp.net"
    assert adapter._http_session.post.call_count == 2


class TestWhatsAppNativeFormatting:

    def test_invisible_unicode_prefixes_are_sanitized(self):
        adapter = _make_adapter()

        assert adapter.format_message("\u2060\u202ftext") == " text"


@pytest.mark.asyncio
async def test_send_location_posts_to_bridge_location_endpoint():
    adapter = _make_adapter()
    resp = MagicMock(status=200)
    resp.json = AsyncMock(return_value={"success": True, "messageId": "loc-msg"})
    adapter._http_session.post = MagicMock(return_value=_AsyncCM(resp))

    result = await adapter.send_location(
        "15551234567",
        41.015,
        28.979,
        name="HQ",
        address="Example Street",
    )

    assert result.success
    assert result.message_id == "loc-msg"
    call = adapter._http_session.post.call_args
    assert call.args[0] == "http://127.0.0.1:3000/send-location"
    assert call.kwargs["json"] == {
        "chatId": "15551234567@s.whatsapp.net",
        "latitude": 41.015,
        "longitude": 28.979,
        "name": "HQ",
        "address": "Example Street",
    }


