"""Slack reply buttons (``gateway.reply_buttons``): the labels a reply ends with, as buttons right under it.

The buttons come in a small message of their own, posted in the reply's thread just after it, so Slack shows them
under the reply. Putting them on the reply itself would mean sending its text again as blocks (3000 characters a
section): a long, split or streamed reply would look different, and a streamed one returns no text to send again.

Each button carries its full label, so a tap works however much later, across restarts: the buttons give way to
"— <label>", and the label becomes the tapper's next message, built like a message typed beside the buttons.
"""
from __future__ import annotations

import logging
import re
from typing import Any, Optional

from gateway import reply_buttons
from gateway.platforms.base import SendResult
from gateway.platforms.event import MessageEvent

logger = logging.getLogger("plugins.platforms.slack.adapter")

ACTION_PREFIX = "hermes_reply_button_"
_ACTION = re.compile(rf"^{ACTION_PREFIX}\d+$")
_BUTTON_TEXT_MAX = 75  # Slack's cap on button text; reply_buttons.MAX_LABEL is under it
_TAPS_MAX = 1000


def _escape(text: str) -> str:
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def _sent_message(result: SendResult) -> Optional[dict]:
    """The message Slack returned for the reply's last post; None when the send returned none (a sealed stream,
    an upload)."""
    raw = result.raw_response
    data = raw if isinstance(raw, dict) else getattr(raw, "data", None)
    message = data.get("message") if isinstance(data, dict) else None
    return message if isinstance(message, dict) else None


def _slash_user() -> Optional[str]:
    """The person whose slash command this turn answers in private, if any."""
    from plugins.platforms.slack.adapter import _slash_user_id
    return _slash_user_id.get()


class SlackReplyButtonsMixin:
    """``attach_reply_buttons``: the capability the gateway detects to show reply buttons here."""

    _app: Any

    def _register_reply_button_handlers(self, app) -> None:
        app.action(_ACTION)(self._handle_reply_button_action)

    async def attach_reply_buttons(self, chat_id: str, result: SendResult, labels: list[str],
                                   metadata: Optional[dict[str, Any]] = None) -> None:
        """Post ``labels`` as buttons right after the sent reply ``result``, in its thread and workspace. Raises
        when they can't be shown, so the base sends them as a line."""
        channel = await self._dm_target(chat_id, metadata)
        client = self._client_for(channel, metadata)
        text = _escape(reply_buttons.as_text(labels))
        if not result.message_id:
            user_id = _slash_user()
            if not user_id:
                raise RuntimeError("the reply left no Slack message to put buttons after")
            # A slash command's reply is private, so its options are too: a line only that person sees. The base's
            # line would go to the whole channel.
            try:
                await client.chat_postEphemeral(channel=channel, user=user_id, text=text)
            except Exception:
                logger.warning("[Slack] Could not send a private reply's options", exc_info=True)
            return
        sent = _sent_message(result)
        # The thread the reply landed in. A sealed stream returns no message: it ran in the metadata's thread.
        thread_ts = sent.get("thread_ts") if sent is not None else self._resolve_thread_ts(None, metadata)
        buttons = [self._button(label[:_BUTTON_TEXT_MAX], f"{ACTION_PREFIX}{index}", label, emoji=True)
                   for index, label in enumerate(labels)]
        await client.chat_postMessage(channel=channel, text=text, thread_ts=thread_ts,
                                      blocks=[{"type": "actions", "elements": buttons}])

    async def _handle_reply_button_action(self, ack, body, action) -> None:
        """A tap on a reply button: the buttons give way to "— <label>", and the label is the tapper's next
        message. The message path's channel gates apply, as for a slash command."""
        started = await self._begin_interaction(ack, body, action, "reply button")
        if started is None:
            return
        team_id, _action_id, label, message, msg_ts, channel_id, _name, user_id = started
        if not (label and msg_ts and channel_id and user_id) or self._slash_channel_gated(channel_id):
            return
        taps = self._lazy_attr("_reply_button_taps", dict)
        tapped = self._workspace_message_marker(team_id, msg_ts)
        if tapped in taps:  # a double click, or a second tap before the buttons were replaced
            return
        taps[tapped] = True
        self._trim_oldest_dict_entries(taps, _TAPS_MAX)
        used = f"— {label}"
        try:
            await self._get_client(channel_id, team_id=team_id or None).chat_update(
                channel=channel_id, ts=msg_ts, text=_escape(used),
                blocks=[{"type": "context", "elements": [{"type": "plain_text", "text": used, "emoji": True}]}])
        except Exception:  # the tap still counts; another tap on the stale buttons is refused above
            logger.warning("[Slack] Could not mark reply buttons used", exc_info=True)
        await self.handle_message(await self._reply_button_event(
            message, label, channel_id, team_id, user_id, action.get("action_ts")))

    async def _reply_button_event(self, message: dict, label: str, channel_id: str, team_id: str, user_id: str,
                                  tap_id: Optional[str]) -> MessageEvent:
        """``label`` from the tapper, built by the inbound builder as a message typed beside the buttons: the same
        session, channel prompt and skills."""
        ts = str(message["ts"])
        name = await self._resolve_channel_name(channel_id, team_id=team_id)
        # A tap carries no channel type; conversations.info names a group DM "mpdm-...".
        channel_type = "im" if channel_id.startswith("D") else "mpim" if name.startswith("mpdm-") else "channel"
        is_dm = channel_type != "channel"
        typed = {"type": "message", "channel": channel_id, "channel_type": channel_type, "user": user_id, "ts": ts,
                 "thread_ts": message.get("thread_ts")}
        like = await self._build_message_event(
            typed, text=label, original_text=label, command_probe_text=label, is_command_text=False,
            channel_id=channel_id, team_id=team_id, ts=ts, user_id=user_id,
            thread_ts=self._session_thread_ts(typed, ts, is_dm, {}), is_dm=is_dm, media_urls=[], media_types=[],
            media_text_inlined=[], channel_context=None, reply_expected=True)
        return self.reply_button_event(like.source, label, tapped_message_id=ts, tapped_text=message.get("text"),
                                       tap_id=tap_id, like=like)
