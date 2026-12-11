"""Slack reply buttons: a reply's ``[[buttons: ...]]`` labels come as buttons in a small message right after it, in
its thread and workspace. A tap marks them used and comes back as the tapper's next message, in the session that a
message typed beside the buttons would join."""

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from gateway import reply_buttons
from gateway.config import PlatformConfig
from gateway.platforms.base import SendResult
from gateway.platforms.event import MessageType
from gateway.session import build_session_key
from plugins.platforms.slack import adapter as slack_adapter
from plugins.platforms.slack.adapter import SlackAdapter

LABELS = ["✅ Approve #12", "👀 Review #12", "📋 Full report", "⏸️ Pause Bean"]
LONGEST = "📅 " + "x" * 38
OPTIONS = "👉 ✅ Approve #12 · 👀 Review #12"
CHANNELS = {"C_OPS": {"name": "ops"}, "D_ALICE": {"is_im": True, "user": "U_ALICE"},
            "G_TEAM": {"name": "mpdm-alice--bob-1", "is_mpim": True}}


async def _conversations_info(channel):
    return {"ok": True, "channel": {"id": channel, **CHANNELS[channel]}}


def _adapter(**extra) -> SlackAdapter:
    adapter = SlackAdapter(PlatformConfig(enabled=True, token="xoxb-fake", extra={
        "channel_prompts": {"C_OPS": "Answer in haiku."},
        "channel_skill_bindings": [{"id": "C_OPS", "skill": "triage"}], **extra}))
    client = AsyncMock()
    client.users_info = AsyncMock(return_value={"user": {"profile": {"display_name": "Alice"}}})
    client.conversations_info = AsyncMock(side_effect=_conversations_info)
    adapter._app = MagicMock(client=client)
    adapter._bot_user_id = "U_BOT"
    adapter._running = True
    adapter.handle_message = AsyncMock()
    adapter.set_authorization_check(lambda *_args, **_kwargs: True)
    return adapter


def _sent(thread_ts="1700.000100") -> SendResult:
    """What ``send`` returns for the reply's last post: Slack's chat.postMessage answer."""
    message = {"ts": "1700.000200", "text": "📊 Marketing update", **({"thread_ts": thread_ts} if thread_ts else {})}
    return SendResult(success=True, message_id="1700.000200",
                      raw_response={"ok": True, "channel": "C_OPS", "ts": "1700.000200", "message": message})


@pytest.mark.asyncio
@pytest.mark.parametrize("labels", [LABELS[:1], LABELS, [LONGEST]], ids=["one", "four", "longest"])
async def test_buttons_follow_the_reply_in_its_thread_and_workspace(labels):
    assert len(LONGEST) == reply_buttons.MAX_LABEL
    adapter = _adapter()
    other, ours = AsyncMock(), AsyncMock()
    adapter._team_clients = {"T1": other, "T2": ours}
    await adapter.attach_reply_buttons("C_OPS", _sent(), labels, metadata={"thread_id": "1700.000100",
                                                                           "slack_team_id": "T2"})
    other.chat_postMessage.assert_not_awaited()
    ours.chat_update.assert_not_awaited()  # the reply itself stays as it was sent
    posted = ours.chat_postMessage.await_args.kwargs
    assert (posted["channel"], posted["thread_ts"], posted["text"]) == (
        "C_OPS", "1700.000100", reply_buttons.as_text(labels))
    [block] = posted["blocks"]
    assert block["type"] == "actions"
    # Every label whole, on the button and in its value: a tap sends back the full label, after any restart.
    assert [(b["type"], b["text"], b["action_id"], b["value"]) for b in block["elements"]] == [
        ("button", {"type": "plain_text", "text": label, "emoji": True}, f"hermes_reply_button_{index}", label)
        for index, label in enumerate(labels)]


@pytest.mark.asyncio
@pytest.mark.parametrize("result, thread_ts", [
    (_sent(thread_ts=None), None),  # posted flat: the metadata's thread is only the session's
    (SendResult(success=True, message_id="1700.000200"), "1700.000100"),  # a sealed stream returns no message
], ids=["flat-reply", "streamed-reply"])
async def test_buttons_go_where_the_reply_went(result, thread_ts):
    adapter = _adapter(reply_in_thread=False)
    await adapter.attach_reply_buttons("D_ALICE", result, LABELS[:2], metadata={"thread_id": "1700.000100"})
    assert adapter._app.client.chat_postMessage.await_args.kwargs["thread_ts"] == thread_ts


@pytest.mark.asyncio
async def test_attach_raises_when_it_cannot_show_the_buttons():
    adapter = _adapter()
    client = adapter._app.client
    client.chat_postMessage = AsyncMock(side_effect=RuntimeError("invalid_blocks"))
    with pytest.raises(RuntimeError, match="invalid_blocks"):
        await adapter.attach_reply_buttons("C_OPS", _sent(), LABELS[:2])
    with pytest.raises(RuntimeError):  # the send posted nothing to put them after
        await adapter.attach_reply_buttons("C_OPS", SendResult(success=True), LABELS[:2])
    client.chat_postEphemeral.assert_not_awaited()


@pytest.mark.asyncio
async def test_a_private_slash_reply_keeps_its_options_private():
    adapter = _adapter()
    client = adapter._app.client
    token = slack_adapter._slash_user_id.set("U_ALICE")
    try:  # the reply went to Alice alone, through the slash command's response_url
        await adapter.attach_reply_buttons("C_OPS", SendResult(success=True), LABELS[:2])
    finally:
        slack_adapter._slash_user_id.reset(token)
    client.chat_postEphemeral.assert_awaited_once_with(channel="C_OPS", user="U_ALICE", text=OPTIONS)
    client.chat_postMessage.assert_not_awaited()


