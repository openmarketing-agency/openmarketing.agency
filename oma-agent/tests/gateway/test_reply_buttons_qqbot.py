"""QQ reply buttons: QQ cannot edit a sent message, so a small message under the reply carries the buttons, and a
tap comes back as the tapper's next message in that chat's session, answered through the tap's event id."""

from unittest.mock import AsyncMock, MagicMock

import pytest

from gateway import reply_buttons
from gateway.config import PlatformConfig
from gateway.platforms.base import BasePlatformAdapter, SendResult, _reply_anchor_for_event
from gateway.platforms.event import MessageType
from gateway.session import build_session_key
from plugins.platforms.qqbot.adapter import QQAdapter

USER, GROUP, MEMBER = "A1B2" * 8, "C3D4" * 8, "E5F6" * 8  # QQ openids
LONG = "📣 Send the spring sale email to everyone"
C2C_TAP = {"chat_type": 2, "user_openid": USER}
GROUP_TAP = {"chat_type": 1, "group_openid": GROUP, "group_member_openid": MEMBER}


def _adapter(**extra) -> QQAdapter:
    adapter = QQAdapter(PlatformConfig(enabled=True, extra={
        "app_id": "a", "client_secret": "b", "group_policy": "allowlist", "group_allow_from": [GROUP], **extra}))
    adapter._ensure_connected = AsyncMock(return_value=True)
    adapter._api_request = AsyncMock(return_value={"id": "qq-msg-9"})
    adapter._acknowledge_interaction = AsyncMock()
    return adapter


def _tap(button_data: str, who: dict, interaction: str = "i-1") -> dict:
    """An ``INTERACTION_CREATE`` payload (``d``) for a tapped callback button."""
    return {"id": interaction, **who, "data": {"type": 11, "resolved": {"button_data": button_data, "button_id": "0"}}}


@pytest.fixture
def delivered(monkeypatch):
    """What reaches the gateway; QQ's own ``handle_message`` still runs and keeps the chat's reply anchor."""
    handled = AsyncMock()
    monkeypatch.setattr(BasePlatformAdapter, "handle_message", handled)
    return handled


@pytest.mark.asyncio
@pytest.mark.parametrize("labels", [
    ["✅ Approve #12"], ["✅ Approve #12", "👀 Review #12", "✏️ Edit #12", "📋 Full report"], [LONG]])
async def test_attach_sends_one_small_message_with_a_button_per_label(labels):
    assert len(LONG) == reply_buttons.MAX_LABEL
    adapter = _adapter()
    adapter._last_msg_id[USER] = "qq-msg-1"
    await adapter.attach_reply_buttons(USER, SendResult(success=True, message_id="qq-msg-2"), labels, metadata={})
    method, path, body = adapter._api_request.await_args.args
    assert (method, path) == ("POST", f"/v2/users/{USER}/messages")
    # A passive reply to the message the reply answered: QQ limits unprompted messages.
    assert (body["msg_type"], body["markdown"], body["msg_id"]) == (2, {"content": "👇"}, "qq-msg-1")
    # One full-width row per label; the full label rides in the data, and QQ shows "— <label>" once tapped.
    assert body["keyboard"] == {"content": {"rows": [{"buttons": [{
        "id": str(index), "render_data": {"label": label, "visited_label": f"— {label}", "style": 1},
        "action": {"type": 1, "data": f"rb:{label}", "permission": {"type": 2}, "click_limit": 1},
        "group_id": "reply"}]} for index, label in enumerate(labels)]}}


@pytest.mark.asyncio
@pytest.mark.parametrize("case", ["refused", "no markdown", "guild"])
async def test_attach_raises_when_qq_cannot_show_the_buttons(case):
    adapter = _adapter(markdown_support=case != "no markdown")
    if case == "refused":  # e.g. the bot has no keyboard permission
        adapter._api_request.side_effect = RuntimeError("QQ Bot API error [403] /v2/users/x/messages: no permission")
    if case == "guild":
        adapter._chat_type_map["channel-1"] = "guild"
    with pytest.raises(RuntimeError):
        await adapter.attach_reply_buttons(
            USER if case != "guild" else "channel-1", SendResult(success=True), ["✅ Approve #12"])
    if case != "refused":
        adapter._api_request.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("who, chat, chat_type, endpoint", [
    (C2C_TAP, USER, "dm", "users"), (GROUP_TAP, GROUP, "group", "groups")])
