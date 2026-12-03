"""Act on OMA approval and blocker alerts from the chat that received them.

Every alert gets a short code. Platforms with buttons send ``oma:<action>:<code>`` taps here; every
platform also accepts a reply to the alert or a typed ``approve <code>`` / ``unblock <code>`` /
``comment <code> <text>``. Anyone in a configured destination chat may act; the chat itself is the
authorization boundary, so an action from any other chat is ignored.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
import hashlib
import json
import logging
from pathlib import Path
import re
import threading
import time
from typing import TYPE_CHECKING, Optional

from utils import atomic_json_write

if TYPE_CHECKING:
    from gateway.platforms.event import MessageEvent
    from hermes_cli.oma_workspace.attention import AlertKind, AttentionItem

logger = logging.getLogger(__name__)

PREFIX = "oma:"
ACTIONS = ("approve", "unblock", "comment")
_CODE = r"[0-9a-f]{8}"
_CALLBACK = re.compile(rf"oma:(approve|unblock|comment):({_CODE})")
_TYPED = re.compile(rf"[!/]?(approve|unblock|comment)\s+({_CODE})(?:\s+(.+))?", re.IGNORECASE | re.DOTALL)
_APPROVE_WORDS = frozenset(("approve", "approved", "yes", "ok", "okay", "lgtm", "ship it"))
_UNBLOCK_WORDS = frozenset(("unblock", "resume"))
_NOTICE_TITLES = {
    "incident": "⚠️ An OMA incident opened",
    "input": "📋 Your onboarding plan is ready for review",
    "console_input": "💬 An OMA Console chat needs your input",
    "tool_approval": "🔔 An OMA Console action needs approval",
}
_STORE_LIMIT = 500
_COMMENT_LIMIT = 4000
_LOCK = threading.Lock()


@dataclass(frozen=True)
class AlertButton:
    label: str
    action: str
    code: str
    style: str = ""  # "primary", "danger" or ""

    @property
    def data(self) -> str:
        return f"{PREFIX}{self.action}:{self.code}"


@dataclass(frozen=True)
class OmaAlert:
    """One rendered alert. ``text`` is plain text; adapters escape it for their own markup."""
    kind: str
    code: str
    text: str
    buttons: tuple[AlertButton, ...]
    reply_hint: str
    typed_hint: str

    @property
    def button_text(self) -> str:
        """Body for platforms that render ``buttons``."""
        return self.text + (f"\n\n{self.reply_hint}" if self.reply_hint else "")

    @property
    def plain_text(self) -> str:
        """Body for platforms without buttons: the typed commands stand in for them."""
        return self.text + (f"\n\n{self.typed_hint}" if self.typed_hint else "")


@dataclass(frozen=True)
class ActionResult:
    ok: bool
    message: str
    final: bool = False  # the alert can no longer be acted on, so its buttons may be removed


def item_code(kind: str, item: AttentionItem) -> str:
    return hashlib.sha256(json.dumps([kind, *item.key]).encode()).hexdigest()[:8]


def parse_callback(data: str) -> Optional[tuple[str, str]]:
    match = _CALLBACK.fullmatch(data or "")
    return (match[1], match[2]) if match else None


def build_alert(kind: AlertKind, item: AttentionItem, url: str, *, details_above: bool = False) -> OmaAlert:
    code = item_code(kind, item)
    link = url + item.path if url else ""
    if kind in _NOTICE_TITLES:
        lines = [_NOTICE_TITLES[kind], item.label, item.reason]
        if link:
            lines.append("Open in OMA: " + link)
        return OmaAlert(kind, code, "\n\n".join(filter(None, lines)), (), "", "")
    if kind == "approval":
        lines = ["📝 A publication needs approval", "", item.label]
        if details_above:
            lines += ["", "Review the full draft and release time in the preceding message."]
        elif item.preview:
            lines += ["", item.preview]
        if link:
            lines += ["", "Review in OMA: " + link]
        return OmaAlert(
            kind, code, "\n".join(lines),
            (AlertButton("Approve and queue", "approve", code, "primary"),),
            "",
            f'Reply "approve" to this message, or send: approve {code}',
        )
    lines = ["⛔ A task is blocked", "", item.label]
    if details_above:
        lines += ["", "See the preceding message for the blocker details and recent comments."]
    elif item.reason:
        lines += ["", item.reason]
    if link:
        lines += ["", "Open in OMA: " + link]
    if item.needs_input:
        lines += ["", "This task needs your input."]
    return OmaAlert(
        kind, code, "\n".join(lines),
        (AlertButton("Comment", "comment", code), AlertButton("Unblock", "unblock", code, "primary")),
        "Reply to this message to add a comment.",
        f'Reply to this message to add a comment, or send: comment {code} <your note>\n'
        f'To resume the task, reply "unblock" or send: unblock {code}',
    )


# ----------------------------------------------------------------------------- alert store

def _home() -> Path:
    from hermes_constants import get_routing_process_hermes_home

    return get_routing_process_hermes_home()


def _store_path(home: Path) -> Path:
    from hermes_cli.oma_workspace.paths import managed_path

    return managed_path(home, "oma", "attention-alerts.json")


def _load(home: Path) -> dict:
    try:
        data = json.loads(_store_path(home).read_text(encoding="utf-8"))
    except (FileNotFoundError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _save(home: Path, data: dict) -> None:
    if len(data) > _STORE_LIMIT:
        newest = sorted(data.items(), key=lambda pair: pair[1].get("at", 0), reverse=True)[:_STORE_LIMIT]
        data = dict(newest)
    atomic_json_write(_store_path(home), data, mode=0o600)


def remember_alert(home: Path, kind: str, item: AttentionItem, platform: str, chat_id: str,
                   message_id: Optional[str]) -> None:
    """Record what an alert's code refers to, and the sent message a reply would point at."""
    code = item_code(kind, item)
    with _LOCK:
        data = _load(home)
        record = data.get(code) if isinstance(data.get(code), dict) else {}
        messages = [m for m in record.get("messages", []) if isinstance(m, list) and len(m) == 3]
        if message_id:
            messages.append([platform, chat_id, str(message_id)])
        data[code] = {
            "kind": kind, "key": list(item.key), "label": item.label, "at": time.time(),
            "schedule_version": item.schedule_version, "messages": messages[-20:],
        }
        _save(home, data)


