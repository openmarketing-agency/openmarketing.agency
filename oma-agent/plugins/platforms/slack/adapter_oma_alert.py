"""Slack rendering for OMA alerts (``gateway.oma_alert_actions``).

Buttons carry the alert code. Personal alerts also carry a distinct action identifier so the
gateway can verify the recipient, workspace, and original message. Comment buttons open a modal
whose text becomes a task comment, requested plan changes, or the answer to a Console question.
"""
from __future__ import annotations

import json
import logging
import re
from typing import Any, Optional

from gateway.oma_alert_actions import ACTION_PATTERN
from gateway.platforms.base import SendResult

logger = logging.getLogger("plugins.platforms.slack.adapter")

_ACTION = re.compile(rf"^oma_(?P<personal>dm_)?(?P<action>{ACTION_PATTERN})$")
_VIEW_CALLBACK = "oma_alert_comment"
_PERSONAL_VIEW_CALLBACK = "oma_dm_alert_comment"
_DM_ID = re.compile(r"D[A-Z0-9]{1,63}")
_MEMBER_ID = re.compile(r"[UW][A-Z0-9]{1,63}")
_MESSAGE_TS = re.compile(r"[0-9]+\.[0-9]{6}")
_BLOCK_ID = "oma_alert_comment_block"
_INPUT_ACTION = "oma_alert_comment_value"


def _escape(text: str) -> str:
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