def _tap(channel_id, *, label="👀 Review #12", index=1, user_id="U_ALICE", tap_ts="1700.000400"):
    """Slack's block_actions payload for a tap on the buttons message, in the thread of the message at 1700.000100."""
    action = {"type": "button", "action_id": f"hermes_reply_button_{index}", "value": label, "action_ts": tap_ts}
    body = {"type": "block_actions", "team": {"id": "T1"}, "user": {"id": user_id, "name": "alice"},
            "channel": {"id": channel_id, "name": "directmessage"}, "actions": [action],
            "message": {"ts": "1700.000300", "thread_ts": "1700.000100", "text": OPTIONS,
                        "blocks": [{"type": "actions", "elements": []}]}}
    return body, action


@pytest.mark.asyncio
@pytest.mark.parametrize("channel_id, channel_type", [("C_OPS", "channel"), ("D_ALICE", "im"), ("G_TEAM", "mpim")],
                         ids=["channel", "dm", "group-dm"])
async def test_a_tap_is_the_tappers_next_message_in_the_same_session(channel_id, channel_type):
    adapter = _adapter()
    await adapter._handle_slack_message(
        {"text": "<@U_BOT> status?", "user": "U_ALICE", "channel": channel_id, "channel_type": channel_type,
         "ts": "1700.000100", "client_msg_id": "m1"}, {"team_id": "T1"})
    ack = AsyncMock()
    await adapter._handle_reply_button_action(ack, *_tap(channel_id))
    ack.assert_awaited_once()
    typed, tap = (call.args[0] for call in adapter.handle_message.await_args_list)
    assert (tap.text, tap.message_type, tap.message_id) == ("👀 Review #12", MessageType.TEXT, "1700.000400")
    assert (tap.source.user_id, tap.source.user_name, tap.source.is_bot) == ("U_ALICE", "Alice", False)
    # A reply to the message that carried the buttons, answered without quoting it.
    assert (tap.reply_to_message_id, tap.reply_to_text, tap.reply_to_is_own_message) == ("1700.000300", OPTIONS, True)
    assert tap.reply_anchor_override == ""
    assert build_session_key(tap.source) == build_session_key(typed.source)
    assert (tap.channel_prompt, tap.auto_skill) == (typed.channel_prompt, typed.auto_skill)
    update = adapter._app.client.chat_update.await_args.kwargs
    assert (update["channel"], update["ts"]) == (channel_id, "1700.000300")
    assert update["blocks"] == [
        {"type": "context", "elements": [{"type": "plain_text", "text": "— 👀 Review #12", "emoji": True}]}]


@pytest.mark.asyncio
async def test_buttons_take_one_tap():
    adapter = _adapter()
    await adapter._handle_reply_button_action(AsyncMock(), *_tap("C_OPS"))
    late = _tap("C_OPS", label="✅ Approve #12", index=0, user_id="U_BOB", tap_ts="1700.000500")
    await adapter._handle_reply_button_action(AsyncMock(), *late)  # a double click, or Bob before the update
    assert [call.args[0].text for call in adapter.handle_message.await_args_list] == ["👀 Review #12"]
    adapter._app.client.chat_update.assert_awaited_once()


def _refused(adapter, _body, _action):
    adapter.set_authorization_check(lambda *_args, **_kwargs: False)


def _ignored_channel(adapter, _body, _action):
    adapter.config.extra["ignored_channels"] = "C_OPS"


@pytest.mark.asyncio
@pytest.mark.parametrize("spoil", [
    _refused, _ignored_channel, lambda _adapter, _body, action: action.pop("value"),
    lambda _adapter, body, _action: body.pop("message"),
], ids=["refused", "ignored-channel", "no-label", "no-message"])
async def test_taps_that_are_refused_or_malformed_send_nothing(spoil):
    adapter = _adapter()
    body, action = _tap("C_OPS")
    spoil(adapter, body, action)
    ack = AsyncMock()
    await adapter._handle_reply_button_action(ack, body, action)
    ack.assert_awaited_once()
    adapter.handle_message.assert_not_awaited()
    adapter._app.client.chat_update.assert_not_awaited()
    adapter._app.client.chat_postMessage.assert_not_awaited()


def test_reply_buttons_and_the_other_buttons_reach_their_own_handlers(monkeypatch):
    plugins = SimpleNamespace(get_slack_action_handlers=list, get_platform_handler_factories=lambda _name: [])
    monkeypatch.setattr("hermes_cli.plugins.get_plugin_manager", lambda: plugins)
    adapter, listeners = _adapter(), []
    adapter._app = SimpleNamespace(
        action=lambda matcher: lambda handler: listeners.append((matcher, handler)),
        event=lambda _matcher: lambda handler: handler, command=lambda _matcher: lambda handler: handler,
        view=lambda _matcher: lambda handler: handler)
    adapter._register_bolt_handlers()

    def handler_for(action_id):
        """Bolt runs the first listener that matches: a string exactly, a pattern by search."""
        return next((handler for matcher, handler in listeners if (
            matcher == action_id if isinstance(matcher, str) else matcher.search(action_id))), None)

    for index in range(reply_buttons.MAX_BUTTONS):
        assert handler_for(f"hermes_reply_button_{index}") == adapter._handle_reply_button_action
    assert handler_for("hermes_clarify_choice_0") == adapter._handle_clarify_action
    assert handler_for("hermes_approve_once") == adapter._handle_approval_action
    assert handler_for("oma_approve") == adapter._handle_oma_alert_action
    assert handler_for("hermes_reply_button") is None
