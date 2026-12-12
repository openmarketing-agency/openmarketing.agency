"""Reply buttons on Google Chat: the labels show as card buttons on the last message of a reply, and a click comes
back as the tapper's next message, in the session the reply came from."""

import json
from unittest.mock import AsyncMock, MagicMock

import pytest

from gateway import reply_buttons
from gateway.config import PlatformConfig
from gateway.parked_route_refusal import ParkedRouteRefused, refuse_parked_route
from gateway.platforms.base import SendResult, _mark_notify_metadata, _thread_metadata_for_event
from gateway.platforms.event import MessageType
from plugins.platforms.google_chat.adapter import GoogleChatAdapter, _ThreadCountStore
from plugins.platforms.google_chat.cards import reply_buttons_card, used_reply_buttons_card

SPACE, THREAD, REPLY = "spaces/S", "spaces/S/threads/T", "spaces/S/messages/R.R"
STATUS = "📊 Marketing update\n\n⏳ Needs you (1)\n• Approve Bean Post #12"
ANA = {"name": "users/123", "displayName": "Ana", "email": "ana@example.com", "type": "HUMAN"}
TIME = "2026-12-11T10:00:00.123456Z"


@pytest.fixture
def chat(tmp_path):
    config = PlatformConfig(enabled=True)
    config.extra.update({"project_id": "p", "subscription_name": "projects/p/subscriptions/s"})
    adapter = GoogleChatAdapter(config)
    adapter._chat_api, adapter._new_authed_http = MagicMock(), MagicMock()
    adapter._thread_count_store = _ThreadCountStore(tmp_path / "google_chat_thread_counts.json")
    adapter.handle_message = AsyncMock()
    _messages(adapter).patch.return_value.execute.return_value = {"name": REPLY}
    return adapter


def _messages(adapter):
    return adapter._chat_api.spaces.return_value.messages.return_value


def _patched(adapter):
    """The arguments of the one ``messages.patch`` call."""
    _messages(adapter).patch.assert_called_once()
    return _messages(adapter).patch.call_args.kwargs


def _buttons(card):
    return card["card"]["sections"][0]["widgets"][0]["buttonList"]["buttons"]


def _click(button, *, addon=False, space_type="DIRECT_MESSAGE", user=ANA, time=TIME):
    """The event Chat sends when *user* clicks *button* on the reply: a Chat app's, or an add-on's."""
    action = button["onClick"]["action"]
    parameters = {item["key"]: item["value"] for item in action["parameters"]}
    space = {"name": SPACE, "spaceType": space_type}
    message = {"name": REPLY, "text": STATUS, "sender": {"name": "users/app", "type": "BOT"},
               "thread": {"name": "spaces/S/threads/R"}, "space": space}
    if addon:
        return {"commonEventObject": {"hostApp": "CHAT", "parameters": parameters},
                "chat": {"user": user, "eventTime": time, "buttonClickedPayload": {"message": message, "space": space}}}
    return {"type": "CARD_CLICKED", "eventTime": time, "user": user, "space": space, "message": message,
            "action": {"actionMethodName": action["function"], "parameters": action["parameters"]},
            "common": {"invokedFunction": action["function"], "parameters": parameters}}


def _pubsub(envelope):
    return MagicMock(data=json.dumps(envelope).encode("utf-8"), attributes={})


FORTY = reply_buttons.extract("[[buttons: 🧾 " + "x" * 60 + "]]")[1][0]


@pytest.mark.asyncio
@pytest.mark.parametrize("labels", [
    ["✅ Approve #12"], ["✅ Approve #12", "👀 Review #12", "📋 Full report", "⏸ Pause #12"], [FORTY]])
