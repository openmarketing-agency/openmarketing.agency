"""Lightweight i18n for Hermes' static user-facing strings (approval prompts, gateway replies, CLI, tips).

Catalogs are flat dotted-key mappings resolved through layers, top first:

1. plugin language packs (``PluginContext.register_locale``; last registered wins) — ``agent.i18n_layers``
2. the user overlay ``$HERMES_HOME/locales/<lang>.yaml`` of the current profile home
3. the bundled ``locales/<lang>.yaml``
4. the same chain for ``en``
5. the bare key

Every layer may be partial. Language resolution: explicit ``lang=`` > ``HERMES_LANGUAGE`` >
``display.language`` > ``en``; any id that some layer supplies is accepted, so a pack-only language
(``pl``) works the moment its plugin loads. ``t()`` is a hot path: one cached merged dict per
``(home, lang)``, invalidated by :func:`reset_language_cache` (which every pack registration calls).
"""

from __future__ import annotations

import logging
import os
import re
import threading
from functools import lru_cache
from pathlib import Path
from typing import Any

from agent import i18n_layers
from agent.i18n_languages import language_options

logger = logging.getLogger(__name__)

# Bundled catalogs (compat: tests and the parity check iterate this). ``supported_languages()`` is the
# live set including overlay and pack languages.
SUPPORTED_LANGUAGES: tuple[str, ...] = (
    "en", "zh", "zh-hant", "ja", "de", "es", "fr", "tr", "uk",
    "af", "ko", "it", "ga", "pt", "ru", "hu", "ar",
)
DEFAULT_LANGUAGE = "en"

_CHANNEL_COPY_PREFIXES = ("gateway.", "platform.", "slash.")
# Localized particles can touch the product name (for example, in Korean).
_CHANNEL_PRODUCT_NAME = re.compile(r"(?<![A-Za-z0-9_])Hermes(?![A-Za-z0-9_])")

# Only these exact terminal examples have equivalents in the OMA CLI.
_CHANNEL_COMMAND_EXAMPLES = {
    '`hermes gateway restart`': '`oma restart agent`',
    '`hermes doctor`': '`oma doctor`',
    '`hermes logs`': '`oma logs agent`',
    '`hermes update`': '`oma upgrade`',
}

