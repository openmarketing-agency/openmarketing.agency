"""Run authorized publication approvals and record blocker replies from messaging chats."""

from __future__ import annotations

from dataclasses import dataclass
import hmac
from pathlib import Path
import re
import secrets
from threading import Lock
from time import monotonic

from agent.runtime_scope import bind_profile_scope
from hermes_cli.oma_workspace.links import approval_path

_PUBLICATION_REF = re.compile(r"([a-z0-9]+(?:-[a-z0-9]+)*)/([a-f0-9]{32})")
_TASK_REF = re.compile(r"([a-z0-9][a-z0-9_-]{0,63})/([a-z0-9][a-z0-9_-]{0,63})")
_CODE = re.compile(r"[a-zA-Z0-9_-]{12}")
_CONFIRM_TTL = 600
_PREVIEW_LIMIT = 800


@dataclass(frozen=True)
class _Confirmation:
    code: str
    expires: float
    campaign: str
    publication: str
    revision: int
    schedule_version: int


class ChannelActions:
    """Keep a single, short-lived publication confirmation per authorized conversation."""

    def __init__(self, home: Path):
        self.home = home
        self._lock = Lock()
        self._pending: dict[tuple[str, ...], _Confirmation] = {}

    def approval(self, actor: tuple[str, ...], args: list[str], console_url: str) -> str:
        if len(args) != 2:
            return "Use /approval review <campaign/publication> or /approval confirm <code>."
        verb, value = args
        if verb == "review" and len(value) <= 97 and (ref := _PUBLICATION_REF.fullmatch(value)):
            return self._review(actor, *ref.groups(), console_url)
        if verb == "confirm" and _CODE.fullmatch(value):
            return self._confirm(actor, value)
        return "Use /approval review <campaign/publication> or /approval confirm <code>."

    def _review(self, actor: tuple[str, ...], campaign: str, publication: str, console_url: str) -> str:
        from hermes_cli.oma_campaigns.publications import review_pending_publication

        preview = review_pending_publication(self.home, campaign, publication)
        if preview.get("kind") in ("directory-listing", "product-launch", "pull-request") and len(preview["content"]["text"]) > _PREVIEW_LIMIT:
            suffix = f" {console_url}{approval_path(campaign, publication)}" if console_url else ""
            what = {"product-launch": "product launch", "pull-request": "pull request"}.get(
                str(preview.get("kind", "")), "directory submission")
            return f"Open Approvals in OMA to review the full {what} and attachments." + suffix
        now = monotonic()
        item = _Confirmation(
            secrets.token_urlsafe(9), now + _CONFIRM_TTL, campaign, publication,
            preview["revision"], preview["schedule_version"],
        )
        message = _review_message(preview, item, console_url)
        with self._lock:
            self._pending = {key: value for key, value in self._pending.items() if value.expires > now}
            self._pending[actor] = item
        return message

    def _confirm(self, actor: tuple[str, ...], code: str) -> str:
        from hermes_cli.oma_campaigns.publications import approve_publication

        with self._lock:
            item = self._pending.get(actor)
            if item is None or item.expires <= monotonic() or not hmac.compare_digest(item.code, code):
                return "That confirmation is invalid or expired. Review the publication again with /approval."
            del self._pending[actor]

        result = approve_publication(
            self.home, item.campaign, item.publication, item.revision, _author(actor),
            schedule_version=item.schedule_version, require_pending=True,
        )
        if result["task_id"]:
            return f"Approved revision {item.revision}. The publisher task was queued."
        return f"Approved revision {item.revision}. The workspace will retry queuing the publisher task."

    def blocker(self, actor: tuple[str, ...], args: list[str]) -> str:
        from hermes_cli.oma_workspace.server import update_workspace_task

        if len(args) != 3 or args[0] != "reply" or not (ref := _TASK_REF.fullmatch(args[1])):
            return "Use /blockers reply <board/task> <message>."
        body = args[2].strip()
        if not body or len(body) > 4000 or "\x00" in body:
            return "Enter a blocker reply of 1 to 4,000 characters."
        with bind_profile_scope(self.home, hydrate_secrets=False):
            update_workspace_task(
                *ref.groups(), {"action": "comment", "author": _author(actor), "body": body},
                require_blocked=True,
            )
        return "Reply added to the blocked task."


def _author(actor: tuple[str, ...]) -> str:
    return f"{actor[0]}:{actor[-1]}"


def _review_message(preview: dict, item: _Confirmation, console_url: str) -> str:
    from hermes_cli.oma_workspace.attention import _chat_text

    content = preview["content"]
    account = preview.get("account") or {}
    target = preview.get("target") or {}
    destination = _chat_text(account.get("id"), 140)
    platform = _chat_text(preview.get("platform"), 40)
    lines = [f"Review {item.campaign}/{item.publication} · revision {item.revision}",
             f"Destination: {platform} · {destination}"]
    if target:
        if preview.get("kind") in ("directory-listing", "product-launch"):
            lines.append("Product website: " + _chat_text(target.get("url"), 160))
        elif preview.get("kind") == "pull-request":
            lines.append("Repository: " + _chat_text(f"{target.get('url')} · into {target.get('id')}", 160))
        else:
            lines.append("Reply target: " + _chat_text(target.get("id") or target.get("url"), 160))
    scheduled = preview.get("scheduled_at")
    lines.append(f"Release: {_chat_text(scheduled, 64)}" if scheduled else "Release: after approval")
    if title := _chat_text(content.get("title"), 120):
        lines.append(f"Title: {title}")
    if body := _chat_text(content.get("text"), _PREVIEW_LIMIT):
        lines.append(f"Preview: {body}")
    if console_url:
        lines.append(f"Full review: {console_url}{approval_path(item.campaign, item.publication)}")
    elif len(content.get("text", "")) > _PREVIEW_LIMIT or content.get("media"):
        lines.append("Open Approvals in OMA to review the full content and attachments.")
    if terms := preview.get("directory_terms_url"):
        lines.append("Approving this submission accepts the directory terms at " + _chat_text(terms, 160))
    lines.append(f"To approve this revision, send /approval confirm {item.code} within 10 minutes.")
    return "\n".join(lines)