async def test_attach_puts_buttons_on_the_replys_last_message_and_keeps_its_text(chat, labels):
    assert len(FORTY) == reply_buttons.MAX_LABEL
    result = SendResult(success=True, message_id=REPLY)
    await chat.attach_reply_buttons(SPACE, result, labels, metadata={"thread_id": THREAD, "notify": True})
    call = _patched(chat)
    # Only the cards change: the reply's text is not in the mask, so it stays as sent.
    assert (call["name"], call["updateMask"], list(call["body"])) == (REPLY, "cardsV2", ["cardsV2"])
    buttons = _buttons(call["body"]["cardsV2"][0])
    assert [button["text"] for button in buttons] == labels
    for button, label in zip(buttons, labels):
        assert button["onClick"]["action"] == {"function": "rb", "parameters": [
            {"key": "rb_label", "value": label}, {"key": "rb_thread", "value": THREAD}]}


@pytest.mark.asyncio
async def test_attach_raises_when_it_cannot_show_the_buttons(chat):
    with pytest.raises(RuntimeError):
        await chat.attach_reply_buttons(SPACE, SendResult(success=True, message_id=None), ["✅ Approve #12"])
    _messages(chat).patch.assert_not_called()
    _messages(chat).patch.return_value.execute.side_effect = RuntimeError("HTTP 403")
    with pytest.raises(RuntimeError):
        await chat.attach_reply_buttons(SPACE, SendResult(success=True, message_id=REPLY), ["✅ Approve #12"])


def test_buttons_show_what_chat_can_draw_and_carry_the_full_label():
    label = "⚠️ Fix <b> & ship"
    (button,) = _buttons(reply_buttons_card([label]))
    assert button["text"] == "⚠ Fix <b> & ship"
    assert button["onClick"]["action"]["parameters"] == [{"key": "rb_label", "value": label}]
    widgets = used_reply_buttons_card(label)["card"]["sections"][0]["widgets"]
    assert widgets == [{"textParagraph": {"text": "— ⚠ Fix &lt;b&gt; &amp; ship"}}]


@pytest.mark.asyncio
@pytest.mark.parametrize("addon", [False, True])
async def test_a_tap_is_the_tappers_next_message(chat, monkeypatch, addon):
    submitted = []
    monkeypatch.setattr(chat, "_submit_on_loop", submitted.append)
    labels = ["✅ Approve #12", "👀 Review #12"]
    message = _pubsub(_click(_buttons(reply_buttons_card(labels, THREAD))[1], addon=addon))
    chat._on_pubsub_message(message)
    message.ack.assert_called_once()
    await submitted[0]
    # The buttons give way to the label; the reply's text is left alone.
    call = _patched(chat)
    assert (call["name"], call["updateMask"]) == (REPLY, "cardsV2")
    assert call["body"]["cardsV2"][0]["card"]["sections"][0]["widgets"] == [
        {"textParagraph": {"text": "— 👀 Review #12"}}]
    (event,), _ = chat.handle_message.await_args
    assert event.text == "👀 Review #12" and event.message_type == MessageType.TEXT
    assert (event.source.chat_id, event.source.chat_type, event.source.thread_id) == (SPACE, "dm", THREAD)
    assert (event.source.user_id, event.source.user_id_alt, event.user_name) == ("ana@example.com", "users/123", "Ana")
    # A reply to the message that carried the buttons, stored under the tap's own id.
    assert (event.reply_to_message_id, event.reply_to_text, event.reply_to_is_own_message) == (REPLY, STATUS, True)
    assert event.message_id == f"{REPLY}#tap-{TIME}"


@pytest.mark.asyncio
async def test_an_http_tap_is_answered_and_handled_once(chat):
    click = _click(_buttons(reply_buttons_card(["✅ Approve #12"]))[0], addon=True)
    assert await chat.dispatch_http_event(click) == {}
    assert await chat.dispatch_http_event(click) == {}  # the same click delivered again
    chat.handle_message.assert_awaited_once()
    assert chat.handle_message.await_args.args[0].text == "✅ Approve #12"


