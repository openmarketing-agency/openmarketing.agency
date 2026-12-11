"""Telegram OMA alerts: a closed alert shows how it was answered, and taps in a private chat reach its history."""

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from gateway import oma_alert_actions
from gateway.config import PlatformConfig
from gateway.oma_alert_actions import ActionResult
from plugins.platforms.telegram import adapter as telegram_adapter
from plugins.platforms.telegram.adapter import TelegramAdapter

ANSWERED = "✅ Answered: Nurses & doctors"


@pytest.fixture
def adapter(monkeypatch):
    adapter = TelegramAdapter(PlatformConfig(enabled=True, token="test-token"))
    adapter._bot = AsyncMock()
    adapter._app = MagicMock()
    adapter.answered, adapter.edited = AsyncMock(), AsyncMock()
    monkeypatch.setattr(telegram_adapter, "answer_callback", adapter.answered)
    monkeypatch.setattr(telegram_adapter, "edit_keeping_prompt", adapter.edited)
    return adapter


def tap(chat_type: str = "private"):
    query = SimpleNamespace(from_user=SimpleNamespace(first_name="Ana", username="ana"))
    chat_id = 12345 if chat_type == "private" else -100123456789
    return query, {"chat_id": chat_id, "chat_type": chat_type, "thread_id": None, "user_name": "Ana"}


@pytest.mark.asyncio
async def test_a_closed_alert_shows_its_answer_in_place_of_its_buttons(adapter):
    await adapter.close_oma_alert("12345", "77", "💬 An OMA Console chat needs your input\n\nPick <one>", ANSWERED)
    sent = adapter._bot.edit_message_text.await_args.kwargs
    assert (sent["chat_id"], sent["message_id"]) == (12345, 77)
    assert sent["text"] == ("💬 An OMA Console chat needs your input\n\nPick &lt;one&gt;"
                            "\n\n— ✅ Answered: Nurses &amp; doctors")
    assert sent["parse_mode"] == telegram_adapter.ParseMode.HTML and "reply_markup" not in sent


@pytest.mark.asyncio
async def test_answer_on_a_question_answered_elsewhere_shows_how(adapter, monkeypatch):
    query, cb = tap()
    monkeypatch.setattr(oma_alert_actions, "comment_prompt", AsyncMock(return_value=ActionResult(False, ANSWERED, final=True)))
    await adapter._handle_oma_alert_callback(query, "oma:comment:abcd1234", cb)
    adapter.answered.assert_awaited_once_with(query, ANSWERED, show_alert=True)
    adapter.edited.assert_awaited_once_with(adapter, query, ANSWERED)
    adapter._bot.send_message.assert_not_awaited()

    # An alert OMA no longer knows keeps its buttons: nothing says how it ended.
    adapter.edited.reset_mock()
    expired = ActionResult(False, "This alert has expired. Open OMA to continue.")
    monkeypatch.setattr(oma_alert_actions, "comment_prompt", AsyncMock(return_value=expired))
    await adapter._handle_oma_alert_callback(query, "oma:comment:abcd1234", cb)
    adapter.edited.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("chat_type", ["private", "supergroup"])
async def test_only_a_private_chat_keeps_a_tap_for_its_history(adapter, monkeypatch, chat_type):
    query, cb = tap(chat_type)
    approved = "✅ Approved once by Ana (telegram)."
    noted = AsyncMock()
    monkeypatch.setattr(oma_alert_actions, "act", AsyncMock(return_value=ActionResult(True, approved, final=True)))
    monkeypatch.setattr(oma_alert_actions, "note_tap", noted)
    await adapter._handle_oma_alert_callback(query, "oma:allow:abcd1234", cb)
    adapter.edited.assert_awaited_once_with(adapter, query, approved)
    if chat_type == "private":
        assert noted.await_args.args == ("telegram", "12345", "allow", approved)
    else:
        noted.assert_not_awaited()
