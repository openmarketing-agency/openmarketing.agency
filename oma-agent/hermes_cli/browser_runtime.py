"""Read-only full-Chromium selection shared by browser launchers.

Nothing here installs, downloads or starts anything: a caller that may provision (the launcher's
one-shot ``pm.ensure("chromium")``) does so itself and then asks again.
"""

from __future__ import annotations

import os
from pathlib import Path

import pm

# Written by the Docker image build with the pm Chromium binary it staged. The binary's path differs
# per architecture, so the build resolves it
# once; it also survives a volume over the runtime dir that hides pm's facts.
BAKED_EXECUTABLE_FILE = Path("/etc/hermes/chromium-executable-path")

# Distribution command names for a system Chromium, used only where pm builds none for this target
# (Termux: `pkg install chromium` from x11-repo).
_SYSTEM_CHROMIUM_COMMANDS = ("chromium", "chromium-browser")


def _configured_executable() -> str | None:
    """``browser.executable_path`` from the active profile's config (managed overlay applied)."""
    from hermes_cli.config import cfg_get, load_config_readonly

    value = cfg_get(load_config_readonly(), "browser", "executable_path", default="")
    value = os.path.expanduser(value.strip()) if isinstance(value, str) else ""
    return value or None


def _pm_executable() -> str | None:
    installed = pm.installed_package("chromium")
    return str(installed.binary) if installed and installed.binary is not None else None


def _baked_executable() -> str | None:
    try:
        value = BAKED_EXECUTABLE_FILE.read_text(encoding="utf-8-sig").strip()
    except OSError:  # not a Hermes Docker image: nothing baked
        return None
    return value if value and os.path.isfile(value) else None


def _pm_has_no_chromium() -> bool:
    """pm publishes no Chromium for this target (Termux/Android, musl)."""
    return pm.get_package("chromium").missing_reason(pm.current_target()) is not None


def _system_executable() -> str | None:
    from hermes_platform.resolver import locate_command

    for name in _SYSTEM_CHROMIUM_COMMANDS:
        found = locate_command(name).command
        if found:
            return found[0]
    return None


def chromium_executable(*, allow_override: bool = True) -> str | None:
    """The full Chromium a browser launcher should run, or ``None`` when none is available.

    Order: ``browser.executable_path`` (skipped with ``allow_override=False``, for callers that need
    pm's own build) -> pm's installed ``chromium`` -> the Docker image's baked path -> a system
    ``chromium`` / ``chromium-browser`` on PATH, only on targets pm builds no Chromium for (Termux).
    """
    if allow_override and (override := _configured_executable()):
        return override
    if found := _pm_executable() or _baked_executable():
        return found
    return _system_executable() if _pm_has_no_chromium() else None


def chromium_missing_hint() -> str:
    """One actionable line for "no Chromium" on this machine. Never suggests npm."""
    from hermes_platform.host.runtime import is_termux

    if pinned := _configured_executable():  # the pin wins over every other source, so name it
        return (f"browser.executable_path is set to {pinned}, which is not a browser on this machine: fix the "
                "path, or clear it to use Hermes's Chromium.")
    if is_termux():
        return ("No Chromium found: pm builds none for Termux. Install one with "
                "`pkg install x11-repo && pkg install chromium`, or set browser.executable_path.")
    if BAKED_EXECUTABLE_FILE.exists():
        return ("The image's Chromium is missing: pull the current Hermes image and recreate the "
                "container (a volume mounted over the image's tool store hides it).")
    if _pm_has_no_chromium():
        return ("No Chromium found: pm builds none for this platform. Install your distribution's "
                "chromium package, or set browser.executable_path.")
    return "Chromium is not installed: run `hermes pm install chromium`."


# --- The browser a child process's own launcher starts ---
# Tools the agent runs from its terminal bring their own Chrome launchers: Lighthouse (chrome-launcher)
# reads CHROME_PATH and Puppeteer reads PUPPETEER_EXECUTABLE_PATH, and without them each picks the user's
# installed Google Chrome, under the agent's HOME, where macOS finds no keychain and asks the user.
CHILD_BROWSER_ENV = ("CHROME_PATH", "PUPPETEER_EXECUTABLE_PATH")
# The packaged Chromium's no-keychain flags, as the browser tool passes them (``browser_launcher``).
_CHILD_BROWSER_FLAGS = ("--use-mock-keychain", "--password-store=basic")


def child_browser_script(executable: str | None) -> str:
    """The launcher script those tools run: Hermes's own Chromium with the no-keychain flags, or, when
    none is installed, a refusal that names the fix. It never falls back to the user's browser."""
    import shlex

    if executable:
        flags = " ".join(_CHILD_BROWSER_FLAGS)
        return ("#!/bin/sh\n# Hermes's own Chromium for browser tools the agent runs; never the user's browser.\n"
                f"exec {shlex.quote(executable)} {flags} \"$@\"\n")
    # A fixed line: chromium_missing_hint() reads the profile's config, which a child env must not wait on.
    hint = "Hermes's Chromium is not installed: run `hermes pm install chromium`. The user's own browser is never used."
    return f"#!/bin/sh\necho {shlex.quote(hint)} >&2\nexit 1\n"


# Resolving pm's Chromium reads its facts (~100 ms), too slow for every terminal command, and the script
# only changes when Chromium is installed or upgraded: both are remembered per home for a few minutes.
_CHILD_BROWSER_TTL_S = 300.0
_child_browser_cache: dict[str, tuple[float, str]] = {}  # home -> (resolved at, launcher path to export)
# What a child launcher runs when no script can be written and no Chromium is installed: a refusal.
_REFUSE = "/usr/bin/false"


def _child_browser_target(home: str) -> str:
    """Write the launcher script for *home* and return its path, or, when the script can't be written,
    Hermes's Chromium itself (no keychain flags, but still never the user's browser) or a refusal."""
    try:
        executable = chromium_executable(allow_override=False)
    except Exception:  # unreadable pm facts must not break every terminal command; refuse instead
        executable = None
    script = Path(home) / "cache" / "browser" / "bin" / "chromium"
    text = child_browser_script(executable)
    try:
        if not script.is_file() or script.read_text(encoding="utf-8") != text:
            script.parent.mkdir(parents=True, exist_ok=True)
            staged = script.with_name(f".chromium.{os.getpid()}")
            staged.write_text(text, encoding="utf-8")
            staged.chmod(0o755)
            os.replace(staged, script)
    except OSError:  # a read-only or missing home: export the binary directly rather than fail the spawn
        return executable or _REFUSE
    return str(script)


def pin_child_browser(env: dict[str, str]) -> None:
    """Point the browser launchers a child process may run at Hermes's own Chromium, never the user's.

    Sets every name in :data:`CHILD_BROWSER_ENV` to the launcher script under the child's
    ``HERMES_HOME``, replacing whatever the base carried. The ``browser.executable_path`` pin is not
    consulted: it may name the user's own browser. A child without an absolute ``HERMES_HOME`` is left alone, and
    nothing here raises: building a child's environment must not fail over a browser it may never start.
    POSIX only; Windows launchers read the same names but cannot run the script."""
    home = env.get("HERMES_HOME")
    if os.name != "posix" or not home or not os.path.isabs(home):  # a relative home would land in the cwd
        return
    import time

    now = time.monotonic()
    cached = _child_browser_cache.get(home)
    if cached is None or now - cached[0] > _CHILD_BROWSER_TTL_S:
        cached = (now, _child_browser_target(home))
        _child_browser_cache[home] = cached
    for name in CHILD_BROWSER_ENV:
        env[name] = cached[1]
