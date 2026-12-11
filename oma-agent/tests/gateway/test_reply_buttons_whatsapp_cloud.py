"""Reply buttons on WhatsApp (Cloud API): a sent message cannot be edited, so the labels come in one small interactive
message right after the reply. A tap comes back as the tapper's next message, with the full label from the button id."""

import asyncio
import hashlib
import hmac
import json
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from gateway import reply_buttons
from gateway.config import PlatformConfig
from gateway.platform_registry import reply_capabilities
from gateway.platforms.base import SendResult
from gateway.platforms.event import MessageType
from plugins.platforms.whatsapp_cloud.adapter import WhatsAppCloudAdapter, _reply_button_label

ANA, STRANGER, BUSINESS = "15551234567", "15559990000", "15550000000"
STATUS = "📊 Marketing update\n\n⏳ Needs you (1)\n• Approve Bean Post #12"
LONG = "📝 Rewrite the caption of the spring post"  # MAX_LABEL characters
REPLY = SendResult(success=True, message_id="wamid.reply")


def _adapter() -> WhatsAppCloudAdapter:
    """A connected adapter that lets ANA in; Graph is a fake that numbers what it sends."""
    adapter = WhatsAppCloudAdapter(PlatformConfig(enabled=True, extra={
        "phone_number_id": "1000", "access_token": "fake", "app_secret": "key", "allow_from": [ANA]}))
    adapter.posted, numbers = [], iter(range(1, 100))

    async def post(url, **kwargs):
        adapter.posted.append(kwargs["json"])
        wamid = f"wamid.out{next(numbers)}"
        return SimpleNamespace(status_code=200, json=lambda: {"messages": [{"id": wamid}]}, text="")

    adapter._http_client = SimpleNamespace(post=AsyncMock(side_effect=post))
    adapter.handle_message = AsyncMock()
    return adapter


def _webhook(sender: str, reply: dict, *, kind: str = "button_reply", tapped: str = "wamid.out2"):
    """Meta's signed POST for a tap on the interactive message *tapped*."""
    message = {"from": sender, "id": "wamid.tap1", "timestamp": "0", "type": "interactive",
               "context": {"from": BUSINESS, "id": tapped}, "interactive": {"type": kind, kind: reply}}
    body = json.dumps({"object": "whatsapp_business_account", "entry": [{"id": "waba", "changes": [{
        "field": "messages", "value": {
            "messaging_product": "whatsapp",
            "metadata": {"display_phone_number": BUSINESS, "phone_number_id": "1000"},
            "contacts": [{"profile": {"name": "Ana"}, "wa_id": sender}], "messages": [message]}}]}]}).encode()

    async def readexactly(size):
        raise asyncio.IncompleteReadError(body, size)

    signature = "sha256=" + hmac.new(b"key", body, hashlib.sha256).hexdigest()
    return SimpleNamespace(content=SimpleNamespace(readexactly=readexactly), headers={"X-Hub-Signature-256": signature})


def test_whatsapp_cloud_shows_reply_buttons():
    assert reply_capabilities(WhatsAppCloudAdapter)["reply_buttons"] is True


@pytest.mark.asyncio
async def test_one_label_is_one_button_in_a_message_after_the_reply():
    whatsapp = _adapter()
    await whatsapp.attach_reply_buttons(ANA, REPLY, ["👀 Review #12"], metadata={"notify": True})
    assert whatsapp.posted == [{
        "messaging_product": "whatsapp", "recipient_type": "individual", "to": ANA, "type": "interactive",
        "interactive": {"type": "button", "body": {"text": "👉"}, "action": {"buttons": [
            {"type": "reply", "reply": {"id": "rb:👀 Review #12", "title": "👀 Review #12"}}]}}}]


@pytest.mark.asyncio
@pytest.mark.parametrize(("labels", "kind"), [
    (["✅ Approve #12", "👀 Review #12", "📋 Full report"], "button"),
    (["✅ Approve #12", "x" * 20], "button"),
    (["✅ Approve #12", "x" * 21], "list"),  # a title past 20 characters does not fit a button
])
async def test_up_to_three_short_labels_are_buttons(labels, kind):
    whatsapp = _adapter()
    await whatsapp.attach_reply_buttons(ANA, REPLY, labels)
    assert whatsapp.posted[0]["interactive"]["type"] == kind


@pytest.mark.asyncio
async def test_four_labels_are_a_list():
    whatsapp = _adapter()
    labels = ["✅ Approve #12", "👀 Review #12", "📋 Full report", "⏸️ Pause the ads"]
    await whatsapp.attach_reply_buttons(ANA, REPLY, labels)
    assert whatsapp.posted[0]["interactive"] == {
        "type": "list", "body": {"text": "👉"},
        "action": {"button": "Choose", "sections": [{"rows": [{"id": f"rb:{label}", "title": label} for label in labels]}]}}


