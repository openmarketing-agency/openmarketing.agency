"""Manage the default gateway's messaging credentials and chat-to-profile routes for OMA.

The private API only projects connection status and presence flags for credentials.
"""

from io import StringIO
import json
import os
from pathlib import Path
import re
import stat

from dotenv import dotenv_values
from dotenv.parser import parse_stream

from gateway.channel_directory import load_directory
from gateway.config_loader import load_legacy_gateway_json
from gateway.profile_routing import _whatsapp_user_chat_ids_match
from gateway.status import profile_platforms_from_multiplexer, read_runtime_status, resolve_gateway_liveness
from hermes_cli import managed_scope
from hermes_cli.config import (
    _env_write_lock, _quote_env_value, _write_env_lines, cfg_get, is_managed,
    require_env_writable, require_readable_config_before_write,
)
from hermes_cli.config_backend import write_config_key
from hermes_cli.profiles import validate_profile_name
from hermes_constants import named_profile_is_live, reset_hermes_home_override, set_hermes_home_override

from .paths import managed_path


ROUTABLE_PLATFORMS = ("telegram", "slack", "whatsapp_cloud", "whatsapp")
SIGNAL_NUMBER = r"\+[1-9][0-9]{1,14}"
SIGNAL_URL = r"http://(?:localhost|127\.0\.0\.1|\[::1\]):([0-9]{1,5})/?"
GOOGLE_CHAT_SUBSCRIPTION = r"projects/([a-z][a-z0-9-]{4,28}[a-z0-9])/subscriptions/[A-Za-z][A-Za-z0-9._~+%-]{2,254}"
GOOGLE_KEY_ENV = "GOOGLE_CHAT_SERVICE_ACCOUNT_JSON"
GOOGLE_TOKEN_URI = "https://oauth2.googleapis.com/token"
CONNECTION_FIELDS = {
    "telegram": {
        "botToken": ("TELEGRAM_BOT_TOKEN", r"[1-9][0-9]{4,19}:[A-Za-z0-9_-]{20,128}"),
    },
    "slack": {
        "botToken": ("SLACK_BOT_TOKEN", r"xoxb-[A-Za-z0-9-]{1,4091}"),
        "appToken": ("SLACK_APP_TOKEN", r"xapp-[A-Za-z0-9-]{1,4091}"),
    },
    "discord": {
        "botToken": ("DISCORD_BOT_TOKEN", r"[A-Za-z0-9_.-]{20,512}"),
    },
    "signal": {
        "httpUrl": ("SIGNAL_HTTP_URL", SIGNAL_URL),
        "account": ("SIGNAL_ACCOUNT", SIGNAL_NUMBER),
    },
    "google_chat": {
        "subscriptionName": ("GOOGLE_CHAT_SUBSCRIPTION_NAME", GOOGLE_CHAT_SUBSCRIPTION),
        "serviceAccountJson": (GOOGLE_KEY_ENV, r"[\s\S]{1,8192}"),
    },
    "whatsapp_cloud": {
        "phoneNumberId": ("WHATSAPP_CLOUD_PHONE_NUMBER_ID", r"[1-9][0-9]{4,24}"),
        "accessToken": ("WHATSAPP_CLOUD_ACCESS_TOKEN", r"[A-Za-z0-9._~-]{16,4096}"),
        "appSecret": ("WHATSAPP_CLOUD_APP_SECRET", r"[A-Fa-f0-9]{32}"),
        "verifyToken": ("WHATSAPP_CLOUD_VERIFY_TOKEN", r"[A-Za-z0-9._~-]{16,256}"),
    },
}
PUBLIC_FIELDS = {"signal": ("httpUrl", "account"), "google_chat": ("subscriptionName",)}
USER_IDS = {
    "telegram": r"[1-9][0-9]{0,19}",
    "slack": r"[UW][A-Z0-9]{1,63}",
    "discord": r"[1-9][0-9]{16,19}",
    "signal": rf"(?:{SIGNAL_NUMBER}|[0-9a-fA-F]{{8}}(?:-[0-9a-fA-F]{{4}}){{3}}-[0-9a-fA-F]{{12}})",
    "google_chat": r"[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,189}\.[A-Za-z]{2,63}",
    "whatsapp_cloud": r"[1-9][0-9]{4,14}",
}
CHAT_IDS = {
    "telegram": r"-?[1-9][0-9]{0,19}",
    "slack": r"[CGD][A-Z0-9]{1,63}",
    "whatsapp_cloud": USER_IDS["whatsapp_cloud"],
    "whatsapp": r"(?:[1-9][0-9]{4,14}(?:@s\.whatsapp\.net)?|[0-9]{1,30}@lid|[0-9-]{1,40}@g\.us)",
}
SIMPLE_ROUTE_KEYS = {"name", "platform", "chat_id", "profile", "bot_profile", "enabled"}
RUNTIME_STATES = {"connecting", "connected", "retrying", "fatal"}
TOGGLE_PLATFORMS = frozenset(("telegram", "discord", "signal", "whatsapp", "slack"))


