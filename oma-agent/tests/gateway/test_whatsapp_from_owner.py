"""Tests how WhatsApp projects authenticated bridge identities and exact alert replies.

The Node bridge sets ``fromOwner: true`` on inbound `fromMe` messages that
look owner-typed (linked-device send, not echoed from /send) when the
operator opts into ``WHATSAPP_FORWARD_OWNER_MESSAGES``.  These tests pin
the adapter's responsibility: lift that flag onto
``MessageEvent.metadata["whatsapp_from_owner"]``, prefix ``MessageEvent.text``
with ``[owner reply] ``, and otherwise leave metadata absent and text
unchanged. Self-chat messages carry the linked JID separately so an alert
reply can match its sender and quoted stanza across phone and LID chat forms.
"""

from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock, MagicMock

import pytest

from gateway.config import Platform, PlatformConfig
from plugins.platforms.whatsapp.adapter import WhatsAppAdapter


@pytest.fixture(autouse=True)
def _whatsapp_open_optin(monkeypatch):
    """Opt into WhatsApp allow-all so ``dm_policy: open`` dispatch tests run.

    The adapter fails closed on ``open`` without an allow-all opt-in
    (SECURITY.md 2.6); these owner-DM tests set ``_dm_policy = "open"``.
    """
    monkeypatch.setenv("WHATSAPP_ALLOW_ALL_USERS", "true")


def _make_adapter():
    adapter = WhatsAppAdapter.__new__(WhatsAppAdapter)
    adapter.platform = Platform.WHATSAPP
    adapter.config = PlatformConfig(enabled=True)
    adapter._message_handler = AsyncMock()
    adapter._dm_policy = "open"
    adapter._allow_from = set()
    adapter._group_policy = "open"
    adapter._group_allow_from = set()
    adapter._mention_patterns = []
    adapter._free_response_chats = set()
    adapter._whatsapp_free_response_chats = lambda: set()
    return adapter


def _dm_payload(**overrides):
    payload = {
        "messageId": "M1",
        "chatId": "6281234567890@s.whatsapp.net",
        "senderId": "6281234567890@s.whatsapp.net",
        "senderName": "Customer",
        "chatName": "Customer",
        "isGroup": False,
        "body": "hi from the linked phone",
        "hasMedia": False,
        "mediaType": "",
        "mediaUrls": [],
        "mentionedIds": [],
        "quotedParticipant": "",
        "botIds": [],
        "timestamp": 0,
    }
    payload.update(overrides)
    return payload


def test_metadata_flag_set_when_payload_has_from_owner():
    adapter = _make_adapter()
    payload = _dm_payload(fromOwner=True)

    event = asyncio.run(adapter._build_message_event(payload))

    assert event is not None
    assert event.metadata.get("whatsapp_from_owner") is True
    assert event.text.startswith("[owner reply] ")
    assert event.text == "[owner reply] hi from the linked phone"


def test_from_owner_does_not_double_prefix_when_already_tagged():
    adapter = _make_adapter()
    payload = _dm_payload(
        fromOwner=True,
        body="[owner reply] already tagged",
    )

    event = asyncio.run(adapter._build_message_event(payload))

    assert event is not None
    assert event.metadata.get("whatsapp_from_owner") is True
    assert event.text == "[owner reply] already tagged"


@pytest.mark.asyncio
async def test_self_chat_reply_carries_the_verified_chat_and_stanza_even_on_a_lid():
    adapter = _make_adapter()
    self_chat = "6281234567890@s.whatsapp.net"
    lid = "67890123456789@lid"
    payload = _dm_payload(
        chatId=lid, senderId=lid, selfChatJid=self_chat, hasQuotedMessage=False, quotedMessageId="OMA-ALERT",
    )

    event = await adapter._build_message_event(payload)

    assert event is not None
    assert event.source.chat_id == lid
    assert event.source.user_id == lid
    assert event.source.user_id_alt == self_chat
    assert event.metadata["whatsapp_self_chat"] == self_chat
    assert event.reply_to_message_id == "OMA-ALERT"
    assert event.text == payload["body"]


@pytest.mark.asyncio
@pytest.mark.parametrize("allow_from, accepted", [
    ("6281234567890", True),
    ("67890123456789@lid", True),
    ("6281234567891", False),
])
async def test_self_chat_reply_honors_the_configured_allowlist(allow_from, accepted):
    adapter = _make_adapter()
    adapter._dm_policy = "allowlist"
    adapter._allow_from = {allow_from}
    lid = "67890123456789@lid"
    event = await adapter._build_message_event(
        _dm_payload(chatId=lid, senderId=lid, selfChatJid="6281234567890@s.whatsapp.net"),
    )

    assert (event is not None) is accepted


@pytest.mark.asyncio
async def test_personal_whatsapp_alert_replies_keep_separate_targets():
    adapter = _make_adapter()
    adapter._send_read_receipt = AsyncMock()
    adapter.handle_message = AsyncMock()
    adapter._enqueue_text_event = MagicMock()
    adapter._busy_text_mode = "queue"
    chat = "6281234567890@s.whatsapp.net"

    for body, target in (("approve", "APPROVAL"), ("My answer", "QUESTION")):
        await adapter._process_inbound(_dm_payload(body=body, selfChatJid=chat, quotedMessageId=target))
    replies = [call.args[0] for call in adapter.handle_message.await_args_list]

    assert [(event.text, event.reply_to_message_id) for event in replies] == [
        ("approve", "APPROVAL"), ("My answer", "QUESTION"),
    ]
    assert all(not adapter._is_queue_text_debounce_candidate(event) for event in replies)
    adapter._enqueue_text_event.assert_not_called()
    await adapter._process_inbound(_dm_payload(selfChatJid=chat))
    ordinary = adapter._enqueue_text_event.call_args.args[0]
    assert adapter._is_queue_text_debounce_candidate(ordinary)


@pytest.mark.asyncio
@pytest.mark.parametrize("overrides", [
    {"isGroup": True},
    {"fromOwner": True},
    {"chatId": "6281234567890@broadcast"},
    {"selfChatJid": "6281234567890@g.us"},
    {"selfChatJid": None},
])
async def test_nonself_payloads_do_not_get_an_oma_self_chat_identity(overrides):
    adapter = _make_adapter()
    adapter._should_process_message = lambda *_args, **_kwargs: True
    payload = _dm_payload(selfChatJid="6281234567890@s.whatsapp.net", quotedMessageId="OMA-ALERT")
    payload.update(overrides)

    event = await adapter._build_message_event(payload)

    assert event is not None
    assert "whatsapp_self_chat" not in event.metadata
    assert event.source.user_id_alt is None
    assert event.reply_to_message_id is None