@pytest.mark.asyncio
async def test_a_long_label_is_cut_in_the_row_title_but_kept_whole_in_the_id_and_below():
    assert len(LONG) == reply_buttons.MAX_LABEL
    whatsapp = _adapter()
    await whatsapp.attach_reply_buttons(ANA, REPLY, [LONG])
    (row,) = whatsapp.posted[0]["interactive"]["action"]["sections"][0]["rows"]
    assert row == {"id": f"rb:{LONG}", "title": "📝 Rewrite the caption o…", "description": LONG}
    assert len(row["title"]) == 24


@pytest.mark.asyncio
async def test_attach_raises_when_the_buttons_cannot_be_shown():
    whatsapp = _adapter()
    refused = SimpleNamespace(status_code=400, text="", json=lambda: {"error": {"message": "Invalid parameter", "code": 100}})
    whatsapp._http_client.post = AsyncMock(return_value=refused)
    with pytest.raises(RuntimeError, match="Invalid parameter"):
        await whatsapp.attach_reply_buttons(ANA, REPLY, ["👀 Review #12"])
    whatsapp._http_client = None  # not connected
    with pytest.raises(RuntimeError):
        await whatsapp.attach_reply_buttons(ANA, REPLY, ["👀 Review #12"])


@pytest.mark.asyncio
async def test_a_tap_is_the_tappers_next_message_even_after_a_restart():
    before = _adapter()
    reply = await before.send(ANA, STATUS)  # wamid.out1
    await before.attach_reply_buttons(ANA, reply, ["✅ Approve #12", "👀 Review #12"])  # wamid.out2

    after = _adapter()  # a restarted gateway: nothing in memory
    response = await after._handle_webhook(_webhook(ANA, {"id": "rb:👀 Review #12", "title": "👀 Review #12"}))
    assert response.status == 200  # Meta's acknowledgement
    after.handle_message.assert_awaited_once()
    (event,), _ = after.handle_message.await_args
    assert event.text == "👀 Review #12" and event.message_type == MessageType.TEXT
    assert (event.source.chat_id, event.source.chat_type, event.source.user_id, event.user_name) == (ANA, "dm", ANA, "Ana")
    # A reply to the buttons message, with the text of the reply they came with, answered without quoting it.
    assert (event.reply_to_message_id, event.reply_to_text, event.reply_to_is_own_message) == ("wamid.out2", STATUS, True)
    assert (event.message_id, event.raw_message, event.reply_anchor_override) == ("wamid.tap1", None, "")
    assert datetime.now(UTC) - event.timestamp < timedelta(minutes=1)
    # WhatsApp cannot edit the buttons message to mark them used: the tap sends nothing back.
    assert after.posted == []


@pytest.mark.asyncio
async def test_a_list_tap_gives_the_full_label_not_the_cut_title():
    whatsapp = _adapter()
    reply = {"id": f"rb:{LONG}", "title": "📝 Rewrite the caption o…", "description": LONG}
    await whatsapp._handle_webhook(_webhook(ANA, reply, kind="list_reply"))
    (event,), _ = whatsapp.handle_message.await_args
    assert event.text == LONG and event.reply_to_message_id == "wamid.out2"


@pytest.mark.asyncio
@pytest.mark.parametrize(("sender", "button_id"), [
    (ANA, "rb:"), (ANA, "rb:   "),  # no label
    (STRANGER, "rb:👀 Review #12"),  # not let in: the channel's button gate drops it
])
async def test_a_tap_without_a_label_or_from_a_stranger_sends_nothing(sender, button_id):
    whatsapp = _adapter()
    response = await whatsapp._handle_webhook(_webhook(sender, {"id": button_id, "title": "👀 Review #12"}))
    assert response.status == 200
    whatsapp.handle_message.assert_not_awaited()
    assert whatsapp.posted == []


@pytest.mark.asyncio
async def test_reply_buttons_and_the_other_buttons_keep_to_their_own_taps():
    def tap(button_id):
        return {"from": ANA, "type": "interactive", "interactive": {"type": "button_reply", "button_reply": {
            "id": button_id, "title": "x"}}}

    for other in ("cl:q1:0", "appr:a1:approve", "sc:once:c1", "oma:approve:AB12"):
        assert _reply_button_label(tap(other)) is None
    assert _reply_button_label(tap("rb:cl:q1:0")) == "cl:q1:0"
    whatsapp = _adapter()
    whatsapp._clarify_state["q1"] = "sess-1"
    assert await whatsapp._dispatch_interactive_reply(tap("rb:cl:q1:0"), {}) is False  # no resolver takes it
    assert whatsapp._clarify_state == {"q1": "sess-1"}