@pytest.mark.asyncio
@pytest.mark.parametrize("space_type, seen_before, side_thread", [
    ("DIRECT_MESSAGE", False, False), ("DIRECT_MESSAGE", True, True), ("SPACE", False, True)])
async def test_a_tap_lands_in_the_session_its_reply_came_from(chat, space_type, seen_before, side_thread):
    """A typed message, the agent's reply with buttons, a tap on one: the tap and the typed message share a session."""
    payload = {"space": {"name": SPACE, "spaceType": space_type}, "message": {
        "name": "spaces/S/messages/M.M", "sender": ANA, "text": "status?", "argumentText": "status?",
        "thread": {"name": THREAD}}}
    if seen_before:  # the person typed in this DM thread before: a side thread
        chat._thread_count_store.incr(SPACE, THREAD)
    typed = await chat._build_message_event(payload["message"], payload)
    assert (typed.source.thread_id == THREAD) is side_thread
    metadata = _mark_notify_metadata(_thread_metadata_for_event(typed))  # what the reply is sent with
    result = SendResult(success=True, message_id=REPLY)
    await chat.attach_reply_buttons(SPACE, result, ["✅ Approve #12"], metadata=metadata)
    button = _buttons(_patched(chat)["body"]["cardsV2"][0])[0]
    chat._last_inbound_thread[SPACE] = "spaces/S/threads/OTHER"  # someone typed in another thread meanwhile
    await chat.dispatch_http_event(_click(button, space_type=space_type))
    (tap,), _ = chat.handle_message.await_args
    assert tap.source.thread_id == typed.source.thread_id
    assert chat._event_session_key(tap) == chat._event_session_key(typed)
    # The answer goes where an answer to the typed message would: top-level in a DM's main flow.
    assert chat._last_inbound_thread.get(SPACE) == (THREAD if side_thread else None)


@pytest.mark.asyncio
@pytest.mark.parametrize("button, user", [
    ({"onClick": {"action": {"function": "hermes_clarify", "parameters": [
        {"key": "choice", "value": "Plain"}, {"key": "clarify_id", "value": "c1"}]}}}, ANA),
    ({"onClick": {"action": {"function": "rb", "parameters": [{"key": "rb_label", "value": "  "}]}}}, ANA),
    ({"onClick": {"action": {"function": "rb", "parameters": [{"key": "rb_label", "value": "✅ Go"}]}}},
     {"name": "users/9", "type": "BOT"}),
])
async def test_other_or_malformed_clicks_are_acknowledged_and_send_nothing(chat, monkeypatch, button, user):
    assert await chat.dispatch_http_event(_click(button, user=user)) == {}
    submitted = []
    monkeypatch.setattr(chat, "_submit_on_loop", submitted.append)
    message = _pubsub(_click(button, user=user, addon=True))
    chat._on_pubsub_message(message)
    message.ack.assert_called_once()
    assert submitted == []
    chat.handle_message.assert_not_awaited()
    _messages(chat).patch.assert_not_called()


@pytest.mark.asyncio
async def test_a_tapper_the_gateway_refuses_leaves_the_buttons(chat):
    chat.set_authorization_check(lambda *args, **kwargs: False)
    await chat.dispatch_http_event(_click(_buttons(reply_buttons_card(["✅ Approve #12"]))[0]))
    _messages(chat).patch.assert_not_called()
    # handle_message gets it and refuses it as it refuses their typed messages.
    chat.handle_message.assert_awaited_once()


@pytest.mark.asyncio
async def test_an_http_tap_for_a_parked_profile_is_retried(chat):
    chat.handle_message = AsyncMock(side_effect=lambda event: refuse_parked_route(chat, event.source, "beta"))
    with pytest.raises(ParkedRouteRefused):
        await chat.dispatch_http_event(_click(_buttons(reply_buttons_card(["✅ Approve #12"]))[0]))
    assert not chat._dedup.contains(f"{REPLY}#tap-{TIME}")  # so Google's retry is admitted
