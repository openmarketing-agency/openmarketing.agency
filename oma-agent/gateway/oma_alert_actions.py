"""Act on OMA alerts from the chat that received them.

Every alert gets a short code. Platforms with buttons send ``oma:<action>:<code>`` taps here; every
platform also accepts a reply to the alert or a typed ``<action> <code> [text]``:

* publication approval: ``approve``
* blocked task: ``comment`` and ``unblock``
* incident: ``fix`` (asks Maintenance to fix it)
* onboarding plan ready: ``confirm``, or ``comment`` with the changes wanted
* Console tool approval: ``allow`` (approve once) and ``deny``
* Console question: ``comment`` with the answer

Actions in configured destinations use the destination's chat authorization. Automatic personal
alerts also verify the delivery, recipient, and current native connection.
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
ACTIONS = ("approve", "unblock", "comment", "allow", "deny", "fix", "confirm")
ACTION_PATTERN = "|".join(ACTIONS)  # adapters match button ids with this
_CODE = r"[0-9a-f]{8}"
_CALLBACK = re.compile(rf"oma:({ACTION_PATTERN}):({_CODE})")
_TYPED = re.compile(rf"[!/]?({ACTION_PATTERN})\s+({_CODE})(?:\s+(.+))?", re.IGNORECASE | re.DOTALL)
_APPROVE_WORDS = frozenset(("approve", "approved", "yes", "ok", "okay", "lgtm", "ship it"))
_UNBLOCK_WORDS = frozenset(("unblock", "resume"))
_DENY_WORDS = frozenset(("deny", "denied", "no", "reject", "decline", "cancel"))
_FIX_WORDS = frozenset(("fix", "fix it", "retry", "yes", "ok", "okay"))
_CONFIRM_WORDS = _APPROVE_WORDS | {"confirm", "confirmed"}
# Which alert kinds each action applies to; ``comment`` carries text whose meaning depends on the kind.
_ACTION_KINDS = {
    "approve": ("approval",), "unblock": ("blocker",), "comment": ("blocker", "input", "console_input"),
    "allow": ("tool_approval",), "deny": ("tool_approval",), "fix": ("incident",), "confirm": ("input",),
}
_RECORD_KINDS = frozenset(kind for kinds in _ACTION_KINDS.values() for kind in kinds)
_CONSOLE_KINDS = frozenset(("tool_approval", "console_input"))
PERSONAL_ALERT_PLATFORMS = frozenset(("discord", "slack", "signal", "whatsapp"))
PERSONAL_ALERT_KINDS = frozenset(("approval", "blocker", *_CONSOLE_KINDS))
_COMMENT_TITLES = {"blocker": "Comment on blocker", "input": "Request plan changes", "console_input": "Answer OMA"}
_STORE_LIMIT = 500
_COMMENT_LIMIT = 4000
_LOCK = threading.Lock()
_RUNNER = None  # The notifier binds the active runner for actions that need a live adapter.


def bind_runner(runner) -> None:
    """Bind the gateway runner for alert actions that need a live adapter."""
    global _RUNNER
    _RUNNER = runner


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
        return self.text + f"\n\n{self.typed_hint}"


@dataclass(frozen=True)
class ActionResult:
    ok: bool
    message: str
    final: bool = False  # the alert can no longer be acted on, so its buttons may be removed


def _code(kind: str, key) -> str:
    return hashlib.sha256(json.dumps([kind, *key]).encode()).hexdigest()[:8]


def item_code(kind: str, item: AttentionItem) -> str:
    return _code(kind, item.key)


def parse_callback(data: str) -> Optional[tuple[str, str]]:
    match = _CALLBACK.fullmatch(data or "")
    return (match[1], match[2]) if match else None


def build_alert(kind: AlertKind, item: AttentionItem, url: str, *, details_above: bool = False) -> OmaAlert:
    code = item_code(kind, item)
    link = url + item.path if url else ""
    if kind == "incident":
        if item.operator_handoff:
            lines = ["⚠️ An OMA incident needs operator review", item.label, item.reason,
                     "Open in OMA: " + link if link else "",
                     "Maintenance hit the same blocker again. Review the Maintenance card in OMA before resuming."]
            return OmaAlert(kind, code, "\n\n".join(filter(None, lines)), (), "", "")
        lines = ["⚠️ Maintenance needs help with an OMA incident", item.label, item.reason,
                 "Open in OMA: " + link if link else "", "Check the Maintenance card for what is blocked and how to help."]
        return OmaAlert(kind, code, "\n\n".join(filter(None, lines)),
                        (AlertButton("Retry Maintenance", "fix", code, "primary"),), "",
                        f'Reply "fix" to this message, or send: fix {code}')
    if kind == "input":
        lines = ["📋 Your onboarding plan is ready for review", item.label, item.reason,
                 "Review in OMA: " + link if link else ""]
        return OmaAlert(kind, code, "\n\n".join(filter(None, lines)),
                        (AlertButton("Confirm plan", "confirm", code, "primary"),
                         AlertButton("Request changes", "comment", code)),
                        "Reply to this message with the changes you want.",
                        f'Reply "confirm" to this message, or send: confirm {code}\n'
                        f"To change the plan, reply with the changes, or send: comment {code} <changes>")
    if kind == "tool_approval":
        lines = ["🔔 An OMA Console action needs approval", item.label,
                 "Command:\n" + item.reason if item.reason else "", "Open in OMA: " + link if link else "",
                 "Approve once runs it this one time. Approval for the session or always stays in OMA."]
        return OmaAlert(kind, code, "\n\n".join(filter(None, lines)),
                        (AlertButton("Approve once", "allow", code, "primary"), AlertButton("Deny", "deny", code, "danger")),
                        "", f'Reply "approve" or "deny" to this message, or send: allow {code} or deny {code}')
    if kind == "console_input":
        choices = "\n".join(f"{number}. {choice}" for number, choice in enumerate(item.choices, 1))
        lines = ["💬 An OMA Console chat needs your input", item.label, choices, "Open in OMA: " + link if link else ""]
        answer = "your answer or a choice number" if item.choices else "your answer"
        return OmaAlert(kind, code, "\n\n".join(filter(None, lines)),
                        (AlertButton("Answer", "comment", code, "primary"),),
                        f"Reply to this message with {answer}.",
                        f"Reply to this message with {answer}, or send: comment {code} <answer>")
    if kind == "launch":
        lines = ["🚀 " + item.label, "", item.reason, "", "OMA keeps this launch page with the campaign's launches."]
        return OmaAlert(kind, code, "\n".join(lines), (), "", "")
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
                   message_id: Optional[str], *, discord_dm_user: str = "",
                   personal_recipient: tuple[str, str] | None = None, text: str = "",
                   history: bool = False) -> None:
    """Record what an alert's code refers to, and the sent message a reply would point at.

    ``text`` is the alert as sent, so its outcome can be shown on it later; ``history`` marks a direct
    chat whose history holds the alert, so the outcome goes there too."""
    code = item_code(kind, item)
    with _LOCK:
        data = _load(home)
        record = data.get(code) if isinstance(data.get(code), dict) else {}
        messages = [m for m in record.get("messages", []) if isinstance(m, list) and len(m) == 3]
        alerts = [m for m in record.get("alerts", []) if isinstance(m, list) and len(m) == 3]
        chats = [c for c in record.get("history", []) if isinstance(c, list) and len(c) == 2]
        if message_id:
            messages.append([platform, chat_id, str(message_id)])
            alerts.append([platform, chat_id, str(message_id)])
        if history and [platform, chat_id] not in chats:
            chats.append([platform, chat_id])
        text = text or record.get("text") or ""
        discord_approval = ([chat_id, discord_dm_user, str(message_id)]
                            if kind == "approval" and platform == "discord" and discord_dm_user and message_id
                            else record.get("discord_dm_approval"))
        deliveries = record.get("personal_deliveries")
        deliveries = dict(deliveries) if isinstance(deliveries, dict) else {}
        if personal_recipient is not None and message_id:
            user_id, scope_id = personal_recipient
            deliveries[platform] = [chat_id, user_id, scope_id, str(message_id)]
        data[code] = {
            "kind": kind, "key": list(item.key), "label": item.label, "at": time.time(),
            "schedule_version": item.schedule_version, "messages": messages[-20:],
            **({"choices": list(item.choices)} if item.choices else {}),
            **({"discord_dm_approval": discord_approval} if discord_approval else {}),
            **({"personal_deliveries": deliveries} if deliveries else {}),
            **({"alerts": alerts[-20:]} if alerts else {}),
            **({"history": chats[-20:]} if chats else {}),
            **({"text": text} if text else {}),
            **({"closed": record["closed"]} if record.get("closed") else {}),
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
    return record if isinstance(record, dict) and record.get("kind") in _RECORD_KINDS else None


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

    board, task_id, block_event_id = record["key"]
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
            if not kanban_db.unblock_task(conn, task_id, expected_block_event_id=block_event_id):
                current = kanban_db.get_task(conn, task_id)
                if current is None or current.status != "blocked":
                    return ActionResult(False, "This task is no longer blocked.", final=True)
                event = kanban_db.latest_block_event(conn, task_id)
                if (event["id"] if event else 0) != block_event_id:
                    return ActionResult(False, "This task has a newer blocker. Use the latest alert.", final=True)
                return ActionResult(False, "OMA could not unblock this task. Its campaign may be paused.")
    return ActionResult(True, f"▶️ Unblocked by {actor}.", final=True)


def _fix(home: Path, record: dict, actor: str) -> ActionResult:
    from agent.runtime_scope import bind_profile_scope
    from hermes_cli.oma_maintenance import MaintenanceError, request_fix

    try:
        with bind_profile_scope(home, hydrate_secrets=False):
            _, incident_id, block_event_id = record["key"]
            outcome = request_fix(incident_id, actor, expected_block_event_id=block_event_id)
    except MaintenanceError as exc:
        return ActionResult(False, str(exc), final=True)
    if outcome == "recovered":
        return ActionResult(False, "This incident has already recovered.", final=True)
    if outcome == "paused":
        return ActionResult(False, "The Maintenance board is paused. Resume it in OMA, then retry.")
    return ActionResult(True, f"🛠️ {actor} asked Maintenance to retry this incident. It is queued.", final=True)


def _onboarding(home: Path, record: dict, actor: str, action: str, body: str) -> ActionResult:
    from agent.runtime_scope import bind_profile_scope
    from hermes_cli.oma_workspace.attention import read_attention
    from hermes_cli.oma_workspace.errors import WorkspaceError
    from hermes_cli.oma_workspace.onboarding import confirm_onboarding, onboarding_progress, request_plan_changes

    try:
        with bind_profile_scope(home, hydrate_secrets=False):
            if onboarding_progress(home)["confirmed"]:
                return ActionResult(False, "This plan is already confirmed.", final=True)
            current = [item.key for item in read_attention(home, "input")[0]]
            if list(record["key"]) not in [list(key) for key in current]:
                return ActionResult(False, "The plan changed after this alert. Use the latest plan alert.", final=True)
            if action == "confirm":
                confirm_onboarding(home)
                return ActionResult(True, f"✅ Plan confirmed by {actor}. OMA is setting up the campaigns; they "
                                          "stay paused until you resume them.", final=True)
            request_plan_changes(home, actor, body)
    except WorkspaceError as exc:
        return ActionResult(False, str(exc))
    return ActionResult(True, f"📝 {actor} asked for changes. OMA is revising the plan and will send it again "
                              "when it's ready.", final=True)


def _check(home: Path, platform: str, chat_ids: tuple[str, ...], action: str, code: str,
           body: str) -> ActionResult | dict:
    """The alert record ``action`` may act on, or the refusal."""
    if not _admitted(home, platform, chat_ids):
        return ActionResult(False, "This chat is not set up to act on OMA alerts.")
    record = _record(home, code)
    if record is None:
        return ActionResult(False, "This alert has expired. Open OMA to continue.", final=True)
    if record["kind"] not in _ACTION_KINDS.get(action, ()):
        return ActionResult(False, f"That action does not apply to this alert ({code}).")
    if record.get("closed"):
        return ActionResult(False, record["closed"], final=True)
    if action == "comment" and not body.strip():
        return ActionResult(False, "The message is empty.")
    return record


def _apply(home: Path, record: dict, actor: str, action: str, body: str) -> ActionResult:
    try:
        if record["kind"] == "approval":
            return _approve(home, record, actor)
        if record["kind"] == "incident":
            return _fix(home, record, actor)
        if record["kind"] == "input":
            return _onboarding(home, record, actor, action, body.strip())
        return _task(home, record, actor, action, body.strip())
    except Exception:
        logger.warning("OMA alert %s action failed.", action, exc_info=True)
        return ActionResult(False, "OMA could not complete this action. Please try again in OMA.")


async def _answer_console(record: dict, actor: str, action: str, body: str) -> ActionResult:
    """Answer a Console run's approval or question with the same call the Console makes."""
    from contextlib import nullcontext

    from gateway.config import Platform
    from gateway.platforms.api_server_authority_runs import respond_run
    from persistence import AuthorityRefusal

    runner = _RUNNER
    adapter = (getattr(runner, "adapters", None) or {}).get(Platform.API_SERVER)
    if adapter is None:
        return ActionResult(False, "OMA can't reach this Console chat right now. Open OMA to continue.")
    run_id, prompt_id, generation = record["key"]
    if record["kind"] == "tool_approval":
        kind, field, value = "approval", "choice", "once" if action == "allow" else "deny"
        done = f"✅ Approved once by {actor}." if action == "allow" else f"🚫 Denied by {actor}."
    else:
        value, choices = body.strip()[:_COMMENT_LIMIT], record.get("choices") or []
        if value.isdecimal() and 1 <= int(value) <= len(choices):
            value = str(choices[int(value) - 1])
        kind, field, done = "clarify", "answer", f"💬 Answer sent by {actor}."
    scope = getattr(runner, "_standalone_launch_scope", None)
    try:
        with scope() if callable(scope) else nullcontext():
            result = await respond_run(adapter, run_id, {"request_id": prompt_id, "execution_generation": generation,
                                                         field: value}, kind=kind)
    except AuthorityRefusal as exc:
        if exc.reason in ("not_found", "stale_generation", "approval_not_pending"):
            return ActionResult(False, await _closed_message(record), final=True)
        return ActionResult(False, "OMA could not send this answer. Please try again in OMA.")
    except Exception:
        logger.warning("OMA Console %s answer failed.", kind, exc_info=True)
        return ActionResult(False, "OMA could not send this answer. Please try again in OMA.")
    if isinstance(result, dict) and result.get("status") == "already_resolved":
        return ActionResult(False, await _closed_message(record), final=True)
    await console_prompt_answered(run_id, prompt_id, generation, kind, value)
    return ActionResult(True, done, final=True)