def _remember_message_sync(home: Path, platform: str, chat_id: str, code: str, message_id: str) -> None:
    with _LOCK:
        data = _load(home)
        record = data.get(code)
        if isinstance(record, dict):
            record["messages"] = [*record.get("messages", []), [platform, chat_id, str(message_id)]][-20:]
            _save(home, data)


async def remember_message(platform: str, chat_id: str, code: str, message_id: Optional[str]) -> None:
    """Bind a follow-up prompt (e.g. Telegram's comment prompt) so a reply to it acts on ``code``."""
    if message_id:
        await asyncio.to_thread(_remember_message_sync, _home(), platform, str(chat_id), code, str(message_id))


def _record(home: Path, code: str) -> Optional[dict]:
    record = _load(home).get(code)
    return record if isinstance(record, dict) and record.get("kind") in ("approval", "blocker") else None


def _code_for_message(home: Path, platform: str, chat_id: str, message_id: str) -> Optional[str]:
    target = [platform, chat_id, message_id]
    for code, record in _load(home).items():
        if isinstance(record, dict) and target in record.get("messages", []):
            return code
    return None


def _admitted(home: Path, platform: str, chat_ids: tuple[str, ...]) -> bool:
    from gateway.oma_notifications import OmaNotifications

    ids = {value for value in chat_ids if value}
    return any(
        target.platform == platform and (target.chat_id in ids or (target.thread_id and target.thread_id in ids))
        for target in OmaNotifications(home).settings().destinations
    )


# ----------------------------------------------------------------------------- actions

def _actor(name: str, platform: str) -> str:
    label = " ".join(str(name or "").split())[:80] or "someone"
    return f"{label} ({platform})"[:128]


def _approve(home: Path, record: dict, actor: str) -> ActionResult:
    from agent.runtime_scope import bind_profile_scope
    from hermes_cli.oma_campaigns.publications import PublicationError, approve_publication

    campaign, publication, revision = record["key"]
    version = record.get("schedule_version") or None
    try:
        with bind_profile_scope(home, hydrate_secrets=False):
            result = approve_publication(home, campaign, publication, revision, actor, schedule_version=version,
                                         require_pending=True)
    except PublicationError as exc:
        return ActionResult(False, str(exc), final=exc.status == 404)
    when = result.get("scheduled_at")
    detail = f"It will publish at {when}." if when else "It is queued for publishing."
    return ActionResult(True, f"✅ Approved by {actor}. {detail}", final=True)


def _task(home: Path, record: dict, actor: str, action: str, body: str) -> ActionResult:
    from agent.runtime_scope import bind_profile_scope
    from hermes_cli import kanban_db
    from hermes_cli.kanban_db_connect import connect_closing

    board, task_id = record["key"][0], record["key"][1]
    with bind_profile_scope(home, hydrate_secrets=False):
        if not kanban_db.board_exists(board) or kanban_db.read_board_metadata(board).get("archived"):
            return ActionResult(False, "This task's board is no longer available.", final=True)
        with connect_closing(board=board) as conn:
            task = kanban_db.get_task(conn, task_id)
            if task is None or task.status == "archived":
                return ActionResult(False, "This task no longer exists.", final=True)
            if action == "comment":
                kanban_db.add_comment(conn, task_id, actor, body[:_COMMENT_LIMIT])
                return ActionResult(True, f"💬 Comment added by {actor}.")
            if task.status != "blocked":
                return ActionResult(False, "This task is no longer blocked.", final=True)
            if not kanban_db.unblock_task(conn, task_id):
                return ActionResult(False, "OMA could not unblock this task. Its campaign may be paused.")
    return ActionResult(True, f"▶️ Unblocked by {actor}.", final=True)


