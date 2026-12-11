"""Deliver OMA alerts and serve attention lists through the gateway command handlers."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, replace
import hashlib
from itertools import groupby
import json
import logging
import os
from pathlib import Path
import re
import sqlite3
from typing import TYPE_CHECKING
from urllib.parse import urlsplit

from agent.runtime_scope import bind_profile_scope
from agent.secret_scope import load_env_file
from gateway.config import Platform
from gateway.config_loader import load_legacy_gateway_json
from gateway.delivery import looks_like_telegram_private_chat_id, resolve_delivery_transport
from gateway.oma_alert_actions import PERSONAL_ALERT_KINDS, PERSONAL_ALERT_PLATFORMS, bind_runner, build_alert, remember_alert
from gateway.session_identity import identity_of
from hermes_cli.oma_workspace.links import valid_console_url as _console_url
from hermes_cli.config import FailedConfigRead, cfg_get, read_raw_config_readonly
from hermes_cli.managed_scope import load_managed_config, load_managed_env
from hermes_cli.oma_workspace.channel_actions import ChannelActions
from hermes_cli.oma_workspace.channels import CONNECTION_FIELDS, USER_IDS, _enabled_override
from hermes_cli.oma_workspace.paths import managed_path
# The managed config is read by ruamel (hermes_yaml), so its parse error is ruamel's, not PyYAML's.
from hermes_yaml import YAMLError
from utils import atomic_json_write

if TYPE_CHECKING:
    from hermes_cli.oma_workspace.attention import AlertKind, AttentionItem, AttentionKind

logger = logging.getLogger(__name__)
_PLATFORMS = frozenset(("telegram", "slack", "whatsapp_cloud", "whatsapp", "discord", "signal", "google_chat"))
_PERSONAL_BOTS = ("telegram", "discord", "slack", "signal")
_ACTION_KINDS = frozenset(("approval", "blocker"))
_CONSOLE_KINDS = ("console_input", "tool_approval")
_KINDS: tuple[AlertKind, ...] = ("approval", "blocker", "incident", "input", "launch", *_CONSOLE_KINDS)
# Informational alerts: nothing to act on, so no alert code is kept for replies.
_INFO_KINDS = frozenset(("launch",))
_ACTION_DM_REQUIRED = "Use an OMA-authorized direct chat for this action."
_INTERVAL = 15
_SEND_TIMEOUT = 12
# How much of a notice fits in one message with buttons, before the adapter's escaping (HTML on Telegram,
# Markdown on Discord, mrkdwn on Slack) adds to it: 4096, 2000, 3000 and 1024 characters at most.
_BUTTON_TEXT_LIMIT = {"telegram": 3600, "discord": 1800, "slack": 2700, "whatsapp_cloud": 1000}
_ALERT_LIMIT = 10
_PAGE_SIZE = 4


def _alert_console_url(raw: dict) -> str:
    """The Console address for alert links: the stack's ``OMA_CONSOLE_URL``, else the configured one
    (the same order as ``hermes_cli.oma_workspace.links``)."""
    return _console_url(os.environ.get("OMA_CONSOLE_URL", "")) or _console_url(raw.get("console_url"))


def _identifier(value: object) -> str:
    if isinstance(value, str) and 0 < len(value) <= 320 and all(ch.isprintable() and not ch.isspace() for ch in value):
        return value
    return ""


@dataclass(frozen=True)
class Destination:
    platform: str
    chat_id: str
    thread_id: str = ""
    scope_id: str = ""
    user_id: str = ""
    allow_actions: bool = False
    automatic: bool = False

    @classmethod
    def parse(cls, row: object) -> Destination | None:
        if not isinstance(row, dict):
            return None
        platform, chat_id = _identifier(row.get("platform")), _identifier(row.get("chat_id"))
        optional = tuple(_identifier(row.get(key)) for key in ("thread_id", "scope_id", "user_id"))
        if platform not in _PLATFORMS or not chat_id:
            return None
        if any(key in row and not value for key, value in zip(("thread_id", "scope_id", "user_id"), optional)):
            return None
        return cls(platform, chat_id, *optional, allow_actions=row.get("allow_actions") is True
                   and 0 < len(optional[-1]) <= 100)

    def admits(self, source) -> bool:
        return (
            source.chat_type == "dm"
            and bool(self.user_id)
            and self.user_id == source.user_id
            and self.platform == source.platform.value
            and self.chat_id == source.chat_id
            and (not self.thread_id or self.thread_id == source.thread_id)
            and (not self.scope_id or self.scope_id == source.scope_id)
        )

    def receipt(self, kind: AlertKind, item: AttentionItem) -> str:
        # Destination routing identifies a send. Changing the reader does not repeat an alert.
        payload = (self.platform, self.chat_id, self.thread_id, self.scope_id, kind, item.key)
        if kind in _ACTION_KINDS and self.has_private_details():
            payload += ("private-details",)
        if self.discord_dm_approval(kind):
            # Give pending approvals that previously went out as text a button once.
            payload += ("discord-dm-approval",)
        if self.personal_actions(kind):
            payload += ("personal-actions", self.user_id)
        return hashlib.sha256(json.dumps(payload).encode()).hexdigest()

    def discord_dm_approval(self, kind: AlertKind) -> bool:
        return kind == "approval" and self.automatic and self.platform == "discord" and bool(self.user_id)

    def personal_actions(self, kind: AlertKind) -> bool:
        # Previously sent Discord publication buttons keep their own receipt and action binding.
        return (self.automatic and self.platform in PERSONAL_ALERT_PLATFORMS and kind in PERSONAL_ALERT_KINDS
                and not self.discord_dm_approval(kind)
                and (self.platform != "slack" or bool(self.scope_id)))

    def has_private_details(self) -> bool:
        # A Telegram DM is addressed by the recipient's own user ID.
        return (self.platform == "telegram" and self.allow_actions and not self.scope_id
                and self.chat_id == self.user_id and looks_like_telegram_private_chat_id(self.chat_id))

    @property
    def actionable(self) -> bool:
        # Telegram's fixed user-to-chat mapping is checked again when handling the alert action.
        return not self.automatic or self.platform == "telegram"


@dataclass(frozen=True)
class Settings:
    console_url: str
    destinations: tuple[Destination, ...]
    enabled: bool = True
    direct_recipients: tuple[tuple[str, str], ...] = ()


def _console_alerts(runner) -> dict[str, list[AttentionItem]]:
    """Console prompts as alerts: what the agent wants to run, or what it asked, so a chat can answer."""
    from gateway.platforms.api_server_authority_runs import console_attention_details
    from hermes_cli.oma_workspace.attention import AttentionItem, _chat_block, _chat_text

    items = {kind: [] for kind in _CONSOLE_KINDS}
    for run_id, prompt_id, generation, kind, prompt in console_attention_details(runner):
        key = (run_id, prompt_id, generation)
        if kind == "approval":
            items["tool_approval"].append(AttentionItem(
                key, _chat_text(prompt.get("description"), 300) or "An agent wants to run a command.",
                "/dashboard", _chat_block(prompt.get("command"), 600)))
        else:
            choices = prompt.get("choices") if isinstance(prompt.get("choices"), list) else []
            items["console_input"].append(AttentionItem(
                key, _chat_block(prompt.get("question"), 600) or "An agent asked a question.", "/dashboard",
                choices=tuple(filter(None, (_chat_text(choice, 300) for choice in choices[:10])))))
    return items


def _personal_recipients(home: Path, raw: dict, managed: dict, rows: list) -> tuple[tuple[str, str], ...]:
    """Read the sole explicitly allowed recipient for each saved personal bot."""
    if (raw.get("auto_direct_messages", True) is not True
            or managed.get("auto_direct_messages", True) is not True
            or "destinations" in managed):
        return ()
    # A manual destination takes precedence even if its fields currently fail validation.
    custom = {row["platform"] for row in rows if isinstance(row, dict) and isinstance(row.get("platform"), str)}
    telegram_dm = managed.get("auto_telegram_dm", raw.get("auto_telegram_dm"))
    if telegram_dm is not None and telegram_dm is not True:
        custom.add("telegram")
    env = load_env_file(managed_path(home, ".env"))
    managed_env = load_managed_env()
    recipients = []
    for platform in _PERSONAL_BOTS:
        fields = (key for key, _ in CONNECTION_FIELDS[platform].values())
        if platform in custom or not all(env.get(key) and managed_env.get(key, env[key]) == env[key] for key in fields):
            continue
        key = f"{platform.upper()}_ALLOWED_USERS"
        saved = env.get(key, "")
        if managed_env.get(key, saved) != saved:
            continue  # A local connection must not override an administrator's access policy.
        users = {user.strip() for user in saved.split(",")}
        if len(users) == 1:
            (user_id,) = users
            if re.fullmatch(USER_IDS[platform], user_id):
                recipients.append((platform, user_id.lower() if platform == "signal" else user_id))
    if "whatsapp" not in custom:
        # The connected bridge supplies its own identity for Message yourself.
        recipients.append(("whatsapp", ""))
    return tuple(recipients)


class OmaNotifications:
    def __init__(self, home: Path):
        self.home = home
        self.actions = ChannelActions(home)

    def settings(self) -> Settings:
        with bind_profile_scope(self.home, hydrate_secrets=False):
            config = read_raw_config_readonly()
            if isinstance(config, FailedConfigRead):
                return Settings("", (), enabled=False)
            try:
                managed = load_managed_config(strict=True)
            except (OSError, ValueError, YAMLError):
                return Settings("", (), enabled=False)
            policy = cfg_get(managed, "gateway", "oma_notifications", default={})
            if not isinstance(policy, dict) or policy.get("enabled", True) is not True:
                return Settings("", (), enabled=False)
            gateway = config.get("gateway", {})
            raw = gateway.get("oma_notifications", {}) if isinstance(gateway, dict) else None
            if not isinstance(raw, dict) or raw.get("enabled", True) is not True:
                return Settings("", (), enabled=False)
            rows = policy.get("destinations", raw.get("destinations", []))
            if not isinstance(rows, list):
                return Settings("", (), enabled=False)
            destinations = tuple(dict.fromkeys(
                target for row in rows if (target := Destination.parse(row)) is not None
            ))
            recipients = _personal_recipients(self.home, raw, policy, rows)
            if recipients:
                legacy = load_legacy_gateway_json(self.home)
                recipients = tuple(
                    (platform, user_id) for platform, user_id in recipients
                    if _enabled_override(config, legacy, platform) is not False
                    and _enabled_override(managed, {}, platform) is not False
                )
            # Telegram uses the user ID as the private chat ID, so its existing alert actions
            # can continue to check the current recipient without calling the bot API.
            destinations += tuple(
                Destination(platform, user_id, user_id=user_id, automatic=True)
                for platform, user_id in recipients if platform == "telegram"
            )
            return Settings(_alert_console_url(raw), destinations,
                            direct_recipients=tuple(recipient for recipient in recipients if recipient[0] != "telegram"))

    def sends_alerts_to(self, source) -> bool:
        """Whether OMA alerts reach the chat ``source`` came from: a destination, or the private chat of an
        automatic recipient. Such a chat needs no home channel."""
        settings = self.settings()
        if not settings.enabled or source.platform is None:
            return False
        platform = source.platform.value
        if any(target.platform == platform and target.chat_id == source.chat_id
               and (not target.thread_id or target.thread_id == source.thread_id) for target in settings.destinations):
            return True
        user_id = str(source.user_id or "")
        user_id = user_id.lower() if platform == "signal" else user_id
        # The WhatsApp bridge's recipient ("Message yourself") has no user ID, so it never matches here.
        return source.chat_type == "dm" and bool(user_id) and (platform, user_id) in settings.direct_recipients

    def command(self, event, kind: AttentionKind) -> str:
        """Handle a command after normal gateway user admission and slash access checks."""
        identity = identity_of(event.source)
        if (identity is None or event.internal or event.source.is_bot or identity.authorization_home != self.home
                or identity.runtime_home != self.home):
            return "OMA attention commands require a user connected to the default OMA Agent."
        try:
            settings = self.settings()
            if not settings.enabled:
                return "OMA attention commands are disabled for this Agent."
            admitted = [target for target in settings.destinations if target.admits(event.source)]
            can_act = any(target.allow_actions for target in admitted)
            args = event.get_command_args().strip()
            if args and not args.isdecimal():
                if not admitted:
                    return _ACTION_DM_REQUIRED
                if not can_act and not (kind == "blocker" and args.split(maxsplit=1)[0] == "show"):
                    return "This chat has read-only access to OMA. Use the console to take action."
                return self._run_action(event, kind, settings.console_url)
            if args and (not args.isascii() or len(args) > 6 or int(args) < 1):
                return f"Use /{event.get_command()} [page]."
            page = int(args) if args else 1
            from hermes_cli.oma_workspace.attention import read_attention

            items, partial = read_attention(self.home, kind)
        except (OSError, sqlite3.Error, ValueError):
            return "OMA could not load this list. Please try again."
        return _format_list(kind, items, partial, page, settings.console_url, can_act, bool(admitted))

    def _run_action(self, event, kind: AttentionKind, console_url: str) -> str:
        from hermes_cli.oma_campaigns.publications import PublicationError
        from hermes_cli.oma_workspace.attention import _chat_text, show_blocker
        from hermes_cli.oma_workspace.errors import WorkspaceError

        source = event.source
        actor = (source.platform.value, source.scope_id or "", source.chat_id,
                 source.thread_id or "", source.user_id)
        # Preserve punctuation and newlines in blocker replies.
        raw = event.text.strip().split(maxsplit=1)[1]
        try:
            if kind == "approval":
                return self.actions.approval(actor, raw.split(), console_url)
            if raw.split(maxsplit=1)[0] == "show":
                return show_blocker(self.home, raw.split())
            return self.actions.blocker(actor, raw.split(maxsplit=2))
        except (PublicationError, WorkspaceError) as exc:
            return _chat_text(str(exc), 200)
        except (OSError, sqlite3.Error, ValueError):
            return "Could not confirm the OMA action. Refresh the list and check its current state."

    def _receipts(self) -> tuple[Path, set[str]]:
        path = managed_path(self.home, "oma", "attention-receipts.json")
        try:
            receipts = json.loads(path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            receipts = []
        if not isinstance(receipts, list) or any(not isinstance(value, str) for value in receipts):
            raise ValueError("Invalid OMA attention receipt file.")
        return path, set(receipts)

    async def tick(self, runner) -> None:
        settings = await asyncio.to_thread(self.settings)
        connected = [
            (platform, user_id, transport.adapter)
            for platform, user_id in settings.direct_recipients
            if (transport := resolve_delivery_transport(Platform(platform), runner.config, runner.adapters)) is not None
            and not transport.is_relay and transport.adapter.is_connected
        ]
        if not settings.destinations and not connected:
            return
        from hermes_cli.oma_workspace.attention import read_attention

        path, receipts = await asyncio.to_thread(self._receipts)
        resolved = not connected
        console_items = None
        for kind in _KINDS:
            try:
                if kind in _CONSOLE_KINDS:
                    if console_items is None:
                        console_items = _console_alerts(runner)
                    items = console_items[kind]
                else:
                    items, partial = await asyncio.to_thread(read_attention, self.home, kind, for_notification=True)
                    if partial:
                        logger.warning("OMA %s notification scan could not read every source.", kind)
                if items and not resolved:
                    private_targets = await asyncio.gather(*(
                        self._personal_destination(platform, user_id, adapter) for platform, user_id, adapter in connected
                    ))
                    settings = replace(settings, destinations=settings.destinations + tuple(filter(None, private_targets)))
                    resolved = True
                await self._deliver(runner, kind, items, settings, path, receipts)
            except (OSError, sqlite3.Error, ValueError):
                logger.warning("OMA %s notification scan could not finish.", kind)

    async def _personal_destination(self, platform: str, user_id: str, adapter) -> Destination | None:
        if platform == "signal":
            return Destination(platform, user_id, user_id=user_id, automatic=True)
        resolve_dm = getattr(adapter, "oma_notification_dm", None)
        if not callable(resolve_dm):
            return None
        try:
            chat_id = _identifier(await asyncio.wait_for(resolve_dm(user_id), timeout=_SEND_TIMEOUT))
            scope_id = _identifier(adapter.oma_notification_scope(chat_id)) if chat_id and platform == "slack" else ""
        except Exception:
            logger.debug("OMA could not resolve a private alert chat on %s.", platform)
            return None
        return Destination(platform, chat_id, scope_id=scope_id, user_id=user_id, automatic=True) if chat_id else None

    async def _deliver(self, runner, kind, items, settings, path, receipts) -> None:
        if not items:
            return
        for target in settings.destinations:
            sent = 0
            for item in items:
                receipt = target.receipt(kind, item)
                if receipt in receipts:
                    continue
                sent_id = await self._send_alert(runner, target, kind, item, settings.console_url)
                if sent_id is None:
                    break
                discord_dm = target.discord_dm_approval(kind)
                personal = target.personal_actions(kind)
                if kind not in _INFO_KINDS and not item.operator_handoff and (target.actionable or discord_dm or personal):
                    await asyncio.to_thread(
                        remember_alert, self.home, kind, item, target.platform, target.chat_id, sent_id,
                        discord_dm_user=target.user_id if discord_dm else "",
                        personal_recipient=(target.user_id or target.chat_id, target.scope_id) if personal else None,
                    )
                if item.image_url:
                    await self._send_image(runner, target, item.image_url)
                receipts.add(receipt)
                await asyncio.to_thread(atomic_json_write, path, sorted(receipts), mode=0o600)
                sent += 1
                if sent >= _ALERT_LIMIT:
                    break

    def _route(self, runner, target: Destination):
        from gateway.run import _interim_metadata

        platform = Platform(target.platform)
        transport = resolve_delivery_transport(platform, runner.config, runner.adapters)
        if transport is None:
            return None
        # Relay must carry explicit recipient provenance across a restart.
        if transport.is_relay and (target.automatic or not (target.user_id or target.scope_id)):
            return None
        if target.automatic and not transport.adapter.is_connected:
            return None
        metadata = runner._thread_metadata_for_target(
            platform, target.chat_id, target.thread_id or None, adapter=transport.adapter,
        )
        metadata = _interim_metadata(metadata)
        metadata["non_conversational"] = True
        if target.automatic and platform == Platform.WHATSAPP:
            metadata["oma_whatsapp_self_chat"] = True
        if target.user_id:
            metadata["user_id"] = target.user_id
        if target.scope_id:
            metadata["scope_id"] = target.scope_id
        return platform, transport, metadata

    async def _send_alert(self, runner, target: Destination, kind: AlertKind,
                          item: AttentionItem, url: str) -> str | None:
        """Send with native buttons when the adapter has them; returns the message id ("" if unknown) or None."""
        try:
            if (route := self._route(runner, target)) is None:
                return None
            platform, transport, metadata = route
            native = getattr(transport.adapter, "send_oma_alert", None)
            discord_dm = target.discord_dm_approval(kind)
            personal = target.personal_actions(kind)
            if discord_dm:
                if not callable(native):
                    return None
                metadata["oma_discord_dm_approval"] = True
            if personal:
                metadata["oma_personal_alert"] = True
            details = ""
            if kind in _ACTION_KINDS and (target.has_private_details() or personal) and not transport.is_relay:
                details = await asyncio.to_thread(self._private_details, kind, item)
                if details is None:
                    return None  # Refresh a stale snapshot before sending the corresponding controls.
                if details:
                    # The normal text path can split a long draft or deliver it as a file.
                    detail_send = await asyncio.wait_for(
                        transport.send(platform, target.chat_id, details, metadata), timeout=_SEND_TIMEOUT,
                    )
                    if getattr(detail_send, "success", False) is not True:
                        return None
            alert = build_alert(kind, item, url, details_above=bool(details))
            if not alert.buttons or not (target.actionable or discord_dm or personal):
                # Informational alerts don't grant permission to act on a new source or route.
                send = transport.send(platform, target.chat_id, alert.text, metadata)
            elif not transport.is_relay and callable(native):
                if len(alert.button_text) > _BUTTON_TEXT_LIMIT.get(platform.value, len(alert.button_text)):
                    # A cut notice would lose its end, such as the last choices: the whole text goes first on
                    # the text path, which splits it, and the buttons follow under its heading.
                    lead = await asyncio.wait_for(
                        transport.send(platform, target.chat_id, alert.text, metadata), timeout=_SEND_TIMEOUT)
                    if getattr(lead, "success", False) is not True:
                        return None
                    alert = alert.under_heading()
                send = native(target.chat_id, alert, metadata=metadata)
            else:
                send = transport.send(platform, target.chat_id, alert.plain_text, metadata)
            result = await asyncio.wait_for(send, timeout=_SEND_TIMEOUT)
            if getattr(result, "success", False) is not True:
                return None
            sent_id = str(getattr(result, "message_id", None) or "")
            if personal and platform == Platform.SIGNAL and not sent_id:
                # Signal quotes use signal-cli's send timestamp instead of SendResult.message_id.
                response = getattr(result, "raw_response", None)
                timestamp = response.get("timestamp") if isinstance(response, dict) else None
                if type(timestamp) is int and timestamp > 0:
                    sent_id = str(timestamp)
            return None if (discord_dm or personal) and not sent_id else sent_id
        except Exception:
            logger.debug("OMA alert send failed on %s.", target.platform)
            return None

    def _private_details(self, kind: AttentionKind, item: AttentionItem) -> str | None:
        from hermes_cli.oma_campaigns.publications import PublicationError, review_pending_publication
        from hermes_cli.oma_workspace.attention import detail_text, read_blocker, readable_text
        from hermes_cli.oma_workspace.errors import WorkspaceError

        collection, key, revision = item.key
        try:
            if kind == "blocker":
                event_id, detail = read_blocker(self.home, collection, key, 1)
                return detail if event_id == revision else None
            review = review_pending_publication(self.home, collection, key)
            if review["revision"] != revision or review["schedule_version"] != item.schedule_version:
                return None
            content = review["content"]
            account = review.get("account") or {}
            target = review.get("target") or {}
            platform = detail_text(review.get("platform") or "")
            destination = detail_text(account.get("handle") or account.get("name") or account.get("id") or "")
            release = review["scheduled_at"] or "After approval"
            lines = [f"{item.label} · revision {revision}",
                     f"Destination: {platform} · {destination}", f"Release time: {release}"]
            if target:
                draft_kind = review.get("kind")
                label = ("Product website" if draft_kind in ("directory-listing", "product-launch")
                         else "Repository" if draft_kind == "pull-request" else "Reply target")
                place = target.get("url") or target.get("id") or ""
                if draft_kind == "pull-request":
                    place = f"{place} · into {target.get('id', '')}"
                lines.append(f"{label}: " + detail_text(place))
            if terms := review.get("directory_terms_url"):
                lines.append("Approving accepts the directory terms at " + detail_text(terms))
            if content.get("media"):
                lines.append(f"Attachments: {len(content['media'])} · review all attachments in OMA.")
            return "\n".join([*lines, "", detail_text(readable_text(content["text"]))])
        except (PublicationError, WorkspaceError) as exc:
            if exc.status == 409:
                return None
            if exc.status == 404:
                return ""  # Older workspace records may not have the full revision.
            raise

    async def _send_image(self, runner, target: Destination, image_url: str) -> None:
        # Best effort: the text alert already went out, so a missing preview never repeats it.
        try:
            if (route := self._route(runner, target)) is None:
                return
            _, transport, metadata = route
            send_image = getattr(transport.adapter, "send_image", None)
            if transport.is_relay or not callable(send_image):
                return
            await asyncio.wait_for(send_image(target.chat_id, image_url, metadata=metadata), timeout=_SEND_TIMEOUT)
        except Exception:
            logger.debug("OMA alert image send failed on %s.", target.platform)

    async def run(self, runner) -> None:
        bind_runner(runner)
        while runner._running:
            try:
                with runner._standalone_launch_scope():
                    await self.tick(runner)
            except (OSError, sqlite3.Error, ValueError):
                logger.warning("OMA notification delivery state is unavailable.")
            await runner._sleep_between_ticks(_INTERVAL)


def _format_list(kind, items, partial, page, url, can_act, can_view_details) -> str:
    if kind == "blocker":
        return _format_blockers(items, partial, page, url, can_view_details)
    start = (page - 1) * _PAGE_SIZE
    visible = items[start:start + _PAGE_SIZE]
    lines = ["Pending approvals"]
    if not visible:
        if items:
            lines.append("No items on this page.")
        else:
            lines.append("Some records could not be read." if partial else "None.")
    for item in visible:
        lines.append("• " + item.label)
        if can_act:
            ref = "/".join(item.key[:2])
            lines.append(f"/approval review {ref}")
        if url:
            lines.append(url + item.path)
    if partial and visible:
        lines.append("Some records could not be read. This list may be incomplete.")
    if start + _PAGE_SIZE < len(items):
        lines.append(f"More items · /approval {page + 1}")
    return "\n".join(lines)


def _format_blockers(items: list[AttentionItem], partial: bool, page: int, url: str, can_view_details: bool) -> str:
    total = len(items)
    pages = (total + _PAGE_SIZE - 1) // _PAGE_SIZE
    sections = [f"**Blocked tasks ({total})**"]
    if not total:
        return "\n\n".join([*sections, "Some boards could not be read." if partial else "No blocked tasks."])
    if page > pages:
        return "\n\n".join([*sections, f"No tasks on this page. Open `/blockers {pages}` to see the last page."])
    if pages > 1:
        sections.append(f"Page {page} of {pages}")
    start = (page - 1) * _PAGE_SIZE
    for _, board_items in groupby(items[start:start + _PAGE_SIZE], key=lambda item: item.key[0]):
        tasks = list(board_items)
        sections.append(f"**{tasks[0].board_name}**")
        for task in tasks:
            row = [f"**{task.list_label}**", task.list_reason]
            if can_view_details:
                ref = "/".join(task.key[:2])
                row.append(f"`/blockers show {ref}`")
            if url:
                row.append(f"[Open in OMA]({url + task.path})")
            sections.append("\n".join(row))
    if partial:
        sections.append("Some boards could not be read. This list may be incomplete.")
    if page > 1:
        sections.append(f"Previous · `/blockers {page - 1}`")
    if page < pages:
        sections.append(f"Next · `/blockers {page + 1}`")
    return "\n\n".join(sections)