# ----------------------------------------------------------------------------- closing Console alerts

_APPROVAL_LINES = {"once": "✅ Approved once.", "session": "✅ Approved for this chat.",
                   "always": "✅ Always approved.", "deny": "🚫 Denied."}
_CLOSED = {"console_input": "This question is closed. Open OMA to see its chat.",
           "tool_approval": "This request is closed. Open OMA to see its chat."}
_EDIT_TIMEOUT = 12
_BACKGROUND: set[asyncio.Task] = set()


def _answered_line(kind: str, value: str) -> str:
    """How a Console question or approval was answered, as its alerts show it once it closes."""
    if kind == "tool_approval":
        return _APPROVAL_LINES.get(value, "✅ Answered.")
    answer = " ".join(str(value or "").split())
    return f"✅ Answered: {answer[:300]}" if answer else "⏭️ Skipped."


def _close(home: Path, code: str, line: str) -> Optional[dict]:
    """Mark an open alert closed with ``line`` and queue the line for its chats' history; None if already closed."""
    from gateway import oma_chat_notes

    with _LOCK:
        data = _load(home)
        record = data.get(code)
        if not isinstance(record, dict) or record.get("closed"):
            return None
        record["closed"] = line
        _save(home, data)
    for platform, chat_id in record.get("history", []):
        oma_chat_notes.add(home, platform, chat_id, "assistant", line)
    return record


