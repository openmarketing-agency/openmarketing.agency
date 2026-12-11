"""LINE reply buttons: a buttons card after the reply, whose postback data holds the card's full labels, and a tap
that comes back as the tapper's next message, in the session of that person's messages."""

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from gateway import reply_buttons
from gateway.config import PlatformConfig
from gateway.platform_registry import reply_capabilities
from gateway.platforms.base import SendResult, utf16_len
from gateway.platforms.event import MessageType
from tests.gateway._plugin_adapter_loader import load_plugin_adapter

_line = load_plugin_adapter("line")

STATUS = "📊 Marketing update\n\n⏳ Needs you (1)\n• Approve Bean Post #12"
LABELS = ["✅ Approve #12", "👀 Review #12"]
ANA = {"type": "user", "userId": "Uana"}
TEAM = {"type": "group", "groupId": "Cteam", "userId": "Uana"}


def _adapter(monkeypatch):
    for name in ("LINE_CHANNEL_ACCESS_TOKEN", "LINE_CHANNEL_SECRET", "LINE_ALLOWED_USERS", "LINE_ALLOWED_GROUPS",
                 "LINE_ALLOWED_ROOMS", "LINE_ALLOW_ALL_USERS"):
        monkeypatch.delenv(name, raising=False)
    adapter = _line.LineAdapter(PlatformConfig(enabled=True, extra={
        "channel_access_token": "tok", "channel_secret": "sec", "allowed_users": ["Uana"],
        "allowed_groups": ["Cteam"]}))
    adapter._client = SimpleNamespace(reply=AsyncMock(), push=AsyncMock(), loading=AsyncMock())
    adapter.handle_message = AsyncMock()
    return adapter


@pytest.fixture
def line(monkeypatch):
    return _adapter(monkeypatch)


async def _card(adapter, chat_id, labels):
    """Attach *labels* after a reply that used its reply token; the one card pushed for them."""
    await adapter.attach_reply_buttons(chat_id, SendResult(success=True, message_id="spent-reply-token"), labels)
    (to, messages), _ = adapter._client.push.await_args
    assert to == chat_id and len(messages) == 1
    adapter._client.push.reset_mock()
    return messages[0]


def _tap(data, source=ANA, event_id="01JTAPEVENT"):
    return {"type": "postback", "replyToken": "tap-token", "webhookEventId": event_id, "mode": "active",
            "source": source, "postback": {"data": data}}


def _get_answer_tap(request_id):
    data = json.dumps({"action": "show_response", "request_id": request_id})
    return {"type": "postback", "replyToken": "get-answer", "webhookEventId": "01JGET", "source": ANA,
            "postback": {"data": data}}


def test_line_shows_reply_buttons():
    assert reply_capabilities(_line.LineAdapter)["reply_buttons"] is True


@pytest.mark.asyncio
async def test_one_button_is_a_card_after_the_reply(line):
    card = await _card(line, "Uana", ["👀 Review #12"])
    assert card["type"] == "template" and card["altText"] == "👉 👀 Review #12"
    assert (card["template"]["type"], card["template"]["text"]) == ("buttons", "👉")
    (action,) = card["template"]["actions"]
    assert (action["type"], action["label"], action["displayText"]) == ("postback", "👀 Review #12", "👀 Review #12")
    assert action["data"].startswith("rb:")
    card_id, label, labels = _line.parse_reply_button_data(action["data"])
    assert card_id and (label, labels) == ("👀 Review #12", ["👀 Review #12"])


@pytest.mark.asyncio
async def test_four_buttons_keep_their_order_and_each_knows_its_label(line):
    labels = ["✅ Approve #12", "👀 Review #12", "✏️ Changes #12", "📋 Full report"]
    card = await _card(line, "Cteam", labels)
    actions = card["template"]["actions"]
    assert [a["label"] for a in actions] == [a["displayText"] for a in actions] == labels
    taps = [_line.parse_reply_button_data(a["data"]) for a in actions]
    assert [label for _, label, _ in taps] == labels
    assert len({card_id for card_id, _, _ in taps}) == 1 and all(kept == labels for _, _, kept in taps)
    assert card["altText"] == reply_buttons.as_text(labels)


@pytest.mark.asyncio
async def test_a_40_character_label_is_cut_on_its_button_only(line):
    long = "👀 Review the Bean Post spring newsletter"
    assert len(long) == reply_buttons.MAX_LABEL
    (action,) = (await _card(line, "Uana", [long]))["template"]["actions"]
    assert action["label"] == "👀 Review the Bean…"
    assert action["displayText"] == long == _line.parse_reply_button_data(action["data"])[1]
    # Four labels of 40 emoji-heavy characters: every button still fits LINE's limits and sends its full label.
    heavy = [f"{emoji} " + "🌸" * 38 for emoji in "✅👀📋🗓"]
    card = await _card(line, "Uana", heavy)
    assert utf16_len(card["altText"]) <= 400
    for action, label in zip(card["template"]["actions"], heavy):
        assert utf16_len(action["label"]) <= 20 and utf16_len(action["data"]) <= 300
        assert action["displayText"] == label == _line.parse_reply_button_data(action["data"])[1]


@pytest.mark.asyncio
async def test_buttons_that_cannot_be_shown_raise(line):
    line._client.push = AsyncMock(side_effect=RuntimeError("LINE push 429: You have reached your monthly limit."))
    with pytest.raises(RuntimeError, match="monthly limit"):
        await line.attach_reply_buttons("Uana", SendResult(success=True), LABELS)
    line._client = None
    with pytest.raises(RuntimeError, match="not connected"):
        await line.attach_reply_buttons("Uana", SendResult(success=True), LABELS)