def _act_sync(home: Path, platform: str, chat_ids: tuple[str, ...], actor: str, action: str, code: str,
              body: str) -> ActionResult:
    if not _admitted(home, platform, chat_ids):
        return ActionResult(False, "This chat is not set up to act on OMA alerts.")
    record = _record(home, code)
    if record is None:
        return ActionResult(False, "This alert has expired. Open OMA to continue.", final=True)
    expected = "approval" if action == "approve" else "blocker"
    if record["kind"] != expected:
        return ActionResult(False, f"That action does not apply to this alert ({code}).")
    try:
        if action == "approve":
            return _approve(home, record, actor)
        if action == "comment" and not body.strip():
            return ActionResult(False, "The comment is empty.")
        return _task(home, record, actor, action, body.strip())
    except Exception:
        logger.warning("OMA alert %s action failed.", action, exc_info=True)
        return ActionResult(False, "OMA could not complete this action. Please try again in OMA.")


async def act(platform: str, chat_id: str, user_name: str, action: str, code: str, body: str = "", *,
              thread_id: str = "") -> ActionResult:
    """Run ``action`` for the alert ``code`` from a chat; ``chat_id``/``thread_id`` must be a destination."""
    actor = _actor(user_name, platform)
    return await asyncio.to_thread(
        _act_sync, _home(), platform, (str(chat_id or ""), str(thread_id or "")), actor, action, code, body)


def _comment_prompt_sync(home: Path, platform: str, chat_ids: tuple[str, ...], code: str) -> ActionResult:
    if not _admitted(home, platform, chat_ids):
        return ActionResult(False, "This chat is not set up to act on OMA alerts.")
    record = _record(home, code)
    if record is None or record["kind"] != "blocker":
        return ActionResult(False, "This alert has expired. Open OMA to continue.")
    return ActionResult(True, f"💬 Reply to this message with your comment on: {record.get('label') or code}")


async def comment_prompt(platform: str, chat_id: str, code: str, *, thread_id: str = "") -> ActionResult:
    """Text for a "reply with your comment" prompt, or a refusal (``ok`` False)."""
    return await asyncio.to_thread(
        _comment_prompt_sync, _home(), platform, (str(chat_id or ""), str(thread_id or "")), code)


def _comment_label_sync(home: Path, code: str) -> str:
    record = _record(home, code)
    return str(record.get("label") or code) if record else code


async def comment_label(code: str) -> str:
    return await asyncio.to_thread(_comment_label_sync, _home(), code)


def _reply_target(home: Path, event: MessageEvent) -> Optional[tuple[str, str, str]]:
    """``(action, code, body)`` when the message answers an OMA alert, else None."""
    text = (event.text or "").strip()
    if not text:
        return None
    if match := _TYPED.fullmatch(text):
        action, code, body = match[1].lower(), match[2].lower(), (match[3] or "").strip()
        return (action, code, body) if action != "comment" or body else None
    reply_to = getattr(event, "reply_to_message_id", None)
    if not reply_to or text.startswith(("/", "!")):
        return None
    source = event.source
    code = _code_for_message(home, source.platform.value, str(source.chat_id), str(reply_to))
    if code is None or (record := _record(home, code)) is None:
        return None
    word = text.lower().rstrip(".! ")
    if record["kind"] == "approval":
        return ("approve", code, "") if word in _APPROVE_WORDS else ("hint", code, "")
    return ("unblock", code, "") if word in _UNBLOCK_WORDS else ("comment", code, text)


def _intercept_sync(home: Path, event: MessageEvent) -> Optional[ActionResult]:
    target = _reply_target(home, event)
    if target is None:
        return None
    source = event.source
    platform, chat_ids = source.platform.value, (str(source.chat_id or ""), str(source.thread_id or ""))
    if not _admitted(home, platform, chat_ids):
        return None  # not an alert chat: the message belongs to the agent
    action, code, body = target
    if action == "hint":
        return ActionResult(False, f'Reply "approve" to approve this publication (code {code}).')
    return _act_sync(home, platform, chat_ids, _actor(source.user_name or source.user_id, platform), action, code, body)


async def intercept(event: MessageEvent) -> Optional[str]:
    """Handle a reply to an alert or a typed alert command; None leaves the message to the agent."""
    if getattr(event.source, "is_bot", False):
        return None
    try:
        result = await asyncio.to_thread(_intercept_sync, _home(), event)
    except Exception:
        logger.debug("OMA alert reply check failed.", exc_info=True)
        return None
    return result.message if result is not None else None
