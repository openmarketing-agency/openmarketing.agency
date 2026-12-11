"""Feishu reply buttons: the labels go out as a small card of buttons after the agent's reply, and a tap comes
back as the tapper's next message, in the session a typed message from them there gets, after a restart too.

The SDK is optional, so the callback-response types are stubbed and the Feishu API is a fake client.
"""

import asyncio
import importlib.util
import json
import sys
import time
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

if importlib.util.find_spec("lark_oapi") is None and "lark_oapi" not in sys.modules:
    _mod = MagicMock()
    for _name in ("lark_oapi", "lark_oapi.api.im.v1", "lark_oapi.event", "lark_oapi.event.callback_type"):
        sys.modules.setdefault(_name, _mod)

from gateway import reply_buttons
from gateway.config import PlatformConfig
from gateway.platforms.base import SendResult
from gateway.platforms.event import MessageType
from gateway.session import build_session_key
import plugins.platforms.feishu.adapter as feishu_module
from plugins.platforms.feishu.adapter import FeishuAdapter

CHAT, REPLY, CARD, THREAD = "oc_team", "om_reply", "om_card", "omt_7"
STATUS = "📊 Marketing update\n⏳ Needs you (1)\n• Approve Bean Post #12"
LONGEST = "✅ " + "x" * (reply_buttons.MAX_LABEL - 2)
ANA = SimpleNamespace(open_id="ou_ana", user_id="u_ana", union_id="on_ana")


class _Resp:
    def __init__(self):
        self.card = None


class _Card:
    type = data = None


def _ok(**data):
    return SimpleNamespace(success=lambda: True, code=0, msg="ok", data=SimpleNamespace(**data))


def _feishu_api(chat_mode: str) -> MagicMock:
    """Feishu knows the chat and the agent's reply; the adapter has nothing cached."""
    client = MagicMock()
    client.im.v1.chat.get.return_value = _ok(name="Team", chat_type="private", chat_mode=chat_mode)
    reply = SimpleNamespace(msg_type="text", body=SimpleNamespace(content=json.dumps({"text": STATUS})), mentions=None)
    client.im.v1.message.get.return_value = _ok(items=[reply])
    client.im.v1.message.patch.return_value = _ok()
    return client


@pytest.fixture
def make_adapter(monkeypatch):
    monkeypatch.setattr(feishu_module, "P2CardActionTriggerResponse", _Resp)
    monkeypatch.setattr(feishu_module, "CallBackCard", _Card)

    def make(chat_mode="group", **extra):
        adapter = FeishuAdapter(PlatformConfig(enabled=True, extra=extra))
        adapter._client = _feishu_api(chat_mode)
        adapter._admins, adapter._group_rules, adapter._default_group_policy = set(), {}, "allowlist"
        adapter._allowed_group_users = {"ou_ana"}
        adapter._sender_name_cache["u_ana"] = ("Ana", time.time() + 600)
        adapter._feishu_send_with_retry = AsyncMock(return_value=_ok(message_id=CARD))
        adapter.handle_message = AsyncMock()
        adapter._loop = asyncio.get_running_loop()
        adapter.submitted = []  # the tap work the card callback hands to the adapter loop
        adapter._submit_on_loop = lambda _loop, coro: adapter.submitted.append(coro) or True
        return adapter

    return make


async def _attach(adapter, labels, metadata=None):
    await adapter.attach_reply_buttons(CHAT, SendResult(success=True, message_id=REPLY), labels, metadata=metadata)
    sent = adapter._feishu_send_with_retry.await_args.kwargs
    return sent, json.loads(sent["payload"])


def _buttons(card):
    (row,) = card["elements"]  # only the buttons: no header, no text
    assert row["tag"] == "action" and "header" not in card
    return row["actions"]


def _tap(adapter, value, *, operator=ANA, token="c-tap1"):
    data = SimpleNamespace(event=SimpleNamespace(
        token=token, operator=operator, action=SimpleNamespace(tag="button", value=value),
        context=SimpleNamespace(open_chat_id=CHAT, open_message_id=CARD)))
    return adapter._on_card_action_trigger(data)