async def test_a_tap_is_the_tappers_next_message(delivered, who, chat, chat_type, endpoint):
    adapter = _adapter()  # fresh, as after a restart: the tap alone says who, where and what
    await adapter._on_interaction(_tap(f"rb:{LONG}", who))
    adapter._acknowledge_interaction.assert_awaited_once_with("i-1")  # QQ then shows the button as used
    (event,), _ = delivered.await_args
    assert (event.text, event.message_type) == (LONG, MessageType.TEXT)
    tapper = who.get("group_member_openid") or who["user_openid"]
    assert (event.source.chat_id, event.source.chat_type, event.source.user_id) == (chat, chat_type, tapper)
    assert (event.user_id, event.reply_to_is_own_message, event.reply_expected) == (tapper, True, True)
    assert event.message_id == "event:i-1"  # each tap is its own message

    # The answer, and the buttons under it, go out as passive replies to the tap, in the right kind of chat.
    await adapter.send(chat, "✅ Approved #12", reply_to=_reply_anchor_for_event(event))
    await adapter.attach_reply_buttons(chat, SendResult(success=True, message_id="qq-msg-9"), ["📋 Full report"])
    for call in adapter._api_request.await_args_list:
        _, path, body = call.args
        assert path == f"/v2/{endpoint}/{chat}/messages"
        assert body["event_id"] == "i-1" and "msg_id" not in body


@pytest.mark.asyncio
@pytest.mark.parametrize("event_type, typed, who", [
    ("C2C_MESSAGE_CREATE", {"author": {"user_openid": USER}}, C2C_TAP),
    ("GROUP_AT_MESSAGE_CREATE", {"group_openid": GROUP, "author": {"member_openid": MEMBER}}, GROUP_TAP)])
async def test_a_tap_lands_in_the_session_of_a_typed_message(delivered, event_type, typed, who):
    adapter = _adapter()
    await adapter._on_message(event_type, {
        "id": "qq-msg-1", "content": "status?", "timestamp": "2026-12-11T10:00:00+08:00", **typed})
    await adapter._on_interaction(_tap("rb:👀 Review #12", who))
    (typed_event,), (tap_event,) = (call.args for call in delivered.await_args_list)
    assert typed_event.text == "status?" and tap_event.text == "👀 Review #12"
    assert build_session_key(tap_event.source) == build_session_key(typed_event.source)


@pytest.mark.asyncio
@pytest.mark.parametrize("data", ["rb:", "rb:   ", "zz:✅ Approve #12", "RB:✅ Approve #12"])
async def test_an_unknown_tap_is_acked_and_sends_nothing(delivered, data):
    adapter = _adapter()
    await adapter._on_interaction(_tap(data, C2C_TAP))
    adapter._acknowledge_interaction.assert_awaited_once_with("i-1")
    delivered.assert_not_awaited()
    adapter._api_request.assert_not_awaited()


@pytest.mark.asyncio
async def test_reply_taps_and_the_other_buttons_keep_to_their_own_handlers(delivered, monkeypatch):
    import tools.approval
    resolve = MagicMock(return_value=1)
    monkeypatch.setattr(tools.approval, "resolve_gateway_approval_card", resolve)
    adapter = _adapter()
    adapter._write_update_response = MagicMock()
    await adapter._on_interaction(_tap(f"approve:agent:main:qqbot:dm:{USER}:deny:req-1", C2C_TAP))
    await adapter._on_interaction(_tap("update_prompt:y", C2C_TAP, interaction="i-2"))
    delivered.assert_not_awaited()
    await adapter._on_interaction(_tap("rb:✅ Approve #12", C2C_TAP, interaction="i-3"))
    resolve.assert_called_once()
    adapter._write_update_response.assert_called_once()
    assert [call.args[0].text for call in delivered.await_args_list] == ["✅ Approve #12"]


@pytest.mark.asyncio
async def test_a_tap_past_the_chat_gate_or_seen_twice_sends_nothing_more(delivered):
    adapter = _adapter(dm_policy="allowlist", allow_from=["someone-else"], group_policy="pairing")
    await adapter._on_interaction(_tap("rb:✅ Approve #12", C2C_TAP))
    await adapter._on_interaction(_tap("rb:✅ Approve #12", GROUP_TAP, interaction="i-2"))
    delivered.assert_not_awaited()  # QQ drops these people's typed messages at intake too

    adapter = _adapter()
    for _ in range(2):  # the same tap delivered twice
        await adapter._on_interaction(_tap("rb:✅ Approve #12", C2C_TAP, interaction="i-3"))
    assert delivered.await_count == 1
