"""Slack rendering for OMA alerts (``gateway.oma_alert_actions``).

Buttons carry the alert code; a comment button opens a modal whose text the alert's kind decides: a Kanban
comment, requested plan changes, or the answer to a Console question. Anyone in a
configured alert channel may act; the gateway checks the channel, not the clicker.
"""
from __future__ import annotations

import json
import logging
import re
from typing import Any, Optional

from gateway.oma_alert_actions import ACTION_PATTERN
from gateway.platforms.base import SendResult

logger = logging.getLogger("plugins.platforms.slack.adapter")

_ACTION = re.compile(rf"^oma_({ACTION_PATTERN})$")
_VIEW_CALLBACK = "oma_alert_comment"
_BLOCK_ID = "oma_alert_comment_block"
_INPUT_ACTION = "oma_alert_comment_value"


def _escape(text: str) -> str:
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


class SlackOmaAlertMixin:
    """``send_oma_alert`` plus the button and modal handlers behind it."""

    _app: Any

    def _register_oma_alert_handlers(self, app) -> None:
        app.action(_ACTION)(self._handle_oma_alert_action)
        app.view(_VIEW_CALLBACK)(self._handle_oma_alert_comment)

    async def send_oma_alert(self, chat_id: str, alert: Any, metadata: Optional[dict[str, Any]] = None) -> SendResult:
        text = _escape(alert.button_text)
        text = text if len(text) <= 3000 else text[:2997] + "..."

        def _build() -> tuple[str, list]:
            buttons = [self._button(button.label[:75], f"oma_{button.action}", button.code, style=button.style)
                       for button in alert.buttons]
            return alert.text.splitlines()[0], [
                {"type": "section", "text": {"type": "mrkdwn", "text": text}},
                {"type": "actions", "elements": buttons}]

        return await self._send_interactive_prompt(chat_id, metadata, _build, "send_oma_alert")

    async def _handle_oma_alert_action(self, ack, body, action) -> None:
        from gateway.oma_alert_actions import act, comment_label, comment_title, parse_callback

        await ack()
        action_id, code, message, msg_ts, channel_id, user_name, user_id = self._interaction_fields(body, action)
        parsed = parse_callback(f"oma:{action_id.removeprefix('oma_')}:{code}")
        if parsed is None or not channel_id:
            return
        team_id = self._event_team_id({}, body, install_set=getattr(self, "_team_clients", None))
        client = self._get_client(channel_id, team_id=team_id or None)
        thread_ts = (message or {}).get("thread_ts") or ""
        kind, code = parsed
        if kind == "comment":
            label, title = await comment_label(code), await comment_title(code)
            view = {
                "type": "modal", "callback_id": _VIEW_CALLBACK,
                "private_metadata": json.dumps({"code": code, "channel": channel_id, "ts": msg_ts,
                                                "thread": thread_ts, "team": team_id or ""}),
                "title": {"type": "plain_text", "text": title[:24]},
                "submit": {"type": "plain_text", "text": "Send"},
                "blocks": [
                    {"type": "context", "elements": [{"type": "plain_text", "text": label[:2000]}]},
                    {"type": "input", "block_id": _BLOCK_ID, "label": {"type": "plain_text", "text": "Your reply"},
                     "element": {"type": "plain_text_input", "action_id": _INPUT_ACTION, "multiline": True,
                                 "max_length": 3000}},
                ],
            }
            try:
                await client.views_open(trigger_id=str(body.get("trigger_id") or ""), view=view)
            except Exception:  # any Web API failure leaves the alert's buttons for a retry
                logger.warning("[Slack] Could not open the OMA comment modal", exc_info=True)
            return
        result = await act("slack", channel_id, user_name or user_id, kind, code, thread_id=thread_ts)
        if result.ok or result.final:
            await self._finalize_interactive_message(
                channel_id, msg_ts, self._section_text(message), _escape(result.message),
                "OMA alert", "OMA alert", team_id or None)
            return
        try:
            await client.chat_postEphemeral(channel=channel_id, user=user_id, text=result.message,
                                            thread_ts=thread_ts or None)
        except Exception:
            logger.warning("[Slack] Could not post the OMA action result", exc_info=True)

    async def _handle_oma_alert_comment(self, ack, body, view) -> None:
        from gateway.oma_alert_actions import act

        try:
            meta = json.loads(str((view or {}).get("private_metadata") or "{}"))
        except ValueError:
            meta = {}
        values = ((view or {}).get("state") or {}).get("values") or {}
        text = str(((values.get(_BLOCK_ID) or {}).get(_INPUT_ACTION) or {}).get("value") or "").strip()
        user = (body or {}).get("user") or {}
        channel_id, code = str(meta.get("channel") or ""), str(meta.get("code") or "")
        if not (channel_id and code and text):
            await ack(response_action="errors", errors={_BLOCK_ID: "Enter your reply."})
            return
        result = await act("slack", channel_id, str(user.get("name") or user.get("id") or ""), "comment", code, text,
                           thread_id=str(meta.get("thread") or ""))
        if not result.ok:
            await ack(response_action="errors", errors={_BLOCK_ID: result.message[:150]})
            return
        await ack()
        try:
            await self._get_client(channel_id, team_id=meta.get("team") or None).chat_postMessage(
                channel=channel_id, thread_ts=meta.get("thread") or meta.get("ts") or None,
                text=f"{result.message}\n>{_escape(text)[:2900]}")
        except Exception:
            logger.warning("[Slack] Could not post the OMA comment confirmation", exc_info=True)