async def _show_closed(record: dict, line: str) -> None:
    """Swap each sent alert's buttons for how it was answered, where the chat can edit its messages."""
    from gateway.config import Platform

    adapters = getattr(_RUNNER, "adapters", None) or {}
    for platform, chat_id, message_id in record.get("alerts", []):
        try:
            close = getattr(adapters.get(Platform(platform)), "close_oma_alert", None)
            if callable(close):
                await asyncio.wait_for(close(chat_id, message_id, record.get("text") or record.get("label", ""), line),
                                       timeout=_EDIT_TIMEOUT)
        except Exception:
            logger.debug("OMA could not mark a closed alert on %s.", platform)


async def console_prompt_answered(run_id: str, prompt_id: str, generation: int, kind: str, value: str) -> None:
    """Close the chat alerts of a Console question (``clarify``) or ``approval`` answered anywhere."""
    alert_kind = "tool_approval" if kind == "approval" else "console_input"
    line = _answered_line(alert_kind, value)
    try:
        record = await asyncio.to_thread(_close, _home(), _code(alert_kind, (run_id, prompt_id, generation)), line)
        if record is not None:
            await _show_closed(record, line)
    except Exception:
        logger.warning("OMA could not close the chat alerts of an answered Console %s.", kind, exc_info=True)