async def _run_taps(adapter):
    while adapter.submitted:
        await adapter.submitted.pop(0)


@pytest.mark.asyncio
@pytest.mark.parametrize("labels", [
    ["👀 Review #12"],
    ["✅ Approve #12", "👀 Review #12", "✏️ Edit #12", "⏭ Skip #12"],
    [LONGEST],
])
async def test_the_labels_go_out_as_a_card_of_buttons_after_the_reply(make_adapter, labels):
    sent, card = await _attach(make_adapter(), labels)
    assert (sent["chat_id"], sent["msg_type"], sent["reply_to"], sent["metadata"]) == (CHAT, "interactive", None, None)
    assert card["config"]["update_multi"] is True  # a tap's update reaches everyone in the chat
    assert [(b["text"]["content"], b["type"]) for b in _buttons(card)] == [(label, "default") for label in labels]
    assert [b["value"] for b in _buttons(card)] == [{"rb": label, "chat": CHAT, "reply": REPLY} for label in labels]


@pytest.mark.asyncio
async def test_in_a_thread_the_card_follows_the_reply_into_it(make_adapter):
    metadata = {"thread_id": THREAD, "hermes_profile": "main"}
    sent, card = await _attach(make_adapter(), ["👀 Review #12"], metadata)
    assert sent["metadata"] == metadata
    assert _buttons(card)[0]["value"] == {"rb": "👀 Review #12", "chat": CHAT, "reply": REPLY, "thread": THREAD}


@pytest.mark.asyncio
async def test_attach_raises_when_the_card_cannot_be_sent(make_adapter):
    adapter = make_adapter()
    result = SendResult(success=True, message_id=REPLY)
    adapter._feishu_send_with_retry.return_value = SimpleNamespace(
        success=lambda: False, code=230002, msg="Bot is not in the chat")
    with pytest.raises(RuntimeError, match="230002"):
        await adapter.attach_reply_buttons(CHAT, result, ["👀 Review #12"])
    adapter._feishu_send_with_retry.side_effect = ConnectionError("network down")
    with pytest.raises(ConnectionError):
        await adapter.attach_reply_buttons(CHAT, result, ["👀 Review #12"])
    adapter._client = None
    with pytest.raises(RuntimeError, match="not connected"):
        await adapter.attach_reply_buttons(CHAT, result, ["👀 Review #12"])


@pytest.mark.asyncio
async def test_a_tap_is_the_tappers_next_message_even_after_a_restart(make_adapter):
    _sent, card = await _attach(make_adapter(), ["✅ Approve #12", LONGEST], {"thread_id": THREAD})
    adapter = make_adapter(channel_prompts={CHAT: "Team voice: short and warm."})  # a new process: nothing kept
    assert _tap(adapter, _buttons(card)[1]["value"]).card is None  # acknowledged at once
    await _run_taps(adapter)

    request = adapter._client.im.v1.message.patch.call_args.args[0]
    settled = json.loads(request.request_body.content)
    assert request.message_id == CARD and settled["config"]["update_multi"] is True
    assert settled["elements"] == [{"tag": "div", "text": {"tag": "plain_text", "content": f"— {LONGEST}"}}]
    (event,), _ = adapter.handle_message.await_args
    assert (event.text, event.message_type) == (LONGEST, MessageType.TEXT)
    assert (event.source.chat_id, event.source.thread_id, event.source.user_id, event.user_name) == (
        CHAT, THREAD, "u_ana", "Ana")
    # The agent sees which of its messages the buttons belonged to, and answers without quoting it.
    assert (event.reply_to_message_id, event.reply_to_text, event.reply_to_is_own_message) == (REPLY, STATUS, True)
    assert (event.message_id, event.reply_anchor_override) == ("c-tap1", "")
    assert event.channel_prompt == "Team voice: short and warm."


