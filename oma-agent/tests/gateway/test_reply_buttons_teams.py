"""Teams reply buttons: the labels come as Action.Execute buttons on a small card right after the reply, and a tap
comes back as the tapper's next message while the card shows "— <label>" in place of its buttons."""

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from gateway import reply_buttons
from gateway.config import PlatformConfig
from gateway.platforms.base import SendResult
from gateway.platforms.event import MessageType
from gateway.session import build_session_key
from tests.gateway._plugin_adapter_loader import load_plugin_adapter

teams = load_plugin_adapter("teams")

DM = "a:1dm-ana"
LONG = "📋 Full weekly report for the Bean launch"
SERVICE_URL = "https://smba.trafficmanager.net/emea/"


class _Card:
    """Stands in for the SDK's AdaptiveCard: keeps what the adapter puts on it."""

    def __init__(self):
        self.version = self.body = self.actions = None

    def with_version(self, version):
        self.version = version
        return self

    def with_body(self, body):
        self.body = body
        return self

    def with_actions(self, actions):
        self.actions = actions
        return self


@pytest.fixture
def adapter(monkeypatch):
    """A Teams adapter whose SDK names are plain stand-ins (the SDK may be absent) and whose app records sends."""
    for name, fake in {
        "AdaptiveCard": _Card,
        "ExecuteAction": lambda **kw: SimpleNamespace(type="Action.Execute", **kw),
        "TextBlock": lambda **kw: SimpleNamespace(type="TextBlock", **kw),
        "InvokeResponse": lambda status, body: SimpleNamespace(status=status, body=body),
        "AdaptiveCardActionCardResponse": lambda value: SimpleNamespace(card=value),
        "AdaptiveCardActionMessageResponse": lambda value: SimpleNamespace(message=value),
    }.items():
        monkeypatch.setattr(teams, name, fake)
    return _adapter()


def _adapter():
    adapter = teams.TeamsAdapter(PlatformConfig(
        enabled=True, extra={"client_id": "bot-id", "client_secret": "secret", "tenant_id": "tenant"}))
    adapter._app = SimpleNamespace(id="bot-id", send=AsyncMock(return_value=SimpleNamespace(id="1765440000002")))
    adapter._send_card = AsyncMock(return_value=SimpleNamespace(id="1765440000002"))
    adapter.handle_message = AsyncMock()
    adapter._card_action_denied = lambda _from: None
    return adapter


def _conversation(conversation_type):
    conv_id = {"personal": DM, "groupChat": "19:team-chat@thread.v2",
               "channel": "19:general@thread.tacv2;messageid=1765440000000"}[conversation_type]
    return SimpleNamespace(id=conv_id, conversation_type=conversation_type, tenant_id="tenant", name=None)


def _tap(data, conversation_type="personal"):
    """The invoke Teams sends for a tapped Action.Execute button; ``reply_to_id`` is the card's message."""
    activity = SimpleNamespace(
        id="f:tap-1", reply_to_id="1765440000002", conversation=_conversation(conversation_type),
        from_=SimpleNamespace(id="29:ana", aad_object_id="aad-ana", name="Ana"),
        value=SimpleNamespace(action=SimpleNamespace(type="Action.Execute", verb="hermes_reply", data=data)))
    return SimpleNamespace(activity=activity, conversation_ref=SimpleNamespace(service_url=SERVICE_URL))


@pytest.mark.asyncio
@pytest.mark.parametrize("labels", [
    ["✅ Approve #12"],
    ["✅ Approve #12", "👀 Review #12", "📋 Full report", "⏸️ Pause Bean"],
    [LONG],
], ids=["one", "four", "forty-characters"])
async def test_attach_sends_a_card_whose_buttons_carry_their_full_labels(adapter, labels):
    assert len(LONG) == reply_buttons.MAX_LABEL
    reply = SendResult(success=True, message_id="1765440000001")
    await adapter.attach_reply_buttons(DM, reply, labels, metadata={"notify": True})
    (chat_id, card), _ = adapter._send_card.await_args
    assert (chat_id, card.version, card.body) == (DM, "1.4", None)  # buttons only: the reply above has the text
    assert [(a.type, a.title, a.verb, a.data) for a in card.actions] == [
        ("Action.Execute", label, "hermes_reply", {"rb": label}) for label in labels]


