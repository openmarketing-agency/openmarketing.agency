"""Exercise persistent Discord OMA alerts and the native modal for private replies."""

from types import SimpleNamespace
from unittest.mock import ANY, AsyncMock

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
        content="A publication needs approval\n\n— Approved.", view=None, allowed_mentions=ANY)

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
    await button("approve", CODE, delivery=":dm").callback(interaction)
    approve.assert_not_awaited()
    response.send_message.assert_awaited_once()


def _interaction(channel, *, message=None, user_id=USER_ID):
    return SimpleNamespace(
        channel_id=channel.id, channel=channel, guild_id=None, message=message,
        user=SimpleNamespace(id=user_id, bot=False, display_name="Reviewer"),
        response=SimpleNamespace(send_modal=AsyncMock(), defer=AsyncMock(), send_message=AsyncMock()),
        followup=SimpleNamespace(send=AsyncMock()), edit_original_response=AsyncMock(),
    )


@pytest.mark.asyncio
async def test_personal_discord_blocker_can_receive_a_comment_then_unblock(discord_alert, monkeypatch):
    discord, dm = discord_alert
    act = AsyncMock(side_effect=[
        ActionResult(True, "Comment added."),
        ActionResult(True, "Unblocked.", final=True),
    ])
    monkeypatch.setattr(oma_alert_actions, "act_on_personal_alert", act)
    send = AsyncMock(return_value=SimpleNamespace(id=MESSAGE_ID))
    monkeypatch.setattr(discord.DMChannel, "send", send)
    adapter = DiscordAdapter(PlatformConfig(enabled=True, token="test-token"))
    adapter._client = SimpleNamespace(get_channel=lambda _id: dm(USER_ID))
    alert = OmaAlert("blocker", CODE, "A task is blocked", (
        AlertButton("Comment", "comment", CODE),
        AlertButton("Unblock", "unblock", CODE, "primary"),
    ), "", "")

    result = await adapter.send_oma_alert(
        str(CHAT_ID), alert, {"oma_personal_alert": True, "user_id": str(USER_ID)},
    )
    assert result.success and result.message_id == str(MESSAGE_ID)
    view = send.await_args.kwargs["view"]
    assert view.is_persistent()
    assert [(button.item.label, button.custom_id) for button in view.children] == [
        ("Comment", f"oma:comment:{CODE}:personal"),
        ("Unblock", f"oma:unblock:{CODE}:personal"),
    ]

    message = SimpleNamespace(id=MESSAGE_ID, content="A task is blocked", edit=AsyncMock())
    click = _interaction(dm(), message=message)
    comment, unblock = [
        await type(button).from_custom_id(click, button.item, button.template.fullmatch(button.custom_id))
        for button in view.children
    ]
    await comment.callback(click)
    act.assert_not_awaited()
    modal = click.response.send_modal.await_args.args[0]
    submit = _interaction(dm())
    await modal._scheduled_task(submit, [{
        "type": 18, "component": {"type": 4, "custom_id": "oma_alert_comment", "value": "Check the draft, <@123>."},
    }], {})
    submit.response.defer.assert_awaited_once_with(ephemeral=True, thinking=True)
    act.assert_awaited_once_with(
        "discord", str(CHAT_ID), str(USER_ID), str(MESSAGE_ID), "Reviewer", "comment", CODE,
        "Check the draft, <@123>.",
    )
    submit.edit_original_response.assert_awaited_once_with(content="Comment added.", allowed_mentions=ANY)
    message.edit.assert_not_awaited()

    click = _interaction(dm(), message=message)
    await unblock.callback(click)
    click.response.defer.assert_awaited_once_with()
    assert act.await_args.args == (
        "discord", str(CHAT_ID), str(USER_ID), str(MESSAGE_ID), "Reviewer", "unblock", CODE,
    )
    click.edit_original_response.assert_awaited_once_with(
        content="A task is blocked\n\n— Unblocked.", view=None, allowed_mentions=ANY,
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("mismatch", ["wrong_user", "wrong_chat", "wrong_message", "group"])
async def test_personal_discord_comment_modal_rejects_a_different_context(discord_alert, monkeypatch, mismatch):
    discord, dm = discord_alert
    act = AsyncMock()
    monkeypatch.setattr(oma_alert_actions, "act_on_personal_alert", act)
    button = adapter_oma_alert.oma_alert_button_class(discord)
    click = _interaction(dm(USER_ID), message=SimpleNamespace(id=MESSAGE_ID))
    await button("comment", CODE, delivery=":personal").callback(click)
    modal = click.response.send_modal.await_args.args[0]

    submit = _interaction(dm())
    if mismatch == "wrong_user":
        submit.user.id += 1
    elif mismatch == "wrong_chat":
        submit.channel.id += 1
        submit.channel_id = submit.channel.id
    elif mismatch == "wrong_message":
        submit.message = SimpleNamespace(id=MESSAGE_ID + 1)
    else:
        submit.channel = SimpleNamespace(id=CHAT_ID)
    await modal.on_submit(submit)
    act.assert_not_awaited()
    assert submit.response.send_message.await_args.kwargs["ephemeral"] is True
    submit.response.defer.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("final", [False, True])
async def test_personal_discord_blocker_removes_controls_only_when_action_is_terminal(
    discord_alert, monkeypatch, final,
):
    discord, dm = discord_alert
    act = AsyncMock(return_value=ActionResult(False, "The blocker changed.", final=final))
    monkeypatch.setattr(oma_alert_actions, "act_on_personal_alert", act)
    button = adapter_oma_alert.oma_alert_button_class(discord)
    message = SimpleNamespace(id=MESSAGE_ID, content="A task is blocked", edit=AsyncMock())
    click = _interaction(dm(), message=message)

    await button("unblock", CODE, delivery=":personal").callback(click)
    if final:
        assert click.edit_original_response.await_args.kwargs["view"] is None
        click.followup.send.assert_not_awaited()
    else:
        click.edit_original_response.assert_not_awaited()
        click.followup.send.assert_awaited_once_with("The blocker changed.", ephemeral=True, allowed_mentions=ANY)

    await button("comment", CODE, delivery=":personal").callback(click)
    submit = _interaction(dm())
    modal = click.response.send_modal.await_args.args[0]
    modal.comment._value = "Please check again."
    await modal.on_submit(submit)
    submit.edit_original_response.assert_awaited_once_with(content="The blocker changed.", allowed_mentions=ANY)
    if final:
        message.edit.assert_awaited_once_with(view=None, allowed_mentions=ANY)
    else:
        message.edit.assert_not_awaited()


@pytest.mark.asyncio
async def test_configured_discord_destination_still_comments_in_threads(discord_alert, monkeypatch):
    discord, _ = discord_alert
    act = AsyncMock(return_value=ActionResult(True, "Comment added."))
    label = AsyncMock(return_value="Task title")
    title = AsyncMock(return_value="Reply to OMA")
    monkeypatch.setattr(oma_alert_actions, "act", act)
    monkeypatch.setattr(oma_alert_actions, "comment_label", label)
    monkeypatch.setattr(oma_alert_actions, "comment_title", title)

    channel = SimpleNamespace(id=CHAT_ID + 1, parent_id=CHAT_ID)
    click = _interaction(channel)
    button = adapter_oma_alert.oma_alert_button_class(discord)
    await button("comment", CODE).callback(click)
    modal = click.response.send_modal.await_args.args[0]

    submit = _interaction(channel)
    modal.comment._value = "Follow the existing plan."
    await modal.on_submit(submit)
    act.assert_awaited_once_with(
        "discord", str(CHAT_ID), "Reviewer", "comment", CODE, "Follow the existing plan.",
        thread_id=str(channel.id),
    )
    submit.response.send_message.assert_awaited_once_with(
        "Comment added.\n> Follow the existing plan.", allowed_mentions=ANY,
    )
