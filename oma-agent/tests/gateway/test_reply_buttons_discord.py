"""Reply buttons on Discord: the labels as buttons on the last message of a reply, and a tap as the tapper's next
message. A button's id (``rb:<label>``) carries its label, so a tap needs nothing kept in memory."""

import re
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import ANY, AsyncMock, MagicMock

import pytest

import plugins.platforms.discord.adapter as discord_platform
from gateway import reply_buttons
from gateway.config import PlatformConfig
from gateway.platform_registry import reply_capabilities
from gateway.platforms.base import SendResult, utf16_len
from gateway.platforms.event import MessageType
from gateway.session import build_session_key
from plugins.platforms.discord import adapter_oma_alert
from plugins.platforms.discord.adapter import DiscordAdapter

STATUS = "📊 Marketing update\n\n⏳ Needs you (1)\n• Approve Bean Post #12"
LONG = "📣 Announce the spring sale to every list"
FOUR = ["✅ Approve #12", "👀 Review #12", "✏️ Edit #12", "📋 Full report"]
ANA = SimpleNamespace(id=42, name="ana", display_name="Ana", roles=[])


class _DynamicItem:
    """``discord.ui.DynamicItem`` as discord.py has it, for the shared discord mock, which has none."""

    def __class_getitem__(cls, _item):
        return cls

    def __init_subclass__(cls, *, template, **kwargs):
        super().__init_subclass__(**kwargs)
        cls.__discord_ui_compiled_template__ = re.compile(template)

    def __init__(self, item):
        self.item = item

    @property
    def custom_id(self):
        return self.item.custom_id


class _DM:
    def __init__(self, channel_id):
        self.id, self.name = channel_id, "dm"


class _Text:
    def __init__(self, channel_id):
        self.id, self.name, self.topic = channel_id, "ops", None
        self.guild = SimpleNamespace(id=1, name="Hermes Server")


class _Thread:
    def __init__(self, channel_id, parent):
        self.id, self.name, self.parent, self.parent_id = channel_id, "launch", parent, parent.id
        self.guild, self.topic = parent.guild, None