@pytest.mark.asyncio
async def test_a_slow_answer_brings_its_buttons_on_the_get_answer_tap(line):
    rid = line._cache.register_pending("Uana")
    line._pending_buttons["Uana"] = rid
    result = await line.send("Uana", STATUS)  # waits behind the "Get answer" button
    await line.attach_reply_buttons("Uana", result, LABELS)
    line._client.push.assert_not_awaited()  # not before the answer
    await line._dispatch_event(_get_answer_tap(rid))
    (token, messages), _ = line._client.reply.await_args
    assert token == "get-answer" and [m["type"] for m in messages] == ["text", "template"]
    assert [a["displayText"] for a in messages[1]["template"]["actions"]] == LABELS
    line._client.push.assert_not_awaited()  # rides on the tap's free reply token
    assert line._cache.get(rid).state is _line.State.DELIVERED


@pytest.mark.asyncio
@pytest.mark.parametrize("case", ["five bubbles", "attached meanwhile"])
async def test_buttons_that_miss_the_get_answer_reply_follow_it(line, case):
    rid = line._cache.register_pending("Uana")
    line._pending_buttons["Uana"] = rid
    result = await line.send("Uana", "\n\n".join(["x" * 4400] * 5) if case == "five bubbles" else STATUS)
    if case == "five bubbles":  # the answer fills the reply's five messages
        await line.attach_reply_buttons("Uana", result, LABELS)
    else:  # the tap delivers the answer before the buttons are attached
        async def attach_meanwhile(*_):
            await line.attach_reply_buttons("Uana", result, LABELS)
        line._client.reply.side_effect = attach_meanwhile
    await line._dispatch_event(_get_answer_tap(rid))
    (_, replied), _ = line._client.reply.await_args
    assert [m["type"] for m in replied] == ["text"] * (5 if case == "five bubbles" else 1)
    (to, pushed), _ = line._client.push.await_args
    assert to == "Uana" and [m["type"] for m in pushed] == ["template"]


@pytest.mark.asyncio
async def test_a_tap_is_the_tappers_next_message_in_their_session(line, monkeypatch):
    data = (await _card(line, "Cteam", LABELS))["template"]["actions"][1]["data"]
    restarted = _adapter(monkeypatch)  # a tap needs nothing that the adapter which sent the card kept
    await restarted._dispatch_event(_tap(data, TEAM))
    (event,), _ = restarted.handle_message.await_args
    assert event.text == "👀 Review #12" and event.message_type == MessageType.TEXT
    assert (event.source.chat_id, event.source.chat_type, event.source.user_id) == ("Cteam", "group", "Uana")
    card_id = _line.parse_reply_button_data(data)[0]
    assert (event.reply_to_message_id, event.reply_to_text, event.reply_to_is_own_message) == (
        card_id, "👉 ✅ Approve #12 · 👀 Review #12", True)
    assert (event.message_id, event.reply_anchor_override) == ("01JTAPEVENT", "")
    # Nothing goes to LINE: it already shows the label as Ana's message, and the card cannot change.
    restarted._client.reply.assert_not_awaited()
    restarted._client.push.assert_not_awaited()
    assert restarted._reply_tokens["Cteam"][0] == "tap-token"  # the answer goes out free
    # A message Ana types in that group lands in the same session.
    await restarted._dispatch_event({"type": "message", "replyToken": "typed", "webhookEventId": "01JTYPED",
                                     "source": TEAM, "message": {"type": "text", "id": "m2", "text": "And #13?"}})
    (typed,), _ = restarted.handle_message.await_args
    assert restarted._source_session_key(typed.source) == restarted._source_session_key(event.source)


@pytest.mark.asyncio
@pytest.mark.parametrize("data", [
    "rb:", "rb:✅ Approve #12", 'rb:{"m":"c1","i":2,"l":["✅ Approve #12"]}', 'rb:{"i":0,"l":["✅ Approve #12"]}',
    'rb:{"m":"c1","i":true,"l":["✅ Approve #12"]}', 'rb:{"m":"c1","i":0,"l":[""]}', 'rb:["c1",0,"✅ Approve #12"]'])
async def test_an_unknown_tap_sends_nothing(line, data):
    await line._dispatch_event(_tap(data))
    line.handle_message.assert_not_awaited()
    line._client.reply.assert_not_awaited()
    line._client.push.assert_not_awaited()
    assert "Uana" not in line._reply_tokens


@pytest.mark.asyncio
async def test_the_get_answer_button_and_reply_buttons_keep_to_their_own_taps(line, monkeypatch):
    slow, ours = AsyncMock(), AsyncMock()
    monkeypatch.setattr(line, "_handle_postback_event", slow)
    monkeypatch.setattr(line, "_handle_reply_button_tap", ours)
    reply_data = _line.build_reply_buttons_message(LABELS, "c1")["template"]["actions"][0]["data"]
    get_answer = _line.build_postback_button_message("…", "Get answer", "rid-1")["template"]["actions"][0]["data"]
    await line._dispatch_event(_tap(reply_data, event_id="e1"))
    await line._dispatch_event(_tap(get_answer, event_id="e2"))
    assert ours.await_args.args[1] == reply_data and ours.await_count == 1
    assert slow.await_args.args[0]["postback"]["data"] == get_answer and slow.await_count == 1


@pytest.mark.asyncio
async def test_a_tap_from_a_chat_that_may_not_talk_to_the_agent_is_dropped(line):
    data = _line.build_reply_buttons_message(LABELS, "c1")["template"]["actions"][0]["data"]
    await line._dispatch_event(_tap(data, {"type": "user", "userId": "Ustranger"}))
    await line._dispatch_event(_tap(data, {"type": "group", "groupId": "Cother", "userId": "Uana"}, event_id="e2"))
    line.handle_message.assert_not_awaited()