# Bundled translations that still describe standalone terminal features use OMA guidance until
# the equivalent copy is translated. Values deliberately omit arguments such as filesystem paths
# and upstream update commands when the relevant action takes place in OMA.
_OMA_CHANNEL_GENERATED_HINTS = frozenset({"gateway.pairing.code_reply", "gateway.update.not_applicable"})
_OMA_CHANNEL_GUIDANCE = {
    'gateway.model.err_skew': 'The OMA Agent is running {boot_rev}, but the checkout is now {disk_rev}. '
                              'Run `oma restart agent` before switching models.',
    'gateway.background.no_credentials': '❌ The background task could not start because AI model sign-in is missing. '
                                          'Use /login or ask the operator to check the Agent settings in OMA.',
    'gateway.compress.hygiene_timeout_doctor_hint': ' If this keeps happening, ask the operator to check `oma doctor`.',
    'gateway.compress.hygiene_failed': '⚠️ Shortening the conversation history failed. Your history was kept. '
                                      'Use /compress to try again or /new to start a fresh conversation.',
    'gateway.debug.full_logs_hint': 'This summary has no log lines. If support needs the full logs, '
                                    'ask the operator to collect them with `oma logs agent`.',
    'gateway.kanban.truncated_suffix': '… (open Tasks in OMA for the full list)',
    'gateway.kanban.ping.gave_up': '⛔ {head} is now blocked: {count}{last}. '
                                   'Open task {task_id} in OMA to review its activity, fix the cause, and unblock or reassign it.',
    'gateway.restart.restarting': '♻ Restarting OMA Agent. If you do not hear back within 60 seconds, '
                                  'ask the operator to run `oma restart agent`.',
    'gateway.update.platform_not_messaging': 'Use `oma upgrade` on the OMA host to install an update.',
    'gateway.update.hermes_cmd_not_found': '✗ The updater could not start. Ask the operator to update OMA with `oma upgrade`.',
    'gateway.update.failed_notice': '❌ The update failed. The current version is still running. '
                                     'Ask the operator to check the `oma upgrade` output.',
    'gateway.update.not_applicable': '✗ Chat updates are unavailable for this installation ({method}). {command}',
    'gateway.verbose.mode_log': '⚙️ Tool progress: **LOG**. Tool calls are recorded in the Agent logs.',
    'gateway.shared.history_unreadable': '⚠️ OMA could not load this conversation’s history. Use /new to start fresh, '
                                         'or ask the operator to check the Agent’s session storage.',
    'gateway.unauthorized.action_notice': 'This bot is private. Ask its owner to add your account to the allowed list in '
                                          'OMA → Settings → Channels.',
    'gateway.unauthorized.owner_notice': 'Dropped a message from unrecognized {platform} user {who}. '
                                         'If you trust this sender, allow their ID in OMA → Settings → Channels.',
    'gateway.pairing.code_reply': 'This chat needs the bot owner’s approval before OMA can reply.\n\n'
                                  'Pairing code: `{code}` (valid for {validity}).\n\n'
                                  'Share this code with the bot owner. After approval, send your message again.',
    'gateway.errors.auth_failed': '⚠️ Model sign-in failed. Use /login to sign in again, '
                                  'or ask the operator to check the Agent’s model settings in OMA.',
    'gateway.errors.connection_interrupted': '⚠️ The model connection was interrupted. Use /retry to try again.',
    'gateway.errors.unreachable': '⚠️ The model endpoint is unreachable. Wait a moment and use /retry. '
                                   'If it persists, ask the operator to check the model endpoint.',
    'gateway.errors.connection_unknown': '⚠️ OMA could not reach the model service. Use /retry to try again.',
    'gateway.errors.provider_kept_failing': '⚠️ The model service kept failing. Use /retry or /model to switch models. '
                                            'Details are available with `oma logs agent`.',
    'gateway.errors.generic_failed': '⚠️ OMA could not finish this reply. Use /retry or /new. '
                                      'Details are available with `oma logs agent`.',
    'gateway.errors.generic_failed_with_hint': '⚠️ OMA could not finish this reply.{hint}\n'
                                                'Use /retry or /new. Details are available with `oma logs agent`.',
    'gateway.errors.no_credentials': '⚠️ OMA could not sign in to the model service. Use /login to sign in '
                                      'or /model to choose a different model.',
    'gateway.skills.disabled': 'The **{name}** skill is installed but disabled. Ask the OMA operator to enable it.',
    'gateway.skills.not_installed': 'The **{name}** skill is available. Ask the OMA operator to install it.',
    'gateway.skills.disabled_for_platform': 'The **{name}** skill is disabled on {platform}. '
                                            'Ask the OMA operator to enable it.',
    'gateway.skills.stacked_disabled': 'These skills are disabled on {platform}: **{names}**. '
                                       'Ask the OMA operator to enable them.',
    'gateway.skills.diff_truncated': '\n… (truncated; the OMA operator can review change {pending_id})',
    'gateway.shutdown.cron_interrupted': '⚠️ Scheduled job {job} was interrupted because OMA is {action}. '
                                         'It will run again on schedule.',
    'gateway.startup.db_corrupt': '⚠️ The session database is damaged. Stop the Agent and ask the OMA operator '
                                  'to check storage diagnostics. Keep the damaged file and backups for recovery.',
    'gateway.startup.db_fts_corrupt': '⚠️ The session search index is damaged. Your saved messages are intact. '
                                      'Ask the OMA operator to repair the search index before restarting the Agent. '
                                      'Keep the session database and backups in place.',
    'gateway.startup.db_then_restart': '{action} Then ask the operator to restart the Agent with `oma restart agent`.',
    'gateway.platform.paused': '✓ {name} paused. Use /platform resume {name} to resume it.',
    'gateway.bundles.none_plain': 'No skill bundles installed. Ask the OMA operator to create a bundle.',
    'gateway.bundles.none': 'No skill bundles installed. Ask the OMA operator to create a bundle.',
    'gateway.heartbeat.set': '♥ Heartbeat set (every {interval}): {prompt}\n'
                             'It runs while the gateway is online. Use Scheduled work in OMA for a durable schedule.',
    'platform.discord.command.reload_skills.description': 'Re-scan the Agent’s skills for additions or removals',
    'platform.discord.command.thread.arg_message': 'Optional first message for the Agent in this thread',
    'platform.telegram.install_hint': 'Ask your OMA operator to enable Telegram support, then reconnect in Channels.',
    'slash.hermes.description': 'Talk to OMA or run a command',
    'slash.plan.description': 'Write a Markdown implementation plan without running it',
    'slash.reload-skills.description': 'Re-scan the Agent’s skills for additions or removals',
}