@pytest.fixture
def adapter(monkeypatch):
    discord = discord_platform.discord
    if not hasattr(discord.ui, "DynamicItem"):
        monkeypatch.setattr(discord.ui, "DynamicItem", _DynamicItem, raising=False)
    # Other test files leave their own AllowedMentions and channel lists behind.
    monkeypatch.setattr(discord, "AllowedMentions", SimpleNamespace(none=lambda: "no mentions"), raising=False)
    monkeypatch.setattr(discord, "DMChannel", _DM, raising=False)
    monkeypatch.setattr(discord, "Thread", _Thread, raising=False)
    for name in ("DISCORD_ALLOWED_CHANNELS", "DISCORD_IGNORED_CHANNELS", "DISCORD_FREE_RESPONSE_CHANNELS",
                 "DISCORD_NO_THREAD_CHANNELS", "DISCORD_ALLOWED_ROLES", "DISCORD_ALLOW_ALL_USERS",
                 "GATEWAY_ALLOWED_USERS", "GATEWAY_ALLOW_ALL_USERS"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("DISCORD_ALLOWED_USERS", "42")
    monkeypatch.setenv("DISCORD_REQUIRE_MENTION", "false")
    monkeypatch.setenv("DISCORD_AUTO_THREAD", "false")
    # A fresh adapter, as after a restart: no button was sent through it.
    adapter = DiscordAdapter(PlatformConfig(enabled=True, token="test-token"))
    adapter._allowed_user_ids = {"42"}
    adapter._client = SimpleNamespace(user=SimpleNamespace(id=999), get_channel=MagicMock(),
                                      get_guild=lambda _id: SimpleNamespace(get_member=lambda _uid: ANA))
    adapter._text_batch_delay_seconds = 0
    adapter._discord_history_backfill = lambda: False
    adapter.handle_message = AsyncMock()
    return adapter


def _message_in(adapter, *, edit=None):
    message = SimpleNamespace(edit=edit or AsyncMock())
    channel = SimpleNamespace(get_partial_message=MagicMock(return_value=message))
    adapter._client.get_channel.return_value = channel
    return channel, message


@pytest.mark.asyncio
@pytest.mark.parametrize("labels", [["👀 Review #12"], FOUR, [LONG, "🚀" * reply_buttons.MAX_LABEL]],
                         ids=["one", "four", "forty-characters"])
async def test_the_buttons_go_on_the_last_message_of_the_reply(adapter, labels):
    assert len(LONG) == reply_buttons.MAX_LABEL  # the longest label a reply can carry
    channel, message = _message_in(adapter)
    result = SendResult(success=True, message_id="70", raw_response={"message_ids": ["70", "71"]})
    await adapter.attach_reply_buttons("700", result, labels, metadata={"thread_id": "800"})
    adapter._client.get_channel.assert_called_once_with(800)
    channel.get_partial_message.assert_called_once_with(71)
    assert message.edit.await_args.args == ()
    sent = message.edit.await_args.kwargs
    assert set(sent) == {"view"}  # only the buttons change: the text and files stay
    view = sent["view"]
    assert view.timeout is None
    assert [(item.item.label, item.custom_id) for item in view.children] == [(label, f"rb:{label}") for label in labels]
    assert {item.item.style for item in view.children} == {discord_platform.discord.ButtonStyle.secondary}
    # Discord's limits: a row of up to 5, labels of up to 80 and ids of up to 100 (UTF-16 units).
    assert len(view.children) <= 5
    assert all(utf16_len(item.item.label) <= 80 and utf16_len(item.custom_id) <= 100 for item in view.children)


@pytest.mark.asyncio
async def test_attach_raises_when_it_cannot_show_the_buttons(adapter):
    with pytest.raises(RuntimeError):
        await adapter.attach_reply_buttons("700", SendResult(success=True), ["👀 Review #12"])
    _message_in(adapter, edit=AsyncMock(side_effect=RuntimeError("400 Bad Request")))
    with pytest.raises(RuntimeError):
        await adapter.attach_reply_buttons("700", SendResult(success=True, message_id="71"), ["👀 Review #12"])
    adapter._client = None
    with pytest.raises(RuntimeError):
        await adapter.attach_reply_buttons("700", SendResult(success=True, message_id="71"), ["👀 Review #12"])


def _interaction(channel, custom_id, *, user=ANA, content=STATUS):
    return SimpleNamespace(
        id=9001, channel=channel, channel_id=channel.id, guild=getattr(channel, "guild", None), guild_id=None,
        user=user, message=SimpleNamespace(id=71, content=content), data={"custom_id": custom_id},
        response=SimpleNamespace(edit_message=AsyncMock(), send_message=AsyncMock(), defer=AsyncMock()))


async def _tap(adapter, interaction):
    """What discord.py does with a tap: the registered class rebuilds the button from its id, then calls it."""
    button = adapter._reply_button_class()
    custom_id = interaction.data["custom_id"]
    item = await button.from_custom_id(interaction, None, button.__discord_ui_compiled_template__.fullmatch(custom_id))
    await item.callback(interaction)


@pytest.mark.asyncio
async def test_a_tap_is_the_tappers_next_message(adapter):
    interaction = _interaction(_DM(500), f"rb:{LONG}")
    await _tap(adapter, interaction)
    interaction.response.edit_message.assert_awaited_once_with(
        content=f"{STATUS}\n\n— {LONG}", view=None, allowed_mentions="no mentions")
    (event,), _ = adapter.handle_message.await_args
    assert (event.text, event.message_type, event.raw_message) == (LONG, MessageType.TEXT, None)
    assert (event.source.chat_id, event.source.chat_type, event.source.user_id, event.user_name) == (
        "500", "dm", "42", "Ana")
    # The agent sees which message the button was on, and answers without quoting it.
    assert (event.reply_to_message_id, event.reply_to_text, event.reply_to_is_own_message) == ("71", STATUS, True)
    assert event.message_id == "9001" and event.reply_anchor_override == ""


@pytest.mark.asyncio
async def test_a_tap_on_a_full_message_keeps_all_of_its_text(adapter):
    full = "x" * 1990
    interaction = _interaction(_DM(500), "rb:👀 Review #12", content=full)
    await _tap(adapter, interaction)
    interaction.response.edit_message.assert_awaited_once_with(view=None)
    assert adapter.handle_message.await_args.args[0].text == "👀 Review #12"


@pytest.mark.asyncio
@pytest.mark.parametrize("case", ["dm", "channel", "thread"])
async def test_a_tap_lands_in_the_session_of_a_typed_message(adapter, case):
    parent = _Text(700)
    channel = {"dm": _DM(500), "channel": parent, "thread": _Thread(800, parent)}[case]
    await adapter._handle_message(SimpleNamespace(
        id=123, content="what broke?", mentions=[], attachments=[], reference=None, created_at=datetime.now(UTC),
        channel=channel, author=ANA, guild=getattr(channel, "guild", None)))
    typed = adapter.handle_message.await_args.args[0]
    await _tap(adapter, _interaction(channel, "rb:👀 Review #12"))
    tapped = adapter.handle_message.await_args.args[0]
    assert tapped is not typed and tapped.text == "👀 Review #12"
    assert build_session_key(tapped.source) == build_session_key(typed.source)
    assert (tapped.source.chat_type, tapped.source.thread_id, tapped.source.parent_chat_id) == (
        typed.source.chat_type, typed.source.thread_id, typed.source.parent_chat_id)


@pytest.mark.asyncio
async def test_a_tap_from_someone_who_may_not_talk_to_the_agent_is_refused(adapter, monkeypatch):
    monkeypatch.setattr("gateway.pairing.PairingStore", lambda: SimpleNamespace(is_approved=lambda *_: False))
    interaction = _interaction(_DM(500), "rb:👀 Review #12", user=SimpleNamespace(id=7, name="eve", roles=[]))
    await _tap(adapter, interaction)
    interaction.response.send_message.assert_awaited_once_with(ANY, ephemeral=True)
    interaction.response.edit_message.assert_not_awaited()
    adapter.handle_message.assert_not_awaited()


@pytest.mark.asyncio
async def test_an_unknown_button_sends_nothing(adapter):
    interaction = _interaction(_DM(500), "rb: ")
    await _tap(adapter, interaction)
    interaction.response.defer.assert_awaited_once_with()
    interaction.response.edit_message.assert_not_awaited()
    adapter.handle_message.assert_not_awaited()


def test_reply_buttons_and_the_other_buttons_keep_to_their_own_ids(adapter, monkeypatch):
    monkeypatch.setattr(adapter_oma_alert, "_button_class", None)
    ours = adapter._reply_button_class().__discord_ui_compiled_template__
    alerts = adapter_oma_alert.oma_alert_button_class(discord_platform.discord).__discord_ui_compiled_template__
    for other in ("oma:approve:abcdef12", "oma:comment:abcdef12:personal", "clarify:c1:0", "clarify:c1:other",
                  "model_cancel", "0123456789abcdef0123456789abcdef"):
        assert not ours.fullmatch(other)
    assert not alerts.fullmatch("rb:✅ Approve oma:approve:abcdef12")


def test_every_new_client_answers_the_buttons(adapter):
    client = SimpleNamespace(add_dynamic_items=MagicMock())
    adapter._register_reply_button_items(client)
    client.add_dynamic_items.assert_called_once_with(adapter._reply_button_class())
    assert reply_capabilities(DiscordAdapter)["reply_buttons"] is True