def close_answered_prompt(run_id: str, prompt_id: str, generation: int, kind: str, value: str) -> None:
    """``console_prompt_answered`` for an answer given in the Console, without delaying its response."""
    task = asyncio.get_running_loop().create_task(console_prompt_answered(run_id, prompt_id, generation, kind, value))
    _BACKGROUND.add(task)
    task.add_done_callback(_BACKGROUND.discard)


_TAP_LABELS = {"approve": "Approve and queue", "unblock": "Unblock", "fix": "Retry Maintenance",
               "confirm": "Confirm plan", "allow": "Approve once", "deny": "Deny"}


async def note_tap(platform: str, chat_id: str, action: str, outcome: str, *, at: float) -> None:
    """Queue a tap on an alert's button in a private chat, and what it did, for that chat's history."""
    from gateway import oma_chat_notes

    def queue() -> None:
        home = _home()
        label = _TAP_LABELS.get(action, action)
        oma_chat_notes.add(home, platform, chat_id, "user", f'[Tapped "{label}" on the alert above]', at=at)
        oma_chat_notes.add(home, platform, chat_id, "assistant", outcome)

    try:
        await asyncio.to_thread(queue)
    except Exception:
        logger.warning("OMA could not keep an alert tap for this chat's history.", exc_info=True)