class SlackOmaAlertMixin:
    """Resolve verified alert DMs and handle the buttons and modals sent to them."""

    _app: Any

    async def oma_notification_dm(self, user_id: str) -> Optional[str]:
        """Open the selected member's Slack DM when one workspace owns the connection."""
        app = self._app
        if not self.is_connected or app is None or len(self._team_clients) != 1 or not _MEMBER_ID.fullmatch(user_id):
            return None
        (team_id,) = self._team_clients
        if not team_id:
            return None
        chat_id = await self._dm_target(user_id, {"scope_id": team_id})
        # conversations.open can fall back to the unresolved user ID.
        if self._app is app and self.oma_notification_scope(chat_id) == team_id:
            return chat_id
        return None

    def oma_notification_scope(self, chat_id: str) -> Optional[str]:
        """Return the installing workspace for a known OMA alert DM."""
        if not self.is_connected or self._app is None or len(self._team_clients) != 1 or not _DM_ID.fullmatch(chat_id):
            return None
        (team_id,) = self._team_clients
        prefix = f"{team_id}:"
        if team_id and any(key.startswith(prefix) and dm == chat_id for key, dm in self._dm_conversation_cache.items()):
            return team_id
        return None

    def _register_oma_alert_handlers(self, app) -> None:
        app.action(_ACTION)(self._handle_oma_alert_action)
        app.view(_VIEW_CALLBACK)(self._handle_oma_alert_comment)
        app.view(_PERSONAL_VIEW_CALLBACK)(self._handle_oma_alert_comment)

    async def send_oma_alert(self, chat_id: str, alert: Any, metadata: Optional[dict[str, Any]] = None) -> SendResult:
        route = metadata or {}
        personal = route.get("oma_personal_alert") is True
        if personal:
            team_id = self.oma_notification_scope(chat_id)
            user_id = route.get("user_id")
            if (not team_id or team_id != route.get("scope_id") or not user_id
                    or self._dm_conversation_cache.get(f"{team_id}:{user_id}") != chat_id):
                return SendResult(success=False, error="OMA alert requires a verified Slack DM")
        prefix = "oma_dm_" if personal else "oma_"
        text = _escape(alert.button_text)
        text = text if len(text) <= 3000 else text[:2997] + "..."

        def _build() -> tuple[str, list]:
            buttons = [self._button(button.label[:75], prefix + button.action, button.code, style=button.style)
                       for button in alert.buttons]
            return alert.text.splitlines()[0], [
                {"type": "section", "text": {"type": "mrkdwn", "text": text}},
                {"type": "actions", "elements": buttons}]

        return await self._send_interactive_prompt(chat_id, metadata, _build, "send_oma_alert")

    def _personal_alert_team(self, body, channel_id: str, message_id: str, user_id: str) -> str:
        # Personal callbacks must name the authenticated workspace explicitly. The fallback used
        # for general Slack events could treat another workspace's event as local.
        team_id = self._event_team_id({}, body)
        if (team_id and tuple(self._team_clients) == (team_id,) and _MESSAGE_TS.fullmatch(message_id)
                and _DM_ID.fullmatch(channel_id) and _MEMBER_ID.fullmatch(user_id)):
            return team_id
        return ""

    async def _handle_oma_alert_action(self, ack, body, action) -> None:
        from gateway.oma_alert_actions import act, act_on_personal_alert, comment_label, comment_title, parse_callback

        await ack()
        action_id, code, message, msg_ts, channel_id, user_name, user_id = self._interaction_fields(body, action)
        match = _ACTION.fullmatch(action_id)
        if match is None or not channel_id or (parsed := parse_callback(f"oma:{match['action']}:{code}")) is None:
            return
        personal = bool(match["personal"])
        if personal:
            team_id = self._personal_alert_team(body, channel_id, msg_ts, user_id)
            if not team_id:
                return
        else:
            team_id = self._event_team_id({}, body, install_set=getattr(self, "_team_clients", None))
        client = self._get_client(channel_id, team_id=team_id or None)
        thread_ts = (message or {}).get("thread_ts") or ""
        kind, code = parsed
        if kind == "comment":
            if personal:
                label, title = "Reply to this alert.", "Reply to OMA"
            else:
                label, title = await comment_label(code), await comment_title(code)
            view = {
                "type": "modal", "callback_id": _PERSONAL_VIEW_CALLBACK if personal else _VIEW_CALLBACK,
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
        if personal:
            result = await act_on_personal_alert(
                "slack", channel_id, user_id, msg_ts, user_name or user_id, kind, code, scope_id=team_id,
            )
        else:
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
        from gateway.oma_alert_actions import act, act_on_personal_alert, parse_callback

        view = view or {}
        try:
            meta = json.loads(str(view.get("private_metadata") or "{}"))
        except ValueError:
            meta = {}
        meta = meta if isinstance(meta, dict) else {}
        values = (view.get("state") or {}).get("values") or {}
        text = str(((values.get(_BLOCK_ID) or {}).get(_INPUT_ACTION) or {}).get("value") or "").strip()
        user = (body or {}).get("user") or {}
        channel_id, code = str(meta.get("channel") or ""), str(meta.get("code") or "")
        if not (channel_id and code and text):
            await ack(response_action="errors", errors={_BLOCK_ID: "Enter your reply."})
            return
        user_id, name = str(user.get("id") or ""), str(user.get("name") or user.get("id") or "")
        thread_ts, message_id = str(meta.get("thread") or ""), str(meta.get("ts") or "")
        if view.get("callback_id") == _PERSONAL_VIEW_CALLBACK:
            team_id = self._personal_alert_team(body, channel_id, message_id, user_id)
            if not team_id or team_id != meta.get("team") or parse_callback(f"oma:comment:{code}") is None:
                await ack(response_action="errors", errors={_BLOCK_ID: "Open this alert in your Slack DM."})
                return
            client = self._team_clients[team_id]
            # Checking the saved delivery can involve Slack API calls. Close the modal before
            # that work so Slack cannot time out and ask the user to submit the reply again.
            await ack()
            result = await act_on_personal_alert(
                "slack", channel_id, user_id, message_id, name, "comment", code, text, scope_id=team_id,
            )
            try:
                reply = {"channel": channel_id, "thread_ts": message_id,
                         "text": _escape(result.message), "mrkdwn": False}
                if result.ok:
                    await client.chat_postMessage(**reply)
                else:
                    await client.chat_postEphemeral(user=user_id, **reply)
            except Exception:
                logger.warning("[Slack] Could not post the OMA comment result", exc_info=True)
            return

        team_id = meta.get("team") or None
        result = await act("slack", channel_id, name, "comment", code, text, thread_id=thread_ts)
        if not result.ok:
            await ack(response_action="errors", errors={_BLOCK_ID: result.message[:150]})
            return
        await ack()
        try:
            await self._get_client(channel_id, team_id=team_id).chat_postMessage(
                channel=channel_id, thread_ts=thread_ts or message_id or None,
                text=f"{result.message}\n>{_escape(text)[:2900]}")
        except Exception:
            logger.warning("[Slack] Could not post the OMA comment confirmation", exc_info=True)
