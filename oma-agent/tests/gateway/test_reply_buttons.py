"""Reply buttons: ``[[buttons: A | B]]`` becomes buttons under the reply where the chat shows them, a plain line
elsewhere, and on Telegram a tap comes back as the tapper's next message."""

from datetime import datetime, timedelta, timezone, UTC
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from gateway import reply_buttons
from gateway.config import Platform, PlatformConfig
from gateway.platforms.base import BasePlatformAdapter, SendResult
from gateway.platforms.event import MessageEvent, MessageType, SessionSource
from plugins.platforms.telegram import adapter as telegram_adapter
from plugins.platforms.telegram.adapter import TelegramAdapter

STATUS = "📊 Marketing update\n\n⏳ Needs you (1)\n• Approve Bean Post #12"


def test_the_button_line_leaves_the_text_and_gives_its_labels():
    text = f"{STATUS}\n\n[[buttons: ✅ Approve #12 | 👀 Review #12 |  ✅ Approve #12 ]]\n"
    assert reply_buttons.extract(text) == (STATUS, ["✅ Approve #12", "👀 Review #12"])
    many = "Pick one\n[[Buttons: a | b | c | d | e]]\n[[buttons: " + "x" * 60 + "]]"
    assert reply_buttons.extract(many) == ("Pick one", ["a", "b", "c", "d"])
    # Only a line of its own counts: a mention inside a sentence stays text.
    inline = "Write [[buttons: a | b]] at the end."
    assert reply_buttons.extract(inline) == (inline, [])
    assert reply_buttons.extract("[[buttons: " + "y" * 60 + "]]")[1] == ["y" * reply_buttons.MAX_LABEL]


class _Adapter(BasePlatformAdapter):
    def __init__(self):
        super().__init__(PlatformConfig(enabled=True, token="***"), Platform.TELEGRAM)

    async def connect(self, *, is_reconnect: bool = False) -> bool:
        return True

    async def disconnect(self) -> None:
        return None

    async def send(self, chat_id, content, reply_to=None, metadata=None) -> SendResult:
        return SendResult(success=True, message_id="m1")

    async def get_chat_info(self, chat_id):
        return {"name": "c", "type": "dm"}


def _event():
    source = SessionSource(platform=Platform.TELEGRAM, chat_id="42", chat_type="dm")
    return MessageEvent(text="hi", message_type=MessageType.TEXT, source=source, message_id="1")


@pytest.mark.asyncio
async def test_a_chat_without_buttons_gets_the_labels_as_a_line():
    reply = f"{STATUS}\n[[buttons: ✅ Approve #12 | 👀 Review #12]]"
    plain = await _Adapter()._extract_response_content(reply, _event(), "k", is_ephemeral_response=False)
    assert (plain.text_content, plain.buttons) == (f"{STATUS}\n\n👉 ✅ Approve #12 · 👀 Review #12", [])

    showing = _Adapter()
    showing.attach_reply_buttons = AsyncMock()
    extracted = await showing._extract_response_content(reply, _event(), "k", is_ephemeral_response=False)
    assert (extracted.text_content, extracted.buttons) == (STATUS, ["✅ Approve #12", "👀 Review #12"])


@pytest.mark.asyncio
@pytest.mark.parametrize("landed", [True, False])
async def test_buttons_go_under_a_reply_that_landed(monkeypatch, landed):
    adapter = _Adapter()
    adapter.attach_reply_buttons = AsyncMock()
    result = SendResult(success=landed, message_id="m1" if landed else None)
    monkeypatch.setattr(adapter, "send_final_ledgered", AsyncMock(return_value=(result, adapter)))
    recorded = []
    await adapter._send_final_text(_event(), "k", STATUS, {"thread_id": "7"}, False, 0, recorded.append,
                                   buttons=["👀 Review #12"])
    assert recorded == [result]
    if landed:
        adapter.attach_reply_buttons.assert_awaited_once_with("42", result, ["👀 Review #12"],
                                                              metadata={"thread_id": "7"})
    else:
        adapter.attach_reply_buttons.assert_not_awaited()


@pytest.fixture
def telegram(monkeypatch):
    adapter = TelegramAdapter(PlatformConfig(enabled=True, token="test-token"))
    adapter._bot = AsyncMock()
    adapter._app = MagicMock()
    adapter.handle_message = AsyncMock()
    adapter._callback_authorized = AsyncMock(return_value=True)
    adapter.answered, adapter.edited = AsyncMock(), AsyncMock()
    monkeypatch.setattr(telegram_adapter, "answer_callback", adapter.answered)
    monkeypatch.setattr(telegram_adapter, "edit_keeping_prompt", adapter.edited)
    monkeypatch.setattr(telegram_adapter, "InlineKeyboardButton", lambda text, callback_data: (text, callback_data))
    monkeypatch.setattr(telegram_adapter, "InlineKeyboardMarkup", lambda rows: rows)
    return adapter