@pytest.mark.asyncio
async def test_attach_raises_when_the_card_cannot_go_out(adapter):
    reply = SendResult(success=True, message_id="1765440000001")
    adapter._send_card = AsyncMock(side_effect=RuntimeError("403 Forbidden"))
    with pytest.raises(RuntimeError, match="403"):
        await adapter.attach_reply_buttons(DM, reply, ["✅ Approve #12"])
    adapter._app = None
    with pytest.raises(RuntimeError):
        await adapter.attach_reply_buttons(DM, reply, ["✅ Approve #12"])


@pytest.mark.asyncio
async def test_a_card_goes_out_through_app_send_with_the_conversations_service_url(adapter):
    activity, fallback = object(), object()
    adapter._conv_refs[DM] = SimpleNamespace(service_url=SERVICE_URL)
    await adapter._send_via_conv_ref(DM, activity, fallback)
    adapter._app.send.assert_awaited_once_with(DM, activity, service_url=SERVICE_URL)
    assert "1765440000002" in adapter._sent_ids  # a reply to the card counts as addressed to the bot


@pytest.mark.asyncio
@pytest.mark.parametrize("conversation_type", ["personal", "groupChat", "channel"])
async def test_a_tap_is_the_tappers_next_message_even_after_a_restart(adapter, conversation_type):
    labels = ["✅ Approve #12", LONG]
    await adapter.attach_reply_buttons(DM, SendResult(success=True, message_id="1765440000001"), labels)
    (_, card), _ = adapter._send_card.await_args
    restarted = _adapter()  # nothing kept in memory: the button's data is all a tap needs
    response = await restarted._on_card_action(_tap(card.actions[1].data, conversation_type))

    (event,), _ = restarted.handle_message.await_args
    assert (event.text, event.message_type) == (LONG, MessageType.TEXT)
    assert (event.source.user_id, event.source.user_name, event.message_id) == ("aad-ana", "Ana", "f:tap-1")
    assert (event.reply_to_message_id, event.reply_to_is_own_message, event.reply_anchor_override) == (
        "1765440000002", True, "")
    resolved = response.body.card
    assert response.status == 200 and resolved.actions is None
    assert [(block.type, block.text) for block in resolved.body] == [("TextBlock", f"— {LONG}")]
    assert restarted._conv_refs[event.source.chat_id].service_url == SERVICE_URL

    # The same session as a message that person types there.
    tap = _tap({}, conversation_type).activity
    typed = SimpleNamespace(id="1765440000003", text=LONG, from_=tap.from_, conversation=tap.conversation,
                            recipient=SimpleNamespace(id="28:bot-id"), attachments=[], entities=[], reply_to_id=None)
    await restarted._on_message(SimpleNamespace(activity=typed, conversation_ref=None))
    typed_event = restarted.handle_message.await_args.args[0]
    assert build_session_key(event.source) == build_session_key(typed_event.source)
    assert event.source.chat_type == typed_event.source.chat_type == teams._CHAT_TYPES[conversation_type]


@pytest.mark.asyncio
async def test_a_refused_tap_keeps_the_buttons_and_sends_nothing(adapter):
    adapter._card_action_denied = lambda _from: "⛔ Not authorized."
    response = await adapter._on_card_action(_tap({"rb": "✅ Approve #12"}))
    assert (response.status, response.body.message) == (200, "⛔ Not authorized.")
    adapter.handle_message.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("data", [{"rb": ""}, {"rb": "  "}, {"rb": 7}, {"rb": None}, {}, {"other": "x"}])
async def test_an_unknown_or_malformed_tap_is_acknowledged_and_sends_nothing(adapter, data):
    response = await adapter._on_card_action(_tap(data))
    assert (response.status, response.body.message) == (200, teams.t("platform.teams.approval.unknown_action"))
    adapter.handle_message.assert_not_awaited()
    adapter._app.send.assert_not_awaited()
    adapter._send_card.assert_not_awaited()


@pytest.mark.asyncio
async def test_an_approval_click_is_not_taken_for_a_reply_button(adapter, monkeypatch):
    monkeypatch.setattr("tools.approval.has_blocking_approval", lambda _key: False)
    response = await adapter._on_card_action(_tap({"hermes_action": "approve_once", "session_key": "s1"}))
    assert response.body.card.body[-1].text == teams.t("platform.shared.approval_expired")
    adapter.handle_message.assert_not_awaited()