async def _closed_message(record: dict) -> str:
    """The reply to an answer for a Console alert that is no longer open: how it was answered, if known."""
    current = await asyncio.to_thread(_record, _home(), _code(record["kind"], record["key"]))
    return (current or {}).get("closed") or _CLOSED[record["kind"]]


async def _run(platform: str, chat_ids: tuple[str, ...], actor: str, action: str, code: str,
               body: str) -> ActionResult:
    home = _home()
    checked = await asyncio.to_thread(_check, home, platform, chat_ids, action, code, body)
    if isinstance(checked, ActionResult):
        return checked
    if checked["kind"] in _CONSOLE_KINDS:
        return await _answer_console(checked, actor, action, body)
    return await asyncio.to_thread(_apply, home, checked, actor, action, body)


async def act(platform: str, chat_id: str, user_name: str, action: str, code: str, body: str = "", *,
              thread_id: str = "") -> ActionResult:
    """Run ``action`` for the alert ``code`` from a chat; ``chat_id``/``thread_id`` must be a destination."""
    return await _run(platform, (str(chat_id or ""), str(thread_id or "")), _actor(user_name, platform),
                      action, code, body)


def _approve_discord_dm_sync(home: Path, chat_id: str, user_id: str, message_id: str,
                             name: str, code: str) -> ActionResult:
    from gateway.oma_notifications import OmaNotifications

    # Recheck the saved allowlist in case the operator changed or disabled the connection.
    if ("discord", user_id) not in OmaNotifications(home).settings().direct_recipients:
        return ActionResult(False, "This Discord account is no longer set up for OMA approval alerts.")
    record = _record(home, code)
    if record is None:
        return ActionResult(False, "OMA hasn't verified this approval button yet. Try again or open OMA.")
    if record["kind"] != "approval" or record.get("discord_dm_approval") != [chat_id, user_id, message_id]:
        return ActionResult(False, "This button belongs to a different OMA approval message.")
    return _apply(home, record, _actor(name, "discord"), "approve", "")