@pytest.mark.asyncio
async def test_buttons_that_fail_leave_the_options_as_a_line(monkeypatch):
    adapter = _Adapter()
    adapter.attach_reply_buttons = AsyncMock(side_effect=RuntimeError("no keyboard here"))
    adapter.send = AsyncMock(return_value=SendResult(success=True, message_id="m2"))
    result = SendResult(success=True, message_id="m1")
    monkeypatch.setattr(adapter, "send_final_ledgered", AsyncMock(return_value=(result, adapter)))
    labels = ["✅ Approve #12", "👀 Review #12"]
    await adapter._send_final_text(_event(), "k", STATUS, {"thread_id": "7"}, False, 0, lambda _r: None, buttons=labels)
    adapter.send.assert_awaited_once_with("42", "👉 ✅ Approve #12 · 👀 Review #12", reply_to="1",
                                          metadata={"thread_id": "7"})


@pytest.mark.asyncio
async def test_telegram_puts_the_buttons_under_the_last_part_of_the_reply(telegram):
    result = SendResult(success=True, message_id="70", raw_response={"message_ids": ["70", "71"]})
    await telegram.attach_reply_buttons("12345", result, ["✅ Approve #12", "👀 Review #12", "📋 Full report"])
    sent = telegram._bot.edit_message_reply_markup.await_args.kwargs
    assert (sent["chat_id"], sent["message_id"]) == (12345, 71)
    assert sent["reply_markup"] == [[("✅ Approve #12", "rb:0"), ("👀 Review #12", "rb:1")], [("📋 Full report", "rb:2")]]


def _tap(data="rb:1"):
    keyboard = SimpleNamespace(inline_keyboard=[[SimpleNamespace(text="✅ Approve #12", callback_data="rb:0"),
                                                 SimpleNamespace(text="👀 Review #12", callback_data="rb:1")]])
    message = SimpleNamespace(
        message_id=77, text=STATUS, caption=None, entities=[], caption_entities=[], message_thread_id=None,
        chat=SimpleNamespace(id=12345, type="private", full_name="Ana", title=None, is_forum=False),
        from_user=SimpleNamespace(id=999, full_name="OMA", first_name="OMA", is_bot=True),
        reply_to_message=None, date=datetime(2026, 12, 1, tzinfo=UTC), reply_markup=keyboard)
    query = SimpleNamespace(data=data, message=message,
                            from_user=SimpleNamespace(id=12345, full_name="Ana", first_name="Ana", is_bot=False))
    return query, {"chat_id": 12345, "chat_type": "private", "thread_id": None, "user_name": "Ana"}


@pytest.mark.asyncio
async def test_a_tap_is_the_tappers_next_message(telegram):
    query, cb = _tap()
    await telegram._handle_reply_button_callback(query, "rb:1", cb)
    telegram.edited.assert_awaited_once_with(telegram, query, "👀 Review #12")
    (event,), _ = telegram.handle_message.await_args
    assert event.text == "👀 Review #12" and event.message_type == MessageType.TEXT
    assert (event.source.chat_id, event.source.chat_type, event.source.user_id) == ("12345", "dm", "12345")
    assert (event.user_name, event.source.is_bot) == ("Ana", False)
    # The agent sees which message the button belonged to, and answers without quoting it.
    assert (event.reply_to_message_id, event.reply_to_text, event.reply_to_is_own_message) == ("77", STATUS, True)
    assert event.reply_anchor_override == "" and event.edit_revision is None
    assert datetime.now(UTC) - event.timestamp < timedelta(minutes=1)  # not the old message's date


@pytest.mark.asyncio
async def test_a_tap_that_is_refused_or_unknown_sends_nothing(telegram):
    query, cb = _tap(data="rb:9")
    await telegram._handle_reply_button_callback(query, "rb:9", cb)
    telegram.answered.assert_awaited_once_with(query)
    telegram._callback_authorized = AsyncMock(return_value=False)
    query, cb = _tap()
    await telegram._handle_reply_button_callback(query, "rb:1", cb)
    telegram.handle_message.assert_not_awaited()
    telegram.edited.assert_not_awaited()