# Natural aliases so "chinese" / "zh-CN" / "jp" hit the right catalog instead of
# silently falling back to English. Bare "chinese" defaults to Simplified;
# Taiwan/HK/Macau tags route to the distinct Traditional catalog. pt-br shares
# the pt catalog unless a pack supplies a real pt-br one (a supplied id always wins over an alias).
_LANGUAGE_ALIASES: dict[str, str] = {
    "english": "en", "en-us": "en", "en-gb": "en",
    "chinese": "zh", "mandarin": "zh", "zh-cn": "zh", "zh-hans": "zh", "zh-sg": "zh",
    "traditional-chinese": "zh-hant", "traditional_chinese": "zh-hant",
    "zh-tw": "zh-hant", "zh-hk": "zh-hant", "zh-mo": "zh-hant",
    "japanese": "ja", "jp": "ja", "ja-jp": "ja",
    "german": "de", "deutsch": "de", "de-de": "de", "de-at": "de", "de-ch": "de",
    "spanish": "es", "español": "es", "espanol": "es", "es-es": "es", "es-mx": "es", "es-ar": "es",
    "french": "fr", "français": "fr", "france": "fr", "fr-fr": "fr", "fr-be": "fr", "fr-ca": "fr", "fr-ch": "fr",
    "ukrainian": "uk", "ukrainisch": "uk", "українська": "uk", "uk-ua": "uk", "ua": "uk",
    "turkish": "tr", "türkçe": "tr", "tr-tr": "tr",
    "afrikaans": "af", "af-za": "af",
    "korean": "ko", "한국어": "ko", "ko-kr": "ko",
    "italian": "it", "italiano": "it", "it-it": "it", "it-ch": "it",
    "irish": "ga", "gaeilge": "ga", "ga-ie": "ga",
    "portuguese": "pt", "português": "pt", "portugues": "pt",
    "pt-pt": "pt", "pt-br": "pt", "brazilian": "pt", "brasileiro": "pt",
    "russian": "ru", "русский": "ru", "ru-ru": "ru",
    "hungarian": "hu", "magyar": "hu", "hu-hu": "hu",
    "arabic": "ar", "العربية": "ar",
    "ar-sa": "ar", "ar-eg": "ar", "ar-ae": "ar", "ar-ma": "ar", "ar-dz": "ar",
}

# (home, lang) -> merged catalog (packs over overlay over bundled). home -> supported tuple.
_catalog_cache: dict[tuple[str, str], dict[str, str]] = {}
_supported_cache: dict[str, tuple[str, ...]] = {}
_catalog_lock = threading.Lock()


def _locales_dir() -> Path:
    """Locale dir: ``HERMES_BUNDLED_LOCALES`` (sealed packaging, e.g. Nix) if it exists, else ``<repo-root>/locales``.

    The source path is returned even when missing so ``_load_bundled`` can log
    the path it looked at rather than raise.
    """
    override = os.getenv("HERMES_BUNDLED_LOCALES", "").strip()
    if override and Path(override).is_dir():
        return Path(override)
    if override:
        logger.warning(
            "HERMES_BUNDLED_LOCALES points to a non-directory path (%s); "
            "falling back to bundled/source locale resolution", override,
        )
    from hermes_cli._startup_fast import project_root_str
    return Path(project_root_str()) / "locales"


def _current_home() -> str:
    from hermes_constants import get_hermes_home
    return str(get_hermes_home())


