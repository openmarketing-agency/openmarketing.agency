"""Exercise persistent Discord approval components for verified automatic OMA direct messages."""

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from gateway import oma_alert_actions
from gateway.config import PlatformConfig
from gateway.oma_alert_actions import ActionResult, AlertButton, OmaAlert
from plugins.platforms.discord import adapter_oma_alert
from plugins.platforms.discord.adapter import DiscordAdapter


CHAT_ID = 302523857364451329
USER_ID = 202523857364451329
MESSAGE_ID = 402523857364451329
CODE = "abcdef12"


@pytest.fixture
def discord_alert(monkeypatch):
    discord = pytest.importorskip("discord")
    monkeypatch.setattr(adapter_oma_alert, "_button_class", None)
    state = SimpleNamespace(store_user=lambda data: SimpleNamespace(id=int(data["id"])))

    def dm(recipient_id=None):
        recipients = [{"id": str(recipient_id)}] if recipient_id else []
        return discord.DMChannel(me=None, state=state, data={"id": str(CHAT_ID), "recipients": recipients})

    return discord, dm


@pytest.mark.asyncio
async def test_verified_discord_publication_alert_round_trips_through_its_private_button(discord_alert, monkeypatch):
    discord, dm = discord_alert
    approve = AsyncMock(return_value=ActionResult(True, "Approved.", final=True))
    manual = AsyncMock(return_value=ActionResult(True, "Approved manually.", final=True))
    monkeypatch.setattr(oma_alert_actions, "approve_discord_dm", approve)
    monkeypatch.setattr(oma_alert_actions, "act", manual)
    channel = dm(USER_ID)
    send = AsyncMock(return_value=SimpleNamespace(id=MESSAGE_ID))
    monkeypatch.setattr(discord.DMChannel, "send", send)
    adapter = DiscordAdapter(PlatformConfig(enabled=True, token="test-token"))
    adapter._client = SimpleNamespace(get_channel=lambda _id: channel)
    alert = OmaAlert("approval", CODE, "A publication needs approval", (
        AlertButton("Approve and queue", "approve", CODE, "primary"),
    ), "", "")

    metadata = {"oma_discord_dm_approval": True, "user_id": str(USER_ID)}
    result = await adapter.send_oma_alert(str(CHAT_ID), alert, metadata)
    assert result.success and result.message_id == str(MESSAGE_ID)
    [item] = send.await_args.kwargs["view"].children
    assert item.item.label == "Approve and queue"
    assert item.custom_id == f"oma:approve:{CODE}:dm"

    # Discord button interactions can report a partial DM with no recipients in the payload.
    response = SimpleNamespace(defer=AsyncMock(), edit_message=AsyncMock(), send_message=AsyncMock())
    interaction = SimpleNamespace(channel_id=CHAT_ID, channel=dm(), guild_id=None, response=response,
                                  edit_original_response=AsyncMock(), followup=SimpleNamespace(send=AsyncMock()),
                                  message=SimpleNamespace(id=MESSAGE_ID, content="A publication needs approval"),
                                  user=SimpleNamespace(id=USER_ID, bot=False, display_name="Reviewer"))
    restored = await type(item).from_custom_id(interaction, item.item, item.template.fullmatch(item.custom_id))
    await restored.callback(interaction)
    response.defer.assert_awaited_once_with()
    approve.assert_awaited_once_with(str(CHAT_ID), str(USER_ID), str(MESSAGE_ID), "Reviewer", CODE)
    manual.assert_not_awaited()
    interaction.edit_original_response.assert_awaited_once_with(
        content="A publication needs approval\n\n— Approved.", view=None)

    legacy_id = f"oma:approve:{CODE}"
    legacy = await type(item).from_custom_id(interaction, item.item, item.template.fullmatch(legacy_id))
    await legacy.callback(interaction)
    manual.assert_awaited_once_with("discord", str(CHAT_ID), "Reviewer", "approve", CODE, thread_id="")

    adapter._client.get_channel = lambda _id: dm(USER_ID + 1)
    send.reset_mock()
    assert not (await adapter.send_oma_alert(str(CHAT_ID), alert, metadata)).success
    send.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("channel_kind", ["guild", "group", "bot", "missing_message"])
async def test_private_discord_publication_button_requires_a_verified_dm(discord_alert, monkeypatch, channel_kind):
    discord, dm = discord_alert
    approve = AsyncMock()
    monkeypatch.setattr(oma_alert_actions, "approve_discord_dm", approve)
    button = adapter_oma_alert.oma_alert_button_class(discord)
    response = SimpleNamespace(send_message=AsyncMock())
    interaction = SimpleNamespace(
        channel_id=CHAT_ID, channel=SimpleNamespace(id=CHAT_ID) if channel_kind == "group" else dm(USER_ID),
        guild_id=CHAT_ID if channel_kind == "guild" else None, response=response,
        message=None if channel_kind == "missing_message" else SimpleNamespace(id=MESSAGE_ID),
        user=SimpleNamespace(id=USER_ID, bot=channel_kind == "bot"),
    )
    await button("approve", CODE, direct=True).callback(interaction)
    approve.assert_not_awaited()
    response.send_message.assert_awaited_once()
