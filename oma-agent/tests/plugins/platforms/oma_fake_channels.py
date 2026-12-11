"""Fake chat platforms for OMA alert tests: a real adapter on each side of a faked platform API.

Every channel wraps the platform's real adapter and replaces only the platform's network client (the
Telegram Bot API object, the Slack Web API client, the Graph API HTTP client, signal-cli's JSON-RPC
call, ...). It records what a person would see in the chat and acts like that person: a tap goes
through the adapter's own button handler, a reply through the gateway's alert intercept.

``Sent.text`` is the message as a person reads it: markup and the platform's escaping removed.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import html
import itertools
import json
import re
from types import SimpleNamespace
from typing import Any, Optional
from unittest.mock import AsyncMock, MagicMock

from gateway.config import GatewayConfig, Platform, PlatformConfig
from gateway.platforms.base import SendResult
from gateway.platforms.event import MessageEvent
from gateway.session import SessionSource

PERSON = "Ana"
_TAGS = re.compile(r"<[^>]+>")
_TYPED_CODE = re.compile(r"send: [a-z]+ ([0-9a-f]{8})")


@dataclass
class Sent:
    """One message in the fake chat, as the person sees it."""
    id: str
    chat: str
    text: str
    buttons: list[tuple[str, str]] = field(default_factory=list)  # (label, the platform's action id)
    image: str = ""
    edits: list[str] = field(default_factory=list)
    from_bot: bool = True

    @property
    def shown(self) -> str:
        """The text now on screen: the last edit, else the text that was sent."""
        return self.edits[-1] if self.edits else self.text

    def action_id(self, label: str) -> str:
        matches = [data for name, data in self.buttons if name == label]
        assert matches, f"no {label!r} button; buttons are {[name for name, _ in self.buttons]}"
        return matches[0]

    @property
    def code(self) -> str:
        """The alert code from a button or the typed command hint."""
        for _, data in self.buttons:
            if found := re.search(r"oma_?(?:dm_)?:?[a-z]*:([0-9a-f]{8})", data):
                return found[1]
        found = _TYPED_CODE.search(self.text)
        assert found, f"no alert code in {self.text!r}"
        return found[1]


class FakeChannel:
    """Base: a group chat (or the person's chat, where the platform has no groups) set up as an alert destination."""

    name: str
    chat_id: str
    user_id: str = "42"
    chat_type: str = "group"
    has_buttons: bool = False

    @property
    def platform(self) -> Platform:
        # Plugin platforms (Google Chat, WhatsApp Cloud) join the enum at registration, so look them up by value.
        return Platform(self.name)

    def __init__(self) -> None:
        self.sent: list[Sent] = []
        self._ids = itertools.count(1001)
        self.adapter: Any = None

    # -------------------------------------------------------------- recording

    def record(self, chat: str, text: str, buttons=(), *, image: str = "", message_id: Optional[str] = None) -> Sent:
        sent = Sent(message_id or str(next(self._ids)), str(chat), text, list(buttons), image)
        self.sent.append(sent)
        return sent

    def find(self, message_id: str) -> Sent:
        return next(message for message in self.sent if message.id == str(message_id))

    def alerts(self, start: str = "") -> list[Sent]:
        """Messages from OMA, optionally only those whose text starts with ``start``."""
        return [message for message in self.sent if message.from_bot and message.text.startswith(start)]

    def alert(self, start: str) -> Sent:
        found = self.alerts(start)
        assert len(found) == 1, f"expected one alert starting {start!r}, got {[m.text[:60] for m in self.sent]}"
        return found[0]

    # -------------------------------------------------------------- wiring

    def destination(self) -> dict:
        return {"platform": self.platform.value, "chat_id": self.chat_id}

    def runner(self) -> SimpleNamespace:
        return SimpleNamespace(
            config=GatewayConfig(platforms={self.platform: PlatformConfig(enabled=True)}),
            adapters={self.platform: self.adapter},
            _thread_metadata_for_target=lambda platform, chat, thread, **kw: {"thread_id": thread} if thread else None,
        )

    # -------------------------------------------------------------- the person

    def _event(self, text: str, reply_to: Optional[str]) -> MessageEvent:
        source = SessionSource(platform=self.platform, chat_id=self.chat_id, chat_type=self.chat_type,
                               user_id=self.user_id, user_name=PERSON)
        return MessageEvent(text=text, source=source, reply_to_message_id=reply_to)

    async def write(self, text: str, *, reply_to: Optional[Sent] = None) -> Optional[str]:
        """Send ``text`` to the chat (quoting ``reply_to``); return what OMA answers, or None for the agent."""
        from gateway.oma_alert_actions import intercept

        self.record(self.chat_id, text, message_id=f"in-{next(self._ids)}").from_bot = False
        answer = await intercept(self._event(text, reply_to.id if reply_to else None))
        if answer is not None:
            self.record(self.chat_id, answer)
        return answer

    async def tap(self, message: Sent, label: str) -> None:
        raise AssertionError(f"{self.platform.value} alerts have no buttons")

    async def act(self, message: Sent, label: str, action: str) -> None:
        """Do ``action`` the way a person can on this platform: tap the button, else reply with the word."""
        if self.has_buttons:
            await self.tap(message, label)
        else:
            await self.write(f"{action} {message.code}")

    async def comment(self, message: Sent, text: str) -> None:
        """Comment on (or answer) an alert the way this platform offers it."""
        await self.write(f"comment {message.code} {text}")


# ------------------------------------------------------------------ Telegram

class TelegramChannel(FakeChannel):
    name = "telegram"
    chat_id = "-100123456789"
    has_buttons = True

    def __init__(self) -> None:
        super().__init__()
        from plugins.platforms.telegram.adapter import TelegramAdapter

        self.adapter = TelegramAdapter(PlatformConfig(enabled=True, token="123456:fake"))
        self.adapter._bot = _TelegramBot(self)

    async def tap(self, message: Sent, label: str) -> None:
        data = message.action_id(label)
        query = _TelegramQuery(self, message, data)
        await self.adapter._handle_oma_alert_callback(query, data, {"chat_id": int(self.chat_id), "thread_id": None})
        if query.toast:
            self.record(self.chat_id, query.toast).from_bot = True

    async def comment(self, message: Sent, text: str) -> None:
        await self.tap(message, _comment_label(message))
        prompt = self.sent[-1]
        await self.write(text, reply_to=prompt)


def _telegram_text(text: str, parse_mode: Any) -> str:
    if str(parse_mode).upper().endswith("HTML"):
        return html.unescape(_TAGS.sub("", text))
    return re.sub(r"\\([_*\[\]()~`>#+\-=|{}.!\\])", r"\1", text)


class _TelegramBot:
    def __init__(self, channel: TelegramChannel) -> None:
        self.channel = channel

    async def send_message(self, chat_id, text, reply_markup=None, parse_mode=None, **_kwargs):
        rows = getattr(reply_markup, "inline_keyboard", None) or ()
        buttons = [(button.text, button.callback_data) for row in rows for button in row]
        sent = self.channel.record(str(chat_id), _telegram_text(text, parse_mode), buttons)
        return SimpleNamespace(message_id=int(sent.id), chat_id=chat_id, text_html=text)

    async def send_photo(self, chat_id, photo, caption=None, parse_mode=None, reply_markup=None, **_kwargs):
        rows = getattr(reply_markup, "inline_keyboard", None) or ()
        buttons = [(button.text, button.callback_data) for row in rows for button in row]
        image = photo if isinstance(photo, str) else "upload"
        sent = self.channel.record(str(chat_id), _telegram_text(caption or "", parse_mode), buttons, image=image)
        return SimpleNamespace(message_id=int(sent.id), chat_id=chat_id)

    async def send_chat_action(self, *_args, **_kwargs):
        return True


class _TelegramQuery:
    def __init__(self, channel: TelegramChannel, message: Sent, data: str) -> None:
        self.channel, self.sent, self.data, self.toast = channel, message, data, ""
        self.from_user = SimpleNamespace(id=int(channel.user_id), first_name=PERSON, username="ana")
        self.message = SimpleNamespace(message_id=int(message.id), chat_id=int(channel.chat_id),
                                       text_html=html.escape(message.shown), message_thread_id=None,
                                       is_topic_message=False)

    async def answer(self, text=None, show_alert=False, **_kwargs):
        self.toast = text or ""

    async def edit_message_text(self, text, parse_mode=None, reply_markup=None, **_kwargs):
        self.sent.edits.append(_telegram_text(text, parse_mode))
        if reply_markup is None:
            self.sent.buttons = []


# ------------------------------------------------------------------ Discord

class DiscordChannel(FakeChannel):
    name = "discord"
    chat_id = "302523857364451330"
    user_id = "202523857364451329"
    has_buttons = True

    def __init__(self) -> None:
        super().__init__()
        import discord
        from plugins.platforms.discord import adapter_oma_alert
        from plugins.platforms.discord.adapter import DiscordAdapter

        adapter_oma_alert._button_class = None
        self.discord = discord
        self.adapter = DiscordAdapter(PlatformConfig(enabled=True, token="fake"))
        channel = SimpleNamespace(id=int(self.chat_id), send=self._send, parent_id=None)
        self.channel = channel
        self.adapter._client = SimpleNamespace(get_channel=lambda _id: channel, fetch_channel=AsyncMock(return_value=channel),
                                               user=SimpleNamespace(id=1))
        self.views: dict[str, Any] = {}

    async def _send(self, content=None, view=None, file=None, embed=None, **_kwargs):
        buttons = [(item.item.label, item.custom_id) for item in (view.children if view else ())]
        text = re.sub(r"\\([\\*_~`|>#\-\[\]()])", r"\1", content or "")
        sent = self.record(self.chat_id, text, buttons, image="upload" if file is not None else "")
        if view is not None:
            self.views[sent.id] = view
        return SimpleNamespace(id=int(sent.id), content=content or "")

    def _interaction(self, message: Sent) -> SimpleNamespace:
        def edit(content=None, view=None, **_kwargs):
            if content is not None:
                message.edits.append(re.sub(r"\\([\\*_~`|>#\-\[\]()])", r"\1", content))
            if view is None:
                message.buttons = []

        async def respond(content=None, **_kwargs):
            self.record(self.chat_id, content or "")

        self.modal = None

        async def open_modal(modal):
            self.modal = modal

        return SimpleNamespace(
            channel_id=int(self.chat_id), channel=SimpleNamespace(id=int(self.chat_id), parent_id=None), guild_id=1,
            message=SimpleNamespace(id=int(message.id), content=message.shown),
            user=SimpleNamespace(id=int(self.user_id), bot=False, display_name=PERSON),
            response=SimpleNamespace(edit_message=AsyncMock(side_effect=edit), send_message=AsyncMock(side_effect=respond),
                                     send_modal=AsyncMock(side_effect=open_modal), defer=AsyncMock()),
            followup=SimpleNamespace(send=AsyncMock(side_effect=respond)),
            edit_original_response=AsyncMock(side_effect=edit),
        )

    async def tap(self, message: Sent, label: str) -> None:
        from plugins.platforms.discord.adapter_oma_alert import oma_alert_button_class

        custom_id = message.action_id(label)
        button = oma_alert_button_class(self.discord)
        item = next(child for child in self.views[message.id].children if child.custom_id == custom_id)
        interaction = self._interaction(message)
        restored = await button.from_custom_id(interaction, item.item, button.__discord_ui_compiled_template__.fullmatch(custom_id))
        await restored.callback(interaction)

    async def comment(self, message: Sent, text: str) -> None:
        await self.tap(message, _comment_label(message))
        assert self.modal is not None, "the comment button opened no form"
        self.modal.comment._value = text
        await self.modal.on_submit(self._interaction(message))


# ------------------------------------------------------------------ Slack

class SlackChannel(FakeChannel):
    name = "slack"
    chat_id = "C0123ALERTS"
    user_id = "U0123ANA"
    team_id = "T0123TEAM"
    has_buttons = True

    def __init__(self) -> None:
        super().__init__()
        from plugins.platforms.slack.adapter import SlackAdapter

        self.adapter = SlackAdapter(PlatformConfig(enabled=True, token="xoxb-fake"))
        client = MagicMock()
        client.chat_postMessage = AsyncMock(side_effect=self._post)
        client.chat_update = AsyncMock(side_effect=self._update)
        client.chat_postEphemeral = AsyncMock(side_effect=lambda channel, user, text, **_kw: self.record(channel, text))
        client.views_open = AsyncMock(side_effect=self._open_view)
        client.files_upload_v2 = AsyncMock(return_value={"ok": True})
        self.client, self.view = client, None
        self.adapter._app = MagicMock(client=client)
        self.adapter._team_clients = {self.team_id: client}
        self.adapter._bot_user_id = "U0BOT"

    def destination(self) -> dict:
        return {**super().destination(), "scope_id": self.team_id}

    async def _post(self, channel, text="", blocks=None, **_kwargs):
        body, buttons = html.unescape(text), []  # mrkdwn escapes &, < and >; the person reads them plain
        for block in blocks or ():
            if block.get("type") == "section":
                body = html.unescape(block["text"]["text"])
            if block.get("type") == "actions":
                buttons = [(element["text"]["text"], element["action_id"]) for element in block["elements"]]
        sent = self.record(channel, body, buttons)
        self._blocks = getattr(self, "_blocks", {})
        self._blocks[sent.id] = blocks or []
        return {"ok": True, "ts": f"{sent.id}.000100", "channel": channel}

    async def _update(self, channel, ts, text="", blocks=None, **_kwargs):
        message = self.find(ts.split(".")[0])
        message.edits.append(html.unescape(text))
        message.buttons = [button for block in blocks or () if block.get("type") == "actions"
                           for button in ((element["text"]["text"], element["action_id"]) for element in block["elements"])]

    async def _open_view(self, trigger_id, view):
        self.view = view

    def _body(self, message: Sent) -> dict:
        return {"team": {"id": self.team_id}, "channel": {"id": self.chat_id}, "trigger_id": "trigger",
                "user": {"id": self.user_id, "name": PERSON},
                "message": {"ts": f"{message.id}.000100", "blocks": self._blocks.get(message.id, [])}}

    async def tap(self, message: Sent, label: str) -> None:
        action_id = message.action_id(label)
        element = next(element for block in self._blocks[message.id] if block.get("type") == "actions"
                       for element in block["elements"] if element["action_id"] == action_id)
        await self.adapter._handle_oma_alert_action(AsyncMock(), self._body(message),
                                                    {"action_id": action_id, "value": element.get("value", "")})

    async def comment(self, message: Sent, text: str) -> None:
        await self.tap(message, _comment_label(message))
        assert self.view is not None, "the comment button opened no form"
        view = {**self.view, "state": {"values": {"oma_alert_comment_block": {"oma_alert_comment_value": {"value": text}}}}}
        await self.adapter._handle_oma_alert_comment(AsyncMock(), self._body(message), view)


# ------------------------------------------------------------------ WhatsApp Cloud API

class WhatsAppCloudChannel(FakeChannel):
    name = "whatsapp_cloud"
    chat_id = "15550001111"
    user_id = "15550001111"
    chat_type = "dm"
    has_buttons = True

    def __init__(self) -> None:
        super().__init__()
        from plugins.platforms.whatsapp_cloud.adapter import WhatsAppCloudAdapter

        self.adapter = WhatsAppCloudAdapter(PlatformConfig(enabled=True, extra={
            "phone_number_id": "1000", "access_token": "fake", "app_secret": "fake", "verify_token": "fake"}))
        self.adapter._http_client = SimpleNamespace(post=AsyncMock(side_effect=self._post))
        self.adapter._is_dm_allowed = lambda sender: sender == self.user_id

    async def _post(self, url, headers=None, json=None, **_kwargs):
        payload = json or {}
        kind = payload.get("type")
        if kind == "interactive":
            block = payload["interactive"]
            buttons = [(button["reply"]["title"], button["reply"]["id"]) for button in block["action"]["buttons"]]
            sent = self.record(payload["to"], block["body"]["text"], buttons)
        elif kind == "image":
            sent = self.record(payload["to"], payload["image"].get("caption", ""), image=payload["image"].get("link", "upload"))
        else:
            sent = self.record(payload["to"], (payload.get("text") or {}).get("body", ""))
        return SimpleNamespace(status_code=200, json=lambda: {"messages": [{"id": sent.id}]},
                               text="", headers={})

    def record(self, chat, text, buttons=(), *, image="", message_id=None):
        message_id = message_id or f"wamid.{next(self._ids)}"
        return super().record(chat, text, buttons, image=image, message_id=message_id)

    async def tap(self, message: Sent, label: str) -> None:
        raw = {"from": self.user_id, "id": f"wamid.in{next(self._ids)}", "type": "interactive",
               "context": {"id": message.id},
               "interactive": {"type": "button_reply", "button_reply": {"id": message.action_id(label), "title": label}}}
        assert await self.adapter._dispatch_interactive_reply(raw, {self.user_id: PERSON})

    async def comment(self, message: Sent, text: str) -> None:
        await self.tap(message, _comment_label(message))
        await self.write(text, reply_to=message)


# ------------------------------------------------------------------ Google Chat

class GoogleChatChannel(FakeChannel):
    name = "google_chat"
    chat_id = "spaces/AAAALERTS"
    user_id = "users/1234567890"

    def __init__(self) -> None:
        super().__init__()
        from plugins.platforms.google_chat.adapter import GoogleChatAdapter

        self.adapter = GoogleChatAdapter(PlatformConfig(enabled=True, extra={
            "project_id": "fake", "subscription_name": "projects/fake/subscriptions/fake"}))
        self.adapter._create_message = AsyncMock(side_effect=self._create)

    async def _create(self, chat_id, body):
        text = body.get("text", "")
        sent = self.record(chat_id, text)
        sent.id = f"{chat_id}/messages/{sent.id}"
        return SendResult(success=True, message_id=sent.id)


# ------------------------------------------------------------------ Signal

class SignalChannel(FakeChannel):
    name = "signal"
    chat_id = "+15550002222"
    user_id = "+15550002222"
    chat_type = "dm"

    def __init__(self) -> None:
        super().__init__()
        from plugins.platforms.signal.adapter import SignalAdapter

        self.adapter = SignalAdapter(PlatformConfig(enabled=True, extra={
            "http_url": "http://127.0.0.1:9", "account": "+15550009999"}))
        self.adapter._rpc = AsyncMock(side_effect=self._rpc)
        self._clock = itertools.count(1_760_000_000_000)

    async def _rpc(self, method, params, *_args, **_kwargs):
        if method != "send":
            return {}
        timestamp = next(self._clock)
        recipient = (params.get("recipient") or [params.get("groupId", "")])[0]
        self.record(recipient, params.get("message", ""), message_id=str(timestamp))
        return {"timestamp": timestamp}


# ------------------------------------------------------------------ WhatsApp (linked-device bridge)

class WhatsAppChannel(FakeChannel):
    name = "whatsapp"
    chat_id = "15550003333@s.whatsapp.net"
    user_id = "15550003333@s.whatsapp.net"
    chat_type = "dm"

    def __init__(self) -> None:
        super().__init__()
        from plugins.platforms.whatsapp.adapter import WhatsAppAdapter

        self.adapter = WhatsAppAdapter(PlatformConfig(enabled=True))
        self.adapter._running, self.adapter._http_session = True, object()
        self.adapter._post_bridge_message = AsyncMock(side_effect=self._bridge)

    async def _bridge(self, path, payload, *, timeout):
        sent = self.record(payload.get("chatId", ""), payload.get("message", "") or payload.get("caption", ""),
                           image=payload.get("imageUrl", "") or payload.get("filePath", ""))
        sent.id = f"3EB0{sent.id}"
        return SendResult(success=True, message_id=sent.id, raw_response={"messageId": sent.id})


def _comment_label(message: Sent) -> str:
    labels = [label for label, data in message.buttons if "comment" in data]
    assert labels, f"no comment button; buttons are {[label for label, _ in message.buttons]}"
    return labels[0]


CHANNELS = {
    "telegram": TelegramChannel, "discord": DiscordChannel, "slack": SlackChannel,
    "whatsapp_cloud": WhatsAppCloudChannel, "google_chat": GoogleChatChannel, "signal": SignalChannel,
    "whatsapp": WhatsAppChannel,
}


def configure(home, channels: list[FakeChannel], console_url: str) -> None:
    """Send OMA alerts to each channel's chat."""
    from hermes_cli.config import atomic_config_replace

    atomic_config_replace(home / "config.yaml", {"gateway": {"oma_notifications": {
        "console_url": console_url, "destinations": [channel.destination() for channel in channels],
    }}})


def describe(channel: FakeChannel) -> str:
    """The chat as text, for assertion messages."""
    return json.dumps([[m.id, m.text[:80], [label for label, _ in m.buttons], m.edits] for m in channel.sent], indent=1)