async def approve_discord_dm(chat_id: str, user_id: str, message_id: str, name: str, code: str) -> ActionResult:
    """Approve a publication from the exact Discord DM message sent to the saved recipient."""
    from gateway.config import Platform
    from gateway.delivery import resolve_delivery_transport

    runner = _RUNNER
    transport = resolve_delivery_transport(Platform.DISCORD, runner.config, runner.adapters) if runner else None
    if transport is None or transport.is_relay or not transport.adapter.is_connected:
        return ActionResult(False, "Connect Discord in OMA before approving from this chat.")
    return await asyncio.to_thread(_approve_discord_dm_sync, _home(), chat_id, user_id, message_id, name, code)


def _personal_delivery(record, platform: str) -> list:
    deliveries = record.get("personal_deliveries") if record else None
    proof = deliveries.get(platform) if isinstance(deliveries, dict) else None
    return proof if isinstance(proof, list) and len(proof) == 4 else []


def _check_personal_alert(home: Path, platform: str, chat_id: str, user_id: str, scope_id: str,
                          message_id: str, action: str, code: str, body: str) -> ActionResult | dict:
    from gateway.oma_notifications import OmaNotifications

    record = _record(home, code)
    proof = _personal_delivery(record, platform)
    if not proof or not user_id or proof[:3] != [chat_id, user_id, scope_id] or (message_id and proof[3] != message_id):
        return ActionResult(False, "OMA could not verify this alert. Use the original alert in your private chat.")
    kind = record["kind"]
    if kind not in PERSONAL_ALERT_KINDS or (action != "hint" and kind not in _ACTION_KINDS.get(action, ())):
        return ActionResult(False, "That action does not apply to this alert.")
    if record.get("closed"):
        return ActionResult(False, record["closed"], final=True)
    if action == "comment" and not body.strip():
        return ActionResult(False, "Enter your reply.")
    # A changed allowlist, a manual destination, or a disconnect revokes the automatic route.
    current = (platform, "" if platform == "whatsapp" else user_id)
    if current not in OmaNotifications(home).settings().direct_recipients:
        return ActionResult(False, "This chat is no longer set up for automatic OMA alerts.")
    return record


async def _connected_personal_chat(runner, platform: str, chat_id: str, user_id: str, scope_id: str) -> bool:
    from gateway.config import Platform
    from gateway.delivery import resolve_delivery_transport

    transport = resolve_delivery_transport(Platform(platform), runner.config, runner.adapters) if runner else None
    if transport is None or transport.is_relay or not transport.adapter.is_connected:
        return False
    if platform == "signal":
        return not scope_id and chat_id == user_id
    adapter = transport.adapter
    try:
        chat = await asyncio.wait_for(adapter.oma_notification_dm("" if platform == "whatsapp" else user_id), timeout=3)
        if platform == "slack":
            return chat == chat_id and bool(scope_id) and adapter.oma_notification_scope(chat_id) == scope_id
        return not scope_id and chat == chat_id and (platform != "whatsapp" or chat_id == user_id)
    except Exception:
        logger.debug("OMA could not verify the private alert chat on %s.", platform)
        return False