class ChannelSettingsError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def _mapping(value):
    return value if isinstance(value, dict) else {}


def _config(home):
    path = managed_path(home, "config.yaml")
    try:
        return require_readable_config_before_write(path)
    except RuntimeError:
        raise ChannelSettingsError(422, "The gateway configuration could not be read.") from None


def _env_source(path):
    try:
        descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(descriptor, encoding="utf-8-sig", newline="") as file:
            info = os.fstat(file.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                raise ChannelSettingsError(422, "The agent credential file is unsupported.")
            source = file.read(256 * 1024 + 1)
    except FileNotFoundError:
        return ""
    except UnicodeError:
        raise ChannelSettingsError(422, "The agent credential file contains invalid text.") from None
    if len(source) > 256 * 1024:
        raise ChannelSettingsError(422, "The agent credential file is too large.")
    return source


def _stored_env(source):
    return dotenv_values(stream=StringIO(source), interpolate=False)


def _route_source(config, legacy):
    gateway = _mapping(config.get("gateway"))
    # Match the gateway reader's precedence and keep prior rules even on legacy installs.
    if config.get("profile_routes") is not None:
        return "profile_routes", config["profile_routes"]
    if gateway.get("profile_routes") is not None:
        return "gateway.profile_routes", gateway["profile_routes"]
    return "gateway.profile_routes", legacy.get("profile_routes", [])


def _chat_id(platform, value):
    if isinstance(value, int) and not isinstance(value, bool):
        value = str(value)
    if isinstance(value, str) and re.fullmatch(CHAT_IDS[platform], value):
        return value
    return None


def _simple_route(entry):
    if (not isinstance(entry, dict) or entry.keys() - SIMPLE_ROUTE_KEYS
            or entry.get("enabled", True) is not True or entry.get("bot_profile") not in (None, "", "default")):
        return None
    platform = entry.get("platform")
    profile = entry.get("profile")
    if platform not in ROUTABLE_PLATFORMS or not isinstance(profile, str):
        return None
    chat = _chat_id(platform, entry.get("chat_id"))
    if chat is None:
        return None
    profile = profile.strip().lower()
    try:
        validate_profile_name(profile)
    except ValueError:
        return None
    return {"platform": platform, "chatId": chat, "profile": profile}


def _known_chats(home):
    managed_path(home, "channel_directory.json")
    managed_path(home, "channel_aliases.json")
    token = set_hermes_home_override(home)
    try:
        directory = _mapping(load_directory().get("platforms"))
    finally:
        reset_hermes_home_override(token)
    chats = {}
    for platform in ROUTABLE_PLATFORMS:
        seen = {}
        entries = directory.get(platform)
        for entry in entries if isinstance(entries, list) else ():
            raw = _mapping(entry).get("id")
            label = _mapping(entry).get("name")
            if platform in ("telegram", "slack") and isinstance(raw, str) and _mapping(entry).get("thread_id"):
                raw = raw.split(":", 1)[0]
                if isinstance(label, str):
                    label = label.split(" / ", 1)[0]
            chat = _chat_id(platform, raw)
            if chat is not None:
                seen.setdefault(chat, " ".join(label.split())[:100] if isinstance(label, str) else chat)
            if len(seen) == 100:
                break
        chats[platform] = [{"id": chat, "name": label or chat} for chat, label in seen.items()]
    return chats


def _profiles(home):
    installed = ["default"]
    directory = managed_path(home, "profiles")
    if directory.is_dir():
        for profile in sorted(directory.iterdir()):
            if profile.name == "default" or profile.is_symlink():
                continue
            try:
                validate_profile_name(profile.name)
            except ValueError:
                continue
            if named_profile_is_live(profile):
                installed.append(profile.name)
    return installed


def _enabled_paths(platform):
    # Match gateway.config_loader's precedence, including its top-level adapter keys.
    return (f"gateway.platforms.{platform}.enabled", f"platforms.{platform}.enabled",
            f"gateway.{platform}.enabled", f"{platform}.enabled")


def _enabled_override(config, legacy, platform):
    enabled = cfg_get(legacy, "platforms", platform, "enabled")
    for key in _enabled_paths(platform):
        enabled = cfg_get(config, *key.split("."), default=enabled)
    return enabled


def _set_channel_enabled(home, config, request):
    platform = request.get("platform")
    enabled = request.get("enabled")
    if (set(request) != {"kind", "platform", "enabled"} or not isinstance(platform, str)
            or platform not in TOGGLE_PLATFORMS or not isinstance(enabled, bool)):
        raise ChannelSettingsError(422, "Choose a channel to connect or disconnect.")
    paths = _enabled_paths(platform)
    if is_managed() or any(managed_scope.is_key_managed(path) for path in paths):
        raise ChannelSettingsError(409, "Your administrator manages this connection.")

    # Update the winning setting in place so other adapter options keep their precedence.
    missing = object()
    key = next((path for path in reversed(paths) if cfg_get(config, *path.split("."), default=missing) is not missing),
               f"platforms.{platform}.enabled")
    try:
        write_config_key(managed_path(home, "config.yaml"), key, enabled)
    except RuntimeError:
        raise ChannelSettingsError(409, "Could not update this connection. Reload Channels and try again.") from None


def read_channel_settings(home: Path):
    config = _config(home)
    legacy = _mapping(load_legacy_gateway_json(home))
    stored = _stored_env(_env_source(managed_path(home, ".env")))
    _key, entries = _route_source(config, legacy)
    if not isinstance(entries, list):
        raise ChannelSettingsError(422, "The gateway's profile routes must be a YAML list.")
    snapshot = read_runtime_status(managed_path(home, "gateway_state.json"))
    runtime = resolve_gateway_liveness(profile_dir=home, runtime=snapshot)
    live = _mapping(runtime.runtime or snapshot) if runtime.running else {}
    if live.get("pid") != runtime.pid:
        live = {}
    states = profile_platforms_from_multiplexer(live, "default")
    connections = {}
    for platform in (*CONNECTION_FIELDS, "whatsapp"):
        upper = platform.upper()
        fields = CONNECTION_FIELDS.get(platform, {})
        configured = all(stored.get(key) for key, _pattern in fields.values()) if fields else (
            (stored.get("WHATSAPP_ENABLED") or "").lower() in {"1", "true", "yes", "on"}
            or _enabled_override(config, legacy, platform) is True
        )
        state = states.get(platform, {}).get("state")
        connections[platform] = {
            "configured": configured,
            "disabled": _enabled_override(config, legacy, platform) is False,
            "state": state if isinstance(state, str) and state in RUNTIME_STATES else None,
            "allowedUsers": stored.get(f"{upper}_ALLOWED_USERS") or "",
            "savedFields": [field for field, (key, _) in fields.items() if stored.get(key)],
        }
        if platform == "discord" and state == "fatal":
            issue = states[platform].get("error_code")
            if issue in ("discord_intents_required", "discord_auth_error"):
                connections[platform]["issue"] = issue
        if platform in PUBLIC_FIELDS:
            # A manually configured endpoint can contain userinfo. Only echo values the form can save.
            public_fields = {}
            for field in PUBLIC_FIELDS[platform]:
                key, pattern = fields[field]
                value = stored.get(key)
                if value and re.fullmatch(pattern, value):
                    public_fields[field] = value
            connections[platform]["publicFields"] = public_fields
    return {
        "connections": connections,
        "phoneNumberId": stored.get("WHATSAPP_CLOUD_PHONE_NUMBER_ID") or "",
        "routes": [route for entry in entries if (route := _simple_route(entry)) is not None],
        "chats": _known_chats(home),
        "profiles": _profiles(home),
        "gatewayRunning": runtime.running,
        "servedProfiles": live.get("served_profiles") if isinstance(live.get("served_profiles"), list) else None,
    }


def _google_service_account(value):
    """Keep the fields Google auth uses and pin the endpoint that receives signed assertions."""
    try:
        document = _mapping(json.loads(value.lstrip("\ufeff")))
    except (ValueError, RecursionError):
        document = {}
    email, private_key = document.get("client_email"), document.get("private_key")
    key_id = document.get("private_key_id", "")
    if (document.get("type") != "service_account" or document.get("token_uri") != GOOGLE_TOKEN_URI
            or document.get("universe_domain", "googleapis.com") != "googleapis.com"
            or not isinstance(email, str)
            or not re.fullmatch(r"[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.gserviceaccount\.com", email)
            or not isinstance(private_key, str)
            or not re.fullmatch(r"-----BEGIN PRIVATE KEY-----\n[A-Za-z0-9+/=\n]+\n-----END PRIVATE KEY-----\n?", private_key)
            or not isinstance(key_id, str) or (key_id and not re.fullmatch(r"[a-fA-F0-9]{1,64}", key_id))):
        raise ChannelSettingsError(422, "Upload the Google Cloud service account JSON key for your Chat app.")
    credential = {"type": "service_account", "client_email": email, "private_key": private_key, "token_uri": GOOGLE_TOKEN_URI}
    if key_id:
        credential["private_key_id"] = key_id
    return json.dumps(credential, separators=(",", ":"))


def _save_connection(home, config, request):
    platform = request.get("platform")
    if not isinstance(platform, str) or platform not in CONNECTION_FIELDS:
        raise ChannelSettingsError(422, "Choose a supported channel.")
    fields = CONNECTION_FIELDS[platform]
    values = request.get("values")
    if not isinstance(values, dict) or values.keys() - (fields.keys() | {"allowedUsers"}):
        raise ChannelSettingsError(422, "The channel settings contain unsupported fields.")
    raw_users = values.get("allowedUsers")
    users = [user.strip() for user in raw_users.split(",")] if isinstance(raw_users, str) else []
    if not users or any(not re.fullmatch(USER_IDS[platform], user) for user in users):
        raise ChannelSettingsError(422, "Enter one or more allowed sender IDs, separated by commas.")
    if _enabled_override(config, _mapping(load_legacy_gateway_json(home)), platform) is False:
        raise ChannelSettingsError(409, "Enable this channel in the gateway configuration before saving credentials.")

    updates = {f"{platform.upper()}_ALLOWED_USERS": ",".join(dict.fromkeys(users))}
    for field, (key, pattern) in fields.items():
        value = values.get(field, "")
        if value == "":
            continue
        match = re.fullmatch(pattern, value) if isinstance(value, str) else None
        if match is None:
            if key == "SIGNAL_HTTP_URL":
                raise ChannelSettingsError(422, "Enter a loopback signal-cli HTTP URL with a port.")
            if key == "GOOGLE_CHAT_SUBSCRIPTION_NAME":
                raise ChannelSettingsError(422, "Enter the full Pub/Sub subscription name from Google Cloud.")
            raise ChannelSettingsError(422, f"Check the format of the {field} field.")
        if key == "SIGNAL_HTTP_URL" and not 1 <= int(match[1]) <= 65535:
            raise ChannelSettingsError(422, "Enter a valid signal-cli port from 1 through 65535.")
        updates[key] = _google_service_account(value) if key == GOOGLE_KEY_ENV else value
    path = managed_path(home, ".env")
    managed_path(home, ".env.lock")
    with _env_write_lock(path):
        source = _env_source(path)
        stored = _stored_env(source)
        if any(not (updates.get(key) or stored.get(key)) for key, _pattern in fields.values()):
            raise ChannelSettingsError(422, "Enter all required credentials for this channel.")
        if platform == "google_chat":
            name = updates.get("GOOGLE_CHAT_SUBSCRIPTION_NAME") or stored["GOOGLE_CHAT_SUBSCRIPTION_NAME"]
            subscription = re.fullmatch(GOOGLE_CHAT_SUBSCRIPTION, name)
            if subscription is None:
                raise ChannelSettingsError(422, "Enter the full Pub/Sub subscription name from Google Cloud.")
            # The adapter requires the project to match the name of the pull subscription.
            updates["GOOGLE_CHAT_PROJECT_ID"] = subscription[1]
        if platform == "whatsapp_cloud" and not stored.get("WHATSAPP_CLOUD_PHONE_NUMBER_ID"):
            # Keep the first-install webhook listener on the host's loopback interface.
            if not stored.get("WHATSAPP_CLOUD_WEBHOOK_HOST"):
                updates["WHATSAPP_CLOUD_WEBHOOK_HOST"] = "127.0.0.1"
        try:
            for key in updates:
                require_env_writable(key, "set")
        except ValueError:
            raise ChannelSettingsError(409, "Your administrator manages these channel settings.") from None
        # Parse entire bindings so duplicate keys and multiline values cannot survive a rotation.
        lines = [binding.original.string for binding in parse_stream(StringIO(source)) if binding.key not in updates]
        if lines and not lines[-1].endswith("\n"):
            lines.append("\n")
        lines.extend(f"{key}={_quote_env_value(value)}\n" for key, value in updates.items())
        updated = "".join(lines)
        parsed = _stored_env(updated)
        if len(updated) > 256 * 1024 or any(parsed.get(key) != value for key, value in updates.items()):
            raise ChannelSettingsError(422, "Could not safely update the agent credential file.")
        _write_env_lines(path, lines, preserve_mode=False, newline="")
    if platform == "telegram":
        _enable_telegram_notification_dm(home, config)


def _enable_telegram_notification_dm(home, config):
    key = "gateway.oma_notifications.auto_telegram_dm"
    settings = cfg_get(config, "gateway", "oma_notifications", default={})
    if (not isinstance(settings, dict) or settings.get("auto_telegram_dm") is not None or is_managed()
            or any(managed_scope.is_key_managed(path) for path in (key, "gateway.oma_notifications.destinations"))):
        return
    # The gateway derives the recipient from the saved allowlist, so rotating the ID
    # cannot leave an outdated automatic destination behind.
    try:
        write_config_key(managed_path(home, "config.yaml"), key, True)
    except (OSError, RuntimeError):
        raise ChannelSettingsError(409, "Telegram credentials were saved. Save again to retry setting up notifications.") from None


def _save_route(home, config, request):
    platform = request.get("platform")
    if platform not in ROUTABLE_PLATFORMS or not isinstance(request.get("chatId"), str):
        raise ChannelSettingsError(422, "Choose a channel and enter a chat ID.")
    chat = _chat_id(platform, request["chatId"])
    profile = request.get("profile")
    expected = request.get("expectedProfile")
    if chat is None or {"profile", "expectedProfile"} - request.keys():
        raise ChannelSettingsError(422, "Enter a valid chat ID for this channel.")
    if profile is not None and profile not in _profiles(home):
        raise ChannelSettingsError(422, "Choose an installed agent profile.")

    key, routes = _route_source(config, _mapping(load_legacy_gateway_json(home)))
    if not isinstance(routes, list):
        raise ChannelSettingsError(422, "The gateway's profile routes must be a YAML list.")
    if is_managed() or any(managed_scope.is_key_managed(name) for name in ("profile_routes", "gateway.profile_routes")):
        raise ChannelSettingsError(409, "Your administrator manages chat routing.")
    matches = []
    for index, entry in enumerate(routes):
        route = _simple_route(entry)
        if route and route["platform"] == platform and (
            chat == route["chatId"] or _whatsapp_user_chat_ids_match(platform, chat, route["chatId"])
        ):
            matches.append((index, route))
    current = matches[0][1]["profile"] if matches else None
    if len(matches) > 1 or current != expected:
        raise ChannelSettingsError(409, "This chat already has a route or its route changed. Reload Channels and try again.")
    if current == profile:
        return
    if matches:
        index = matches[0][0]
        if profile is None:
            del routes[index]
        else:
            routes[index]["profile"] = profile
    else:
        routes.append({"platform": platform, "chat_id": chat, "profile": profile})
    try:
        write_config_key(managed_path(home, "config.yaml"), key, routes)
    except RuntimeError:
        raise ChannelSettingsError(409, "Could not update the gateway configuration. Reload Channels and try again.") from None


def update_channel_settings(home: Path, request):
    """Apply a channel or route update while the workspace service holds its edit lock."""
    if not isinstance(request, dict):
        raise ChannelSettingsError(422, "Choose a channel or chat route to update.")
    config = _config(home)
    if request.get("kind") == "connection":
        _save_connection(home, config, request)
    elif request.get("kind") == "enabled":
        _set_channel_enabled(home, config, request)
    elif request.get("kind") == "route":
        _save_route(home, config, request)
    else:
        raise ChannelSettingsError(422, "Choose a channel or chat route to update.")
    return read_channel_settings(home)
