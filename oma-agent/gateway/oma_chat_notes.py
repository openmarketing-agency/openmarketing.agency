"""Write what OMA posted in a direct chat outside the agent's turns into that chat's history.

OMA alerts, the replies people send to them and what those replies did reach a chat without passing
through the agent, so its history would not show them. Each one is queued here for its chat, and the
chat's next turn writes the queue into its session before it loads the history, in the order the
person saw the messages.
"""

from __future__ import annotations

import asyncio
import json
import logging
from pathlib import Path
import threading
import time
from typing import Any, Optional

from utils import atomic_json_write

logger = logging.getLogger(__name__)

_LOCK = threading.Lock()
_PER_CHAT = 40  # newest messages kept for a chat that has not written in a while
_MAX_AGE = 7 * 24 * 3600  # older messages no longer explain the next turn
_ROLES = ("user", "assistant")


def _path(home: Path) -> Path:
    from hermes_cli.oma_workspace.paths import managed_path

    return managed_path(home, "oma", "chat-notes.json")


def _chat(platform: str, chat_id: str) -> str:
    return f"{platform}:{chat_id}"


def _load(home: Path) -> dict:
    try:
        data = json.loads(_path(home).read_text(encoding="utf-8"))
    except (FileNotFoundError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _fresh(notes: Any, now: float) -> list[dict]:
    if not isinstance(notes, list):
        return []
    return [note for note in notes
            if isinstance(note, dict) and note.get("role") in _ROLES and isinstance(note.get("content"), str)
            and isinstance(note.get("at"), (int, float)) and now - note["at"] < _MAX_AGE]


def add(home: Path, platform: str, chat_id: str, role: str, content: str, *, at: Optional[float] = None) -> None:
    """Queue one message for a direct chat's history: ``assistant`` for what OMA sent, ``user`` for a reply."""
    content = (content or "").strip()
    if role not in _ROLES or not content or not platform or not chat_id:
        return
    now = time.time()
    chat = _chat(platform, str(chat_id))
    with _LOCK:
        data = {key: notes for key, value in _load(home).items() if (notes := _fresh(value, now))}
        notes = [*data.get(chat, []), {"role": role, "content": content, "at": now if at is None else at}]
        data[chat] = notes[-_PER_CHAT:]
        atomic_json_write(_path(home), data, mode=0o600)


def take(home: Path, platform: str, chat_id: str) -> list[dict]:
    """Remove a chat's queued messages and return them oldest first."""
    chat = _chat(platform, str(chat_id))
    with _LOCK:
        data = _load(home)
        if chat not in data:
            return []
        notes = data.pop(chat)
        atomic_json_write(_path(home), data, mode=0o600)
    return sorted(_fresh(notes, time.time()), key=lambda note: note["at"])


def alert_home(source: Any) -> Optional[Path]:
    """The home whose alerts reach this direct chat, or None.

    The default Agent sends the alerts, so only a direct chat routed to it shares their queue."""
    from gateway.session_identity import identity_of
    from hermes_constants import get_routing_process_hermes_home

    if getattr(source, "chat_type", None) != "dm" or not getattr(source, "chat_id", None):
        return None
    home = get_routing_process_hermes_home()
    identity = identity_of(source)
    if identity is None or identity.authorization_home != home or identity.runtime_home != home:
        return None
    return home


async def note_exchange(source: Any, said: str, answer: str, *, at: float) -> None:
    """Queue a message OMA answered outside a turn in a direct chat, and the answer, for the chat's history."""
    home = alert_home(source)
    if home is None:
        return
    platform, chat_id = source.platform.value, str(source.chat_id)

    def queue() -> None:
        add(home, platform, chat_id, "user", said, at=at)
        add(home, platform, chat_id, "assistant", answer)

    try:
        await asyncio.to_thread(queue)
    except Exception:
        logger.warning("OMA could not keep an alert reply for this chat's history.", exc_info=True)


async def write(runner: Any, source: Any, session_id: str) -> None:
    """Write a direct chat's queued messages into its session; call before the turn loads its history."""
    home = alert_home(source)
    if home is None or not session_id:
        return
    try:
        notes = await asyncio.to_thread(take, home, source.platform.value, str(source.chat_id))
        for note in notes:
            await runner.async_session_store.append_to_transcript(
                session_id, {"role": note["role"], "content": note["content"], "timestamp": note["at"]})
    except Exception:
        logger.warning("OMA could not add its alerts to this chat's history.", exc_info=True)
