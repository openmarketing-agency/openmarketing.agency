"""Discord rendering for OMA alerts (``gateway.oma_alert_actions``).

Persistent buttons survive gateway restarts. Configured destinations use ``oma:<action>:<code>``.
Personal alerts append ``:personal`` to bind actions to the recipient and message. Earlier
publication approvals use ``:dm`` and retain their original authorization.
Comment buttons open a modal for task comments, plan changes, or Console answers.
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


def _private_actor(discord, interaction) -> tuple[str, str] | None:
    """Read native one-to-one DM and user IDs, including Discord's partial DM payload."""
    channel = getattr(interaction, "channel", None)
    user = getattr(interaction, "user", None)
    user_id = getattr(user, "id", None)
    chat_id, thread_id = _channel_ids(interaction)
    if (getattr(interaction, "guild_id", None) is not None or thread_id or not chat_id
            or not isinstance(channel, discord.DMChannel) or str(channel.id) != chat_id
            or getattr(user, "bot", True) or type(user_id) is not int or user_id <= 0
            or (channel.recipient is not None and channel.recipient.id != user_id)):
        return None
    return chat_id, str(user_id)


def oma_alert_button_class(discord) -> Any:
    """Build (once) the ``DynamicItem`` button class; discord.py may be installed after import."""
    global _button_class
    if _button_class is not None:
        return _button_class
    from gateway.oma_alert_actions import (
        ACTION_PATTERN, act, act_on_personal_alert, approve_discord_dm, comment_label, comment_title,
    )

    styles = {"primary": discord.ButtonStyle.green, "danger": discord.ButtonStyle.red}
    no_mentions = discord.AllowedMentions.none()
    private_chat = "Open this alert in your private OMA bot chat."

    class OmaAlertButton(discord.ui.DynamicItem[discord.ui.Button], template=(
        rf"oma:(?P<action>{ACTION_PATTERN}):(?P<code>[0-9a-f]{{8}})(?P<delivery>:dm|:personal)?"
    )):
        def __init__(self, action: str, code: str, label: str = "", style: str = "", *, delivery: str = ""):
            super().__init__(discord.ui.Button(
                label=(label or action.title())[:80], style=styles.get(style, discord.ButtonStyle.secondary),
                custom_id=f"oma:{action}:{code}{delivery}"))
            self.action, self.code, self.delivery = action, code, delivery

        @classmethod
        async def from_custom_id(cls, interaction, item, match):
            return cls(match["action"], match["code"], label=getattr(item, "label", "") or "",
                       delivery=match["delivery"] or "")

        async def callback(self, interaction) -> None:
            chat_id, thread_id = _channel_ids(interaction)
            name = getattr(interaction.user, "display_name", None) or str(getattr(interaction.user, "id", ""))
            if self.delivery:
                actor = _private_actor(discord, interaction)
                message = getattr(interaction, "message", None)
                message_id = getattr(message, "id", None)
                if (actor is None or type(message_id) is not int or message_id <= 0
                        or (self.delivery == ":dm" and self.action != "approve")):
                    await interaction.response.send_message(private_chat, ephemeral=True)
                    return
                if self.action == "comment":
                    await interaction.response.send_modal(_comment_modal(
                        self.code, "Your reply", "Reply to OMA", private_actor=actor, original_message=message,
                    ))
                    return

                # A database or Console action can outlast Discord's acknowledgement window.
                await interaction.response.defer()
                if self.delivery == ":dm":
                    result = await approve_discord_dm(*actor, str(message_id), name, self.code)
                else:
                    result = await act_on_personal_alert(
                        "discord", *actor, str(message_id), name, self.action, self.code,
                    )
                reply, edit = interaction.followup.send, interaction.edit_original_response
            elif self.action == "comment":
                await interaction.response.send_modal(
                    _comment_modal(self.code, await comment_label(self.code), await comment_title(self.code)))
                return
            else:
                result = await act("discord", chat_id, name, self.action, self.code, thread_id=thread_id)
                reply, edit = interaction.response.send_message, interaction.response.edit_message
            if not result.final:
                await reply(result.message, ephemeral=True, allowed_mentions=no_mentions)
                return
            content = getattr(interaction.message, "content", "") or ""
            addition = f"\n\n— {result.message}"
            content = content[: _CONTENT_LIMIT - len(addition)] + addition
            await edit(content=content, view=None, allowed_mentions=no_mentions)

    def _comment_modal(code: str, label: str, title: str, *,
                       private_actor: tuple[str, str] | None = None, original_message=None):
        class OmaCommentModal(discord.ui.Modal, title=title[:45]):
            def __init__(self):
                super().__init__(timeout=300)
                self.comment = discord.ui.TextInput(
                    style=discord.TextStyle.paragraph, max_length=3000, custom_id="oma_alert_comment",
                )
                self.add_item(discord.ui.Label(text=label[:45] or "Your reply", component=self.comment))

            async def on_submit(self, interaction) -> None:
                name = getattr(interaction.user, "display_name", None) or str(getattr(interaction.user, "id", ""))
                text = str(self.comment.value or "")
                if private_actor is not None:
                    actor = _private_actor(discord, interaction)
                    # Discord may omit the source message on submit. The button supplies it.
                    submitted_message = getattr(interaction, "message", None)
                    if (actor != private_actor or
                            (submitted_message is not None and submitted_message.id != original_message.id)):
                        await interaction.response.send_message(private_chat, ephemeral=True)
                        return
                    await interaction.response.defer(ephemeral=True, thinking=True)
                    result = await act_on_personal_alert(
                        "discord", *actor, str(original_message.id), name, "comment", code, text,
                    )
                    await interaction.edit_original_response(content=result.message, allowed_mentions=no_mentions)
                    if result.final:
                        try:
                            await original_message.edit(view=None, allowed_mentions=no_mentions)
                        except discord.HTTPException:
                            logger.debug("[Discord] Could not retire OMA alert controls", exc_info=True)
                    return

                chat_id, thread_id = _channel_ids(interaction)
                result = await act("discord", chat_id, name, "comment", code, text, thread_id=thread_id)
                if not result.ok:
                    await interaction.response.send_message(
                        result.message, ephemeral=True, allowed_mentions=no_mentions,
                    )
                    return
                quoted = "\n".join("> " + line for line in text.splitlines())
                await interaction.response.send_message(
                    f"{result.message}\n{quoted}"[:_CONTENT_LIMIT], allowed_mentions=no_mentions,
                )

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
        from gateway.oma_alert_actions import PERSONAL_ALERT_KINDS
        from plugins.platforms.discord.adapter import discord

        button = oma_alert_button_class(discord)
        content = discord.utils.escape_markdown(alert.button_text)
        content = content if len(content) <= _CONTENT_LIMIT else content[: _CONTENT_LIMIT - 1] + "…"
        route = metadata or {}
        personal = route.get("oma_personal_alert") is True
        legacy_dm = route.get("oma_discord_dm_approval") is True
        delivery = ":personal" if personal else ":dm" if legacy_dm else ""
        recipient_id = route.get("user_id")

        def _build(channel):
            if delivery and (not isinstance(channel, discord.DMChannel) or str(channel.id) != chat_id
                             or not recipient_id or str(getattr(channel.recipient, "id", "")) != recipient_id
                             or alert.kind not in (PERSONAL_ALERT_KINDS if personal else {"approval"})):
                raise ValueError("OMA alert requires the verified Discord DM")
            view = discord.ui.View(timeout=None)
            for item in alert.buttons:
                view.add_item(button(item.action, item.code, label=item.label, style=item.style, delivery=delivery))
            return {"content": content, "view": view, "allowed_mentions": discord.AllowedMentions.none()}, None

        return await self._send_prompt(chat_id, metadata, _build, fail_log="send_oma_alert")