async def act_on_personal_alert(platform: str, chat_id: str, user_id: str, message_id: str, name: str,
                                action: str, code: str, body: str = "", *, scope_id: str = "") -> ActionResult:
    """Apply an action only to an alert delivered to this verified private chat and actor."""
    if platform not in PERSONAL_ALERT_PLATFORMS:
        return ActionResult(False, "This chat does not support automatic OMA actions.")
    home = _home()
    checked = await asyncio.to_thread(
        _check_personal_alert, home, platform, chat_id, user_id, scope_id, message_id, action, code, body,
    )
    if isinstance(checked, ActionResult):
        return checked
    if not await _connected_personal_chat(_RUNNER, platform, chat_id, user_id, scope_id):
        return ActionResult(False, "Reconnect this channel in OMA to act on alerts.")
    if action == "hint":
        return ActionResult(False, body)
    actor = _actor(name, platform)
    if checked["kind"] in _CONSOLE_KINDS:
        from gateway.platforms.api_server_authority_runs import console_attention_prompts

        kind = "approval" if checked["kind"] == "tool_approval" else "clarify"
        if (*checked["key"], kind) not in console_attention_prompts(_RUNNER):
            return ActionResult(False, await _closed_message(checked), final=True)
        return await _answer_console(checked, actor, action, body)
    return await asyncio.to_thread(_apply, home, checked, actor, action, body)


def _comment_prompt_sync(home: Path, platform: str, chat_ids: tuple[str, ...], code: str) -> ActionResult:
    if not _admitted(home, platform, chat_ids):
        return ActionResult(False, "This chat is not set up to act on OMA alerts.")
    record = _record(home, code)
    if record is None or record["kind"] not in _ACTION_KINDS["comment"]:
        return ActionResult(False, "This alert has expired. Open OMA to continue.")
    if record.get("closed"):
        return ActionResult(False, record["closed"], final=True)
    label = record.get("label") or code
    if record["kind"] == "input":
        return ActionResult(True, "📝 Reply to this message with the changes you want to the plan.")
    if record["kind"] == "console_input":
        return ActionResult(True, f"💬 Reply to this message with your answer to: {label}")
    return ActionResult(True, f"💬 Reply to this message with your comment on: {label}")


async def comment_prompt(platform: str, chat_id: str, code: str, *, thread_id: str = "") -> ActionResult:
    """Text for a "reply with your comment" prompt, or a refusal (``ok`` False)."""
    return await asyncio.to_thread(
        _comment_prompt_sync, _home(), platform, (str(chat_id or ""), str(thread_id or "")), code)


def _comment_label_sync(home: Path, code: str) -> str:
    record = _record(home, code)
    return str(record.get("label") or code) if record else code


async def comment_label(code: str) -> str:
    return await asyncio.to_thread(_comment_label_sync, _home(), code)


def _comment_title_sync(home: Path, code: str) -> str:
    record = _record(home, code)
    return _COMMENT_TITLES.get(record["kind"], "Reply to OMA") if record else "Reply to OMA"


async def comment_title(code: str) -> str:
    """Title for a comment box: it names what the typed text does for this alert."""
    return await asyncio.to_thread(_comment_title_sync, _home(), code)


def _reply_action(kind: str, text: str) -> str:
    """The action a plain reply to an alert of ``kind`` stands for, or ``hint``."""
    word = text.lower().rstrip(".! ")
    if kind == "approval":
        return "approve" if word in _APPROVE_WORDS else "hint"
    if kind == "tool_approval":
        return "allow" if word in _APPROVE_WORDS else "deny" if word in _DENY_WORDS else "hint"
    if kind == "incident":
        return "fix" if word in _FIX_WORDS else "hint"
    if kind == "input":
        return "confirm" if word in _CONFIRM_WORDS else "comment"
    if kind == "blocker":
        return "unblock" if word in _UNBLOCK_WORDS else "comment"
    return "comment"


_HINTS = {
    "approval": 'Reply "approve" to approve this publication (code {code}).',
    "tool_approval": 'Reply "approve" to run it once, or "deny" (code {code}).',
    "incident": 'Reply "fix" to ask Maintenance to retry this incident (code {code}).',
}


