"""Reply buttons on Discord (``gateway.reply_buttons``): the agent's labels as buttons on the last message of its
reply, and a tap as the tapper's next message.

A button's ``custom_id`` is ``rb:<label>``: it carries the whole label, so the ``DynamicItem`` that every new client
registers answers a tap however much later it comes, after a gateway restart too.
"""
from __future__ import annotations

import logging
from typing import Any, Callable, Optional

from gateway.platforms.base import SendResult

logger = logging.getLogger(__name__)

_PREFIX = "rb:"


def reply_button_class(discord, adapter) -> Any:
    """The ``DynamicItem`` button for *adapter*'s reply buttons; a tap on one goes to *adapter*. It matches every
    ``rb:`` id, so a malformed one is still acknowledged."""
    from plugins.platforms.discord.adapter import _DISCORD_BUTTON_LABEL_LIMIT, _truncate_discord_component_text

    class ReplyButton(discord.ui.DynamicItem[discord.ui.Button], template=rf"{_PREFIX}(?P<label>[\s\S]*)"):
        def __init__(self, label: str) -> None:
            super().__init__(discord.ui.Button(
                label=_truncate_discord_component_text(label, _DISCORD_BUTTON_LABEL_LIMIT),
                style=discord.ButtonStyle.secondary, custom_id=f"{_PREFIX}{label}"))
            self.reply_label = label

        @classmethod
        async def from_custom_id(cls, interaction, item, match):
            return cls(match["label"])

        async def callback(self, interaction) -> None:
            await adapter._handle_reply_button_tap(interaction, self.reply_label)

    return ReplyButton


class DiscordReplyButtonsMixin:
    """``attach_reply_buttons`` and the taps on those buttons."""

    MAX_MESSAGE_LENGTH: int
    _client: Any
    _reply_button_cls: Any = None
    _resolve_channel: Callable[..., Any]
    _current_gate_sets: Callable[[], tuple[set, set]]
    _component_live_auth: Callable[[Any], Optional[bool]]
    _build_slash_event: Callable[..., Any]

    def _reply_button_class(self) -> Any:
        if self._reply_button_cls is None:
            from plugins.platforms.discord.adapter import discord
            self._reply_button_cls = reply_button_class(discord, self)
        return self._reply_button_cls

    def _register_reply_button_items(self, client) -> None:
        """Taps on buttons sent before this client existed (a restart, a reconnect) still reach this adapter."""
        try:
            client.add_dynamic_items(self._reply_button_class())
        except Exception:
            logger.warning("[Discord] Reply buttons are unavailable", exc_info=True)

    async def attach_reply_buttons(self, chat_id: str, result: SendResult, labels: list[str],
                                   metadata: Optional[dict[str, Any]] = None) -> None:
        """Show ``labels`` as buttons on the last message of a sent reply (see ``gateway.reply_buttons``): the edit
        sends only the buttons, so the message keeps its text and files. *metadata* is the reply's (its thread)."""
        from plugins.platforms.discord.adapter import _prompt_target_id, discord

        raw = result.raw_response if isinstance(result.raw_response, dict) else {}
        message_id = (raw.get("message_ids") or [result.message_id])[-1]
        if not message_id or not self._client:
            raise RuntimeError("no sent message to put the reply buttons on")
        # A forum reply went out as a new post: its thread holds the message.
        channel = await self._resolve_channel(raw.get("thread_id") or _prompt_target_id(chat_id, metadata))
        button = self._reply_button_class()
        view = discord.ui.View(timeout=None)
        for label in labels:
            view.add_item(button(label))
        await channel.get_partial_message(int(message_id)).edit(view=view)

    async def _handle_reply_button_tap(self, interaction, label: str) -> None:
        """A tap on a reply button: its label becomes the tapper's next message, as a reply to the tapped message,
        which keeps its text with "— <label>" in place of its buttons. Clicks are gated as on the other buttons."""
        from plugins.platforms.discord.adapter import _unauthorized, discord
        from plugins.platforms.discord.adapter_component_auth import _component_check_auth

        message = getattr(interaction, "message", None)
        if message is None or not label.strip():
            await interaction.response.defer()  # not a button this adapter made: nothing to send
            return
        users, roles = self._current_gate_sets()
        if not _component_check_auth(interaction, users, roles, live_auth=self._component_live_auth):
            await interaction.response.send_message(_unauthorized(), ephemeral=True)
            return
        # Built as a slash command's turn: same chat, thread, session, channel prompt and skills as a typed message.
        like = self._build_slash_event(interaction, label)
        text = message.content or ""
        marked = f"{text}\n\n— {label}" if text else f"— {label}"
        try:
            if len(marked) <= self.MAX_MESSAGE_LENGTH:
                await interaction.response.edit_message(
                    content=marked, view=None, allowed_mentions=discord.AllowedMentions.none())
            else:  # no room for the line: the buttons go and the text stays whole
                await interaction.response.edit_message(view=None)
        except Exception as exc:  # the tap still counts, as a slash command does when Discord's ack fails
            logger.warning("[%s] Could not mark the reply buttons on %s as used: %s", self.name, message.id, exc)
        await self.handle_message(self.reply_button_event(
            like.source, label, tapped_message_id=str(message.id), tapped_text=text,
            tap_id=str(interaction.id), like=like))