def supported_languages(home: str | None = None) -> tuple[str, ...]:
    """Every language some layer supplies for the current profile home: bundled ∪ user overlay ∪ plugin
    packs, ``en`` first then sorted. Cached until :func:`reset_language_cache`."""
    home = home or _current_home()
    with _catalog_lock:
        cached = _supported_cache.get(home)
        if cached is not None:
            return cached
    langs = set(SUPPORTED_LANGUAGES) | i18n_layers.layered_languages(home)
    result = (DEFAULT_LANGUAGE, *sorted(langs - {DEFAULT_LANGUAGE}))
    with _catalog_lock:
        _supported_cache[home] = result
    return result


@lru_cache(maxsize=4)
def _bundled_surfaces(locales_dir: str) -> frozenset[tuple[str, str]]:
    """``(lang, surface)`` for every bundled ``locales/<lang>[.<surface>].yaml``. Keyed by directory so a
    ``HERMES_BUNDLED_LOCALES`` switch re-scans; cleared with the other layer views by
    :func:`reset_language_cache`."""
    return frozenset((lang, surface) for lang, surface, _path in i18n_layers.scan_locale_dir(Path(locales_dir)))


def language_surfaces(home: str | None = None) -> dict[str, tuple[str, ...]]:
    """Per language, the surfaces some layer has strings for (bundled ∪ user overlay ∪ plugin packs), in
    ``SURFACES`` order. An overlay file or pack that loaded no strings (empty, comment-only, unparseable)
    does not count. A renderer that bundles its own catalog for a language does not need this; for any
    other language a missing surface means that renderer would show English."""
    home = home or _current_home()
    layered = {(lang, surface) for lang, surface in i18n_layers.overlay_surfaces(home) | i18n_layers.pack_surfaces()
               if i18n_layers.overlay_layer(home, lang, surface) or i18n_layers.pack_layer(lang, surface)}
    pairs = _bundled_surfaces(str(_locales_dir())) | layered
    found: dict[str, set[str]] = {}
    for lang, surface in pairs:
        found.setdefault(lang, set()).add(surface)
    return {lang: tuple(s for s in i18n_layers.SURFACES if s in surfaces) for lang, surfaces in found.items()}


def resolve_language_id(value: Any, home: str | None = None) -> str | None:
    """Canonical supported id for a user-supplied value (code, alias, regional tag), or ``None`` when no
    layer supplies it — the validation ``hermes config set display.language`` runs."""
    key = i18n_layers.normalize_language_id(value)
    if not key:
        return None
    supported = supported_languages(home)
    if key in supported:
        return key
    alias = _LANGUAGE_ALIASES.get(key)
    if alias in supported:
        return alias
    base = key.split("-", 1)[0]  # strip region suffix
    return base if base in supported else None


def _normalize_lang(value: Any, home: str | None = None) -> str:
    """Map a user-supplied value to a supported code (any layer), else the default."""
    return resolve_language_id(value, home) or DEFAULT_LANGUAGE


def _load_bundled(lang: str) -> dict[str, str]:
    """One bundled locale YAML flattened to dotted keys (empty dict on any failure — never crashes)."""
    path = _locales_dir() / f"{lang}.yaml"
    if not path.is_file():
        logger.debug("i18n catalog missing for %s at %s", lang, path)
        return {}
    try:
        return i18n_layers.parse_locale_file(path)
    except Exception as exc:
        logger.warning("Failed to load i18n catalog %s: %s", path, exc)
        return {}


def _flatten_into(node: Any, prefix: str, out: dict[str, str]) -> None:
    """Flatten a nested mapping into ``out`` (text leaves only)."""
    i18n_layers.flatten(node, prefix, out)


def _load_catalog(lang: str, home: str | None = None) -> dict[str, str]:
    """Merged catalog for ``lang`` in ``home`` (packs > overlay > bundled); cached per (home, lang)."""
    home = home or _current_home()
    key = (home, lang)
    with _catalog_lock:
        cached = _catalog_cache.get(key)
        if cached is not None:
            return cached
    merged = _load_bundled(lang)
    # Brand bundled chat copy before overlays and formatting. Command names and user-supplied
    # values must pass through unchanged.
    for message_key, text in merged.items():
        if not message_key.startswith(_CHANNEL_COPY_PREFIXES):
            continue
        text = _CHANNEL_PRODUCT_NAME.sub("OMA", text)
        if "hermes" in text.casefold():
            for command, replacement in _CHANNEL_COMMAND_EXAMPLES.items():
                text = text.replace(command, replacement)
        if "hermes" in text.casefold() or message_key in _OMA_CHANNEL_GENERATED_HINTS:
            text = _OMA_CHANNEL_GUIDANCE.get(message_key, text)
        merged[message_key] = text
    merged.update(i18n_layers.overlay_layer(home, lang))
    merged.update(i18n_layers.pack_layer(lang))
    with _catalog_lock:
        _catalog_cache[key] = merged
    return merged