def _personal_origins(home: Path, event: MessageEvent) -> tuple[tuple[str, str, str], ...]:
    """Return candidate chat, actor, and workspace IDs from a native private reply."""
    from gateway.session_identity import identity_of

    source = event.source
    platform = source.platform.value
    if (platform not in PERSONAL_ALERT_PLATFORMS or source.chat_type != "dm" or event.internal
            or not event.allow_gateway_control or source.delivered_via_upstream_relay):
        return ()
    identity = identity_of(source)
    adapter = (getattr(_RUNNER, "adapters", None) or {}).get(source.platform)
    if (identity is None or identity.authorization_home != home or identity.runtime_home != home
            or adapter is None or identity.adapter() is not adapter):
        return ()
    if platform == "whatsapp":
        own = event.metadata.get("whatsapp_self_chat")
        return ((own, own, ""),) if isinstance(own, str) and own else ()
    if platform == "signal":
        if not source.user_id or source.chat_id != source.user_id:
            return ()
        senders = dict.fromkeys(value.lower() for value in (source.user_id, source.user_id_alt) if value)
        return tuple((sender, sender, "") for sender in senders)
    if platform == "discord" and source.user_id and not source.scope_id:
        return ((source.chat_id, source.user_id, ""),)
    if platform == "slack" and source.user_id and source.scope_id:
        return ((source.chat_id, source.user_id, source.scope_id),)
    return ()


def _reply_target(home: Path, event: MessageEvent,
                  origins: tuple[tuple[str, str, str], ...] = ()) -> Optional[tuple[str, str, str]]:
    """``(action, code, body)`` when the message answers an OMA alert, else None."""
    text = (event.text or "").strip()
    if not text:
        return None
    if match := _TYPED.fullmatch(text):
        action, code, body = match[1].lower(), match[2].lower(), (match[3] or "").strip()
        return (action, code, body) if action != "comment" or body else None
    reply_to = getattr(event, "reply_to_message_id", None)
    if not reply_to:
        return None
    source = event.source
    platform = source.platform.value
    chats = dict.fromkeys((str(source.chat_id), *(chat for chat, _, _ in origins)))
    code = next((match for chat in chats if (match := _code_for_message(home, platform, chat, str(reply_to)))), None)
    if code is None or (record := _record(home, code)) is None:
        return None
    if text.startswith(("/", "!")):
        # Treat paths and rewritten admin phrases as literal text only in a reply to a
        # verified personal alert that accepts free text.
        proof = _personal_delivery(record, platform)
        if (record["kind"] not in _ACTION_KINDS["comment"] or not proof
                or tuple(proof[:3]) not in origins or proof[3] != str(reply_to)):
            return None
        original = getattr(event, "_plaintext_gateway_command_text", None)
        if original is None and (command := event.get_command()):
            from hermes_cli.commands import resolve_command

            if resolve_command(command) is not None:
                return None
        text = (original or text).strip()
    action = _reply_action(record["kind"], text)
    if action == "hint":
        return ("hint", code, _HINTS[record["kind"]].format(code=code))
    return (action, code, text if action == "comment" else "")


async def intercept(event: MessageEvent) -> Optional[str]:
    """Handle a reply to an alert or a typed alert command; None leaves the message to the agent."""
    if getattr(event.source, "is_bot", False):
        return None
    source = event.source
    try:
        home = _home()
        origins = _personal_origins(home, event)
        target = await asyncio.to_thread(_reply_target, home, event, origins)
        if target is None:
            return None
        platform, chat_ids = source.platform.value, (str(source.chat_id or ""), str(source.thread_id or ""))
        action, code, body = target
        if platform in PERSONAL_ALERT_PLATFORMS:
            record = await asyncio.to_thread(_record, home, code)
            proof = _personal_delivery(record, platform)
            reply_to = str(event.reply_to_message_id or "")
            if proof and (
                proof[3] == reply_to
                or (not reply_to and proof[0] in (chat_ids[0], *(chat for chat, _, _ in origins))
                    and not await asyncio.to_thread(_admitted, home, platform, chat_ids))
            ):
                if tuple(proof[:3]) not in origins:
                    return "OMA could not verify this reply. Use the original alert in your private chat."
                result = await act_on_personal_alert(
                    platform, proof[0], proof[1], reply_to, source.user_name or proof[1],
                    action, code, body, scope_id=proof[2],
                )
                return result.message
        if not await asyncio.to_thread(_admitted, home, platform, chat_ids):
            return None  # not an alert chat: the message belongs to the agent
        if action == "hint":
            return body
        result = await _run(platform, chat_ids, _actor(source.user_name or source.user_id, platform), action, code, body)
    except Exception:
        logger.debug("OMA alert reply check failed.", exc_info=True)
        return None
    return result.message
