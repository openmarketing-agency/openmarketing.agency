"""Reply buttons (``gateway.reply_buttons``) on Feishu: a small card of buttons right after the agent's reply.

Feishu cannot add buttons to a sent text or post message, so ``attach_reply_buttons`` sends a card that holds only
the buttons, in the reply's chat and thread. Each button's value holds all a tap needs (``{"rb": label, "chat": ...,
"reply": ..., "thread": ...}``), so a tap still works after a gateway restart. A tap passes the admission a typed
message gets in that chat; then the card shows "— <label>" in place of its buttons, and the label reaches the agent
as the tapper's next message, a reply to the agent's message.
"""

from __future__ import annotations

import json
import logging
from typing import Any, Optional

from gateway import reply_buttons
from gateway.platforms.base import SendResult
from gateway.platforms.event import MessageEvent

logger = logging.getLogger(__name__)

REPLY_BUTTON_KEY = "rb"  # the card-action value key that routes a tap here (``_CARD_ACTION_ROUTES``)


def _shared_card(elements: list[dict[str, Any]]) -> dict[str, Any]:
    """A card that changes for everyone in the chat: an update reaches every member only when the sent card and
    the update both declare ``update_multi``."""
    return {"config": {"wide_screen_mode": True, "update_multi": True}, "elements": elements}


def _settled_card(label: str) -> dict[str, Any]:
    """The card after a tap: "— <label>" in place of its buttons."""
    return _shared_card([{"tag": "div", "text": {"tag": "plain_text", "content": f"— {label}"}}])


class FeishuReplyButtonsMixin:
    """``attach_reply_buttons`` and its tap handler for ``FeishuAdapter`` (needs its send, card and
    synthetic-event helpers)."""

    async def attach_reply_buttons(self, chat_id: str, result: SendResult, labels: list[str],
                                   metadata: Optional[dict[str, Any]] = None) -> None:
        """Send ``labels`` as a card of buttons after the sent reply ``result``, in its chat and thread
        (*metadata*). Raises when the card is not sent, so the labels go out as a plain line instead."""
        if not self._client:
            raise RuntimeError("Feishu is not connected")
        card = self._reply_buttons_card(
            labels, chat_id=chat_id, reply_id=result.message_id, thread_id=(metadata or {}).get("thread_id"))
        response = await self._feishu_send_with_retry(
            chat_id=chat_id, msg_type="interactive", payload=json.dumps(card, ensure_ascii=False), reply_to=None,
            metadata=metadata)
        sent = self._finalize_send_result(response, "reply buttons not sent")
        if not sent.success:
            raise RuntimeError(sent.error or "reply buttons not sent")

    @staticmethod
    def _reply_buttons_card(labels: list[str], *, chat_id: str, reply_id: Optional[str],
                            thread_id: Optional[str]) -> dict[str, Any]:
        """Only the buttons, no header or text. Each value names where its card is: the chat (a tap from another
        chat, on a forwarded copy, is dropped), the agent's reply (the message a tap answers) and the thread."""
        from plugins.platforms.feishu.adapter import _card_button

        where = {key: str(value) for key, value in (("chat", chat_id), ("reply", reply_id), ("thread", thread_id))
                 if value}
        buttons = [_card_button(label, "default", {REPLY_BUTTON_KEY: label, **where}) for label in labels]
        return _shared_card([{"tag": "action", "actions": buttons}])

    def _handle_reply_button_card_action(self, *, event: Any, action_value: dict[str, Any], loop: Any) -> Any:
        """A tap on a reply button: acknowledged at once, card unchanged, and handled on the adapter loop. A value
        that is not a reply button of this chat (malformed, or a copy forwarded to another chat) is only
        acknowledged."""
        label = action_value.get(REPLY_BUTTON_KEY)
        context = getattr(event, "context", None)
        chat_id = str(getattr(context, "open_chat_id", "") or "")
        card_id = str(getattr(context, "open_message_id", "") or "")
        if not (isinstance(label, str) and label.strip() and len(label) <= reply_buttons.MAX_LABEL):
            logger.debug("[Feishu] Ignoring a reply button tap with a malformed label")
        elif not (chat_id and card_id and getattr(getattr(event, "operator", None), "open_id", None)):
            logger.debug("[Feishu] Ignoring a reply button tap without its chat, card or tapper")
        elif str(action_value.get("chat") or "") != chat_id:
            logger.debug("[Feishu] Ignoring a reply button tap outside the chat it was sent to (%s)", chat_id)
        else:
            self._submit_on_loop(loop, self._reply_button_tapped(
                event, label, chat_id=chat_id, card_id=card_id, value=action_value))
        return self._card_response()

    async def _reply_button_tapped(self, event: Any, label: str, *, chat_id: str, card_id: str,
                                   value: dict[str, Any]) -> None:
        """Admit the tapper as a typed message in this chat is admitted, mark the buttons used, then give the agent
        the label as the tapper's next message, in the session a message from them in this chat and thread has."""
        token = str(getattr(event, "token", "") or "")
        if token and self._is_card_action_duplicate(token):
            logger.debug("[Feishu] Dropping a repeated reply button tap: %s", token)
            return
        sender_id = self._card_operator_id(getattr(event, "operator", None))
        chat_type = await self._synthetic_chat_type(chat_id)
        if (reject := self._admit_synthetic(sender_id, chat_id=chat_id, chat_type=chat_type)) is not None:
            logger.debug("[Feishu] Dropping a reply button tap from %s in %s: %s", sender_id.open_id, chat_id, reject)
            return
        try:  # the buttons are a convenience: a card Feishu no longer updates still lets the tap through
            response = await self._patch_card(card_id, _settled_card(label))
            if not self._response_succeeded(response):
                logger.debug("[Feishu] Marking reply buttons %s used was rejected: code=%s",
                             card_id, getattr(response, "code", None))
        except Exception:
            logger.warning("[Feishu] Could not mark reply buttons %s used", card_id, exc_info=True)
        thread_id = str(value.get("thread") or "") or None
        reply_id = str(value.get("reply") or "") or None
        source = await self._synthetic_source(
            chat_id=chat_id, sender_id=sender_id, event_chat_type=chat_type, thread_id=thread_id)
        like = MessageEvent(text=label, source=source, channel_prompt=self._resolve_channel_prompt(chat_id, thread_id))
        tapped_text = await self._fetch_message_text(reply_id) if reply_id else None
        logger.info("[Feishu] Routing a reply button tap from %s in %s", sender_id.open_id, chat_id)
        await self._handle_message_with_guards(self.reply_button_event(
            source, label, tapped_message_id=reply_id or card_id, tapped_text=tapped_text, tap_id=token or None,
            like=like))