@pytest.mark.asyncio
@pytest.mark.parametrize("chat_mode, thread", [("p2p", None), ("group", THREAD)])
async def test_a_tap_lands_in_the_session_a_typed_message_gets(make_adapter, chat_mode, thread):
    adapter = make_adapter(chat_mode)
    _sent, card = await _attach(adapter, ["✅ Approve #12"], {"thread_id": thread} if thread else None)
    _tap(adapter, _buttons(card)[0]["value"])
    await _run_taps(adapter)
    (tap,), _ = adapter.handle_message.await_args

    adapter._dispatch_inbound_event = AsyncMock()
    adapter._download_feishu_message_resources = AsyncMock(return_value=([], []))
    typed = SimpleNamespace(
        message_id="om_typed", message_type="text", content=json.dumps({"text": "✅ Approve #12"}), mentions=[],
        chat_id=CHAT, thread_id=thread, parent_id=None, upper_message_id=None, root_id=None)
    await adapter._process_inbound_message(
        data=typed, message=typed, sender_id=ANA, chat_type=chat_mode, message_id="om_typed")
    (message,), _ = adapter._dispatch_inbound_event.await_args
    assert build_session_key(tap.source) == build_session_key(message.source)
    assert (tap.source.chat_type, tap.source.user_id_alt) == (message.source.chat_type, message.source.user_id_alt)


@pytest.mark.asyncio
@pytest.mark.parametrize("value", [
    {"rb": 7, "chat": CHAT},  # not text
    {"rb": "y" * (reply_buttons.MAX_LABEL + 1), "chat": CHAT},  # longer than any label the agent sends
    {"rb": "👀 Review #12"},  # no chat
    {"rb": "👀 Review #12", "chat": "oc_elsewhere", "reply": "om_elsewhere"},  # a copy forwarded from another chat
])
async def test_a_tap_that_is_not_a_reply_button_of_this_chat_sends_nothing(make_adapter, value):
    adapter = make_adapter()
    assert _tap(adapter, value).card is None
    assert adapter.submitted == []
    adapter.handle_message.assert_not_awaited()


@pytest.mark.asyncio
async def test_a_refused_or_repeated_tap_changes_nothing(make_adapter):
    adapter = make_adapter()
    _sent, card = await _attach(adapter, ["✅ Approve #12"])
    value = _buttons(card)[0]["value"]
    _tap(adapter, value, operator=SimpleNamespace(open_id="ou_stranger", user_id="", union_id=""), token="c-other")
    await _run_taps(adapter)
    adapter._client.im.v1.message.patch.assert_not_called()  # the buttons stay for the people the chat admits
    adapter.handle_message.assert_not_awaited()

    _tap(adapter, value)
    _tap(adapter, value)  # Feishu delivers the same tap again
    await _run_taps(adapter)
    assert adapter.handle_message.await_count == 1


@pytest.mark.asyncio
async def test_a_card_feishu_will_not_update_still_sends_the_tap(make_adapter):
    adapter = make_adapter()
    _sent, card = await _attach(adapter, ["✅ Approve #12"])
    adapter._client.im.v1.message.patch.side_effect = ConnectionError("network down")
    _tap(adapter, _buttons(card)[0]["value"])
    await _run_taps(adapter)
    adapter.handle_message.assert_awaited_once()


@pytest.mark.asyncio
async def test_reply_buttons_and_other_cards_keep_their_own_handlers(make_adapter):
    adapter = make_adapter()
    for name in ("_handle_reply_button_card_action", "_handle_approval_card_action", "_handle_clarify_card_action"):
        setattr(adapter, name, MagicMock(return_value=name))
    assert _tap(adapter, {"rb": "✅ Approve #12", "chat": CHAT}) == "_handle_reply_button_card_action"
    assert _tap(adapter, {"hermes_action": "approve_once", "approval_id": 1}) == "_handle_approval_card_action"
    assert _tap(adapter, {"hermes_clarify_action": "0", "clarify_id": "c1"}) == "_handle_clarify_card_action"
    assert adapter.submitted == []  # none became a generic /card command
    _tap(adapter, {"custom_action": "x"})
    adapter.submitted.pop().close()  # the generic /card path took it, not the reply-button handler
    adapter._handle_reply_button_card_action.assert_called_once()
