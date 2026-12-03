"""Discord rendering for OMA alerts (``gateway.oma_alert_actions``).

The buttons are ``DynamicItem``s matched on ``oma:<action>:<code>``, so an alert keeps working after a
gateway restart. A comment button opens a modal whose text the alert's kind decides: a Kanban comment,
requested plan changes, or the answer to a Console question. Anyone in a configured
alert channel may act; the gateway checks the channel, not the clicker.
"""
from __future__ import annotations

import logging
from typing import Any, Optional

from gateway.platforms.base import SendResult

logger = logging.getLogger(__name__)

_CONTENT_LIMIT = 2000
_button_class: Any = None


def _channel_ids(interaction) -> tuple[str, str]:
    """``(chat_id, thread_id)``: a thread reports its parent as the chat, like inbound messages do."""
    channel = getattr(interaction, "channel", None)
    channel_id = str(getattr(interaction, "channel_id", "") or "")
    parent_id = getattr(channel, "parent_id", None)
    return (str(parent_id), channel_id) if parent_id else (channel_id, "")


def oma_alert_button_class(discord) -> Any:
    """Build (once) the ``DynamicItem`` button class; discord.py may be installed after import."""
    global _button_class
    if _button_class is not None:
        return _button_class
    from gateway.oma_alert_actions import ACTION_PATTERN, act, comment_label, comment_title

    styles = {"primary": discord.ButtonStyle.green, "danger": discord.ButtonStyle.red}

    class OmaAlertButton(discord.ui.DynamicItem[discord.ui.Button],
                         template=rf"oma:(?P<action>{ACTION_PATTERN}):(?P<code>[0-9a-f]{{8}})"):
        def __init__(self, action: str, code: str, label: str = "", style: str = ""):
            super().__init__(discord.ui.Button(
                label=(label or action.title())[:80], style=styles.get(style, discord.ButtonStyle.secondary),
                custom_id=f"oma:{action}:{code}"))
            self.action, self.code = action, code

        @classmethod
        async def from_custom_id(cls, interaction, item, match):
            return cls(match["action"], match["code"], label=getattr(item, "label", "") or "")

        async def callback(self, interaction) -> None:
            chat_id, thread_id = _channel_ids(interaction)
            name = getattr(interaction.user, "display_name", None) or str(getattr(interaction.user, "id", ""))
            if self.action == "comment":
                await interaction.response.send_modal(
                    _comment_modal(self.code, await comment_label(self.code), await comment_title(self.code)))
                return
            result = await act("discord", chat_id, name, self.action, self.code, thread_id=thread_id)
            if not (result.ok or result.final):
                await interaction.response.send_message(result.message, ephemeral=True)
                return
            content = getattr(interaction.message, "content", "") or ""
            addition = f"\n\n— {result.message}"
            content = content[: _CONTENT_LIMIT - len(addition)] + addition
            await interaction.response.edit_message(content=content, view=None)

    def _comment_modal(code: str, label: str, title: str):
        class OmaCommentModal(discord.ui.Modal, title=title[:45]):
            comment = discord.ui.TextInput(label=label[:45] or "Your reply", style=discord.TextStyle.paragraph,
                                           max_length=3000, custom_id="oma_alert_comment")

            async def on_submit(self, interaction) -> None:
                chat_id, thread_id = _channel_ids(interaction)
                name = getattr(interaction.user, "display_name", None) or str(getattr(interaction.user, "id", ""))
                text = str(self.comment.value or "")
                result = await act("discord", chat_id, name, "comment", code, text, thread_id=thread_id)
                if not result.ok:
                    await interaction.response.send_message(result.message, ephemeral=True)
                    return
                quoted = "\n".join("> " + line for line in text.splitlines())
                await interaction.response.send_message(f"{result.message}\n{quoted}"[:_CONTENT_LIMIT])

        return OmaCommentModal()

    _button_class = OmaAlertButton
    return _button_class


class DiscordOmaAlertMixin:
    """``send_oma_alert``: alert text plus the persistent buttons above."""

    _send_prompt: Any

    def _register_oma_alert_items(self, client) -> None:
        from plugins.platforms.discord.adapter import discord
        try:
            client.add_dynamic_items(oma_alert_button_class(discord))
        except Exception:
            logger.warning("[Discord] OMA alert buttons are unavailable", exc_info=True)

    async def send_oma_alert(self, chat_id: str, alert: Any, metadata: Optional[dict] = None) -> SendResult:
        from plugins.platforms.discord.adapter import discord
        button = oma_alert_button_class(discord)
        content = discord.utils.escape_markdown(alert.button_text)
        content = content if len(content) <= _CONTENT_LIMIT else content[: _CONTENT_LIMIT - 1] + "…"

        def _build(_channel):
            view = discord.ui.View(timeout=None)
            for item in alert.buttons:
                view.add_item(button(item.action, item.code, label=item.label, style=item.style))
            return {"content": content, "view": view}, None

        return await self._send_prompt(chat_id, metadata, _build, fail_log="send_oma_alert")