def surface_catalog(lang: str, surface: str = i18n_layers.CORE_SURFACE) -> dict[str, str]:
    """What ``i18n.catalog`` serves for one surface: packs > overlay > bundled ``locales/<lang>.<surface>.yaml``.

    The core surface omits the bundled layer (the Python renderer already has it); the TUI ships only an
    English catalog in-tree, so its bundled translations live in ``locales/<lang>.tui.yaml`` and ride
    along here."""
    lang = _normalize_lang(lang)
    merged: dict[str, str] = {}
    if surface != i18n_layers.CORE_SURFACE:
        merged.update(_load_bundled(f"{lang}.{surface}"))
    merged.update(i18n_layers.surface_catalog(_current_home(), lang, surface))
    return merged


@lru_cache(maxsize=8)
def _config_language_cached(hermes_home: str) -> str | None:
    """``display.language`` from config.yaml, read once per profile home (``t()`` is a hot path).
    Keyed by home so a multiplexed gateway serving several profiles doesn't freeze the first
    profile's language for every other profile."""
    try:
        from hermes_cli.config import load_config_readonly
        lang = (load_config_readonly().get("display") or {}).get("language")
        return _normalize_lang(lang, hermes_home) if lang else None
    except Exception as exc:
        logger.debug("Could not read display.language from config: %s", exc)
        return None


def _config_language() -> str | None:
    return _config_language_cached(_current_home())


def reset_language_cache() -> None:
    """Invalidate cached language resolution, merged catalogs and every layer view (call after
    ``save_config`` changes ``display.language``, after a pack registers/unregisters, or after editing
    an overlay file)."""
    _config_language_cached.cache_clear()
    _bundled_surfaces.cache_clear()
    with _catalog_lock:
        _catalog_cache.clear()
        _supported_cache.clear()
    i18n_layers.clear_cache()


def _resolve_language(home: str) -> str:
    from agent.secret_scope import UnscopedSecretError, get_secret
    try:
        env_lang = get_secret("HERMES_LANGUAGE")
    except UnscopedSecretError:
        env_lang = os.environ.get("HERMES_LANGUAGE")  # unscoped default-profile path: environ IS its own value
    return _normalize_lang(env_lang, home) if env_lang else _config_language_cached(home) or DEFAULT_LANGUAGE


def get_language() -> str:
    """Resolve the active language using env > config > default order. ``HERMES_LANGUAGE`` is a
    per-profile ``.env`` value, so it is read through the secret scope: under multiplexing a raw
    environ read would impose the default profile's language on every other profile."""
    return _resolve_language(_current_home())


def t(key: str, lang: str | None = None, **format_kwargs: Any) -> str:
    """Translate a dotted catalog key to the active (or explicit ``lang``) language.

    ``format_kwargs`` are applied with ``str.format``. Falls back to English,
    then to the bare key; a format failure returns the unformatted string.
    """
    home = _current_home()
    target = _normalize_lang(lang, home) if lang else _resolve_language(home)
    value = _load_catalog(target, home).get(key)
    if value is None and target != DEFAULT_LANGUAGE:
        value = _load_catalog(DEFAULT_LANGUAGE, home).get(key)
    if value is None:
        logger.debug("i18n miss: key=%r lang=%r", key, target)
        value = key
    if not format_kwargs:
        return value
    try:
        return value.format(**format_kwargs)
    except (KeyError, IndexError, ValueError) as exc:
        logger.warning("i18n format failed for key=%r lang=%r kwargs=%r: %s", key, target, format_kwargs, exc)
        return value


__all__ = [
    "DEFAULT_LANGUAGE",
    "SUPPORTED_LANGUAGES",
    "get_language",
    "language_options",
    "language_surfaces",
    "reset_language_cache",
    "resolve_language_id",
    "supported_languages",
    "surface_catalog",
    "t",
]
