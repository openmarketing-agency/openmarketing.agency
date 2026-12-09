"""Browser resolution uses installed PM facts and config without provisioning a browser."""

import os

import pytest

import pm
from hermes_cli import browser_runtime
from pm import paths


def _fake_pm_chromium(store):
    lock = pm.Lockfile(paths.lockfile_path())
    target = pm.current_target()
    package = pm.get_package("chromium")
    version = lock.version("chromium")
    assert version is not None
    entry = store / package.store_entry(version, target)
    binary = entry / "browser" / ("chrome.exe" if target.startswith("win32") else "chrome")
    binary.parent.mkdir(parents=True)
    binary.write_bytes(b"browser-fixture")
    binary.chmod(0o755)
    facts = pm.Facts(store / "facts.json")
    facts.record(
        "chromium", version, entry.name, {"PLAYWRIGHT_BROWSERS_PATH": str(store)}, store,
        target=target, artifacts=[a["sha256"] for a in lock.artifacts("chromium", target)],
    )
    return binary, facts


@pytest.fixture
def homes(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("HERMES_RUNTIME_DIR", str(tmp_path / "tools"))
    (tmp_path / "home").mkdir()
    monkeypatch.setattr(browser_runtime, "BAKED_EXECUTABLE_FILE", tmp_path / "etc" / "chromium-executable-path")
    return tmp_path


def _write_config(home, text):
    home.mkdir(parents=True, exist_ok=True)
    (home / "config.yaml").write_text(text, encoding="utf-8")


def test_chromium_resolves_installed_binary_without_mutation(homes):
    binary, facts = _fake_pm_chromium(homes / "tools")
    before = facts.path.read_bytes()
    environment = dict(os.environ)

    assert browser_runtime.chromium_executable() == str(binary)
    assert facts.path.read_bytes() == before
    assert dict(os.environ) == environment


def test_configured_executable_wins_without_installing(homes, monkeypatch):
    override = homes / "external browser"
    _write_config(homes / "home", f"browser:\n  executable_path: '{override}'\n")

    def forbidden(*args, **kwargs):
        pytest.fail("browser resolution must not provision or activate packages")

    monkeypatch.setattr(pm, "ensure", forbidden)
    monkeypatch.setattr(pm, "activate", forbidden)
    with monkeypatch.context() as scoped:
        scoped.setattr(pm, "installed_package", forbidden)
        assert browser_runtime.chromium_executable() == str(override)
    # allow_override=False asks for pm's own build only.
    assert browser_runtime.chromium_executable(allow_override=False) is None
    assert not (homes / "tools").exists()


def test_agent_browser_env_is_not_an_override(homes, monkeypatch):
    monkeypatch.setenv("AGENT_BROWSER_EXECUTABLE_PATH", str(homes / "legacy"))
    assert browser_runtime.chromium_executable() is None


def test_override_is_read_from_the_active_profile(homes):
    from hermes_constants import reset_hermes_home_override, set_hermes_home_override

    a, b = homes / "a", homes / "b"
    _write_config(a, "browser:\n  executable_path: /opt/a/chrome\n")
    _write_config(b, "browser:\n  executable_path: ''\n")
    for home, expected in ((a, "/opt/a/chrome"), (b, None), (a, "/opt/a/chrome")):
        token = set_hermes_home_override(home)
        try:
            assert browser_runtime.chromium_executable() == expected
        finally:
            reset_hermes_home_override(token)


def test_baked_docker_path_after_pm(homes):
    baked_binary = homes / "opt" / "chrome"
    baked_binary.parent.mkdir()
    baked_binary.write_bytes(b"x")
    browser_runtime.BAKED_EXECUTABLE_FILE.parent.mkdir()
    browser_runtime.BAKED_EXECUTABLE_FILE.write_text(f"{baked_binary}\n", encoding="utf-8")
    assert browser_runtime.chromium_executable() == str(baked_binary)

    binary, _ = _fake_pm_chromium(homes / "tools")
    assert browser_runtime.chromium_executable() == str(binary)


def test_baked_path_to_a_missing_binary_is_ignored_and_hinted(homes):
    browser_runtime.BAKED_EXECUTABLE_FILE.parent.mkdir()
    browser_runtime.BAKED_EXECUTABLE_FILE.write_text(str(homes / "gone"), encoding="utf-8")
    assert browser_runtime.chromium_executable() is None
    assert "pull the current Hermes image" in browser_runtime.chromium_missing_hint()


@pytest.mark.platforms("posix")
def test_system_chromium_only_where_pm_builds_none(homes, monkeypatch):
    bindir = homes / "bin"
    bindir.mkdir()
    exe = bindir / "chromium-browser"
    exe.write_text("#!/bin/sh\n", encoding="utf-8")
    exe.chmod(0o755)
    monkeypatch.setenv("PATH", str(bindir))
    # A target pm builds Chromium for: a system chromium on PATH is not picked up.
    monkeypatch.setattr(pm, "current_target", lambda: "linux-x64")
    assert browser_runtime.chromium_executable() is None
    assert browser_runtime.chromium_missing_hint() == "Chromium is not installed: run `hermes pm install chromium`."
    # Termux (linux-arm64-bionic): pm builds no Chromium, the system one is used.
    monkeypatch.setattr(pm, "current_target", lambda: "linux-arm64-bionic")
    assert browser_runtime.chromium_executable() == str(exe)


def test_termux_hint_never_mentions_npm(homes, monkeypatch):
    from hermes_platform.host import runtime

    monkeypatch.setattr(runtime, "is_termux", lambda: True)
    hint = browser_runtime.chromium_missing_hint()
    assert "pkg install" in hint and "npm" not in hint and "npx" not in hint


@pytest.mark.platforms("posix")
def test_child_processes_launch_hermes_chromium_never_the_users_browser(homes, monkeypatch):
    """Lighthouse and Puppeteer find a browser through CHROME_PATH / PUPPETEER_EXECUTABLE_PATH; without them
    they start the user's installed Chrome, which on macOS asks for a keychain the agent's HOME doesn't have."""
    import subprocess

    from tools.environments.local import build_subprocess_env

    binary, _ = _fake_pm_chromium(homes / "tools")
    binary.write_text('#!/bin/sh\nprintf "%s\\n" "$0" "$@"\n', encoding="utf-8")  # echoes how it was started
    env = build_subprocess_env({"PATH": os.environ.get("PATH", ""), "HERMES_HOME": str(homes / "home"),
                                "CHROME_PATH": "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"})
    script = env["CHROME_PATH"]
    assert env["PUPPETEER_EXECUTABLE_PATH"] == script
    assert script.startswith(str(homes / "home")), "the inherited path to the user's Chrome is replaced"

    started = subprocess.run([script, "--headless=new", "about:blank"], capture_output=True, text=True, check=True)
    assert started.stdout.splitlines() == [str(binary), "--use-mock-keychain", "--password-store=basic",
                                           "--headless=new", "about:blank"]


@pytest.mark.platforms("posix")
def test_child_browser_refuses_rather_than_falling_back_when_none_is_installed(homes):
    import subprocess

    env = {"HERMES_HOME": str(homes / "home")}
    browser_runtime.pin_child_browser(env)
    refused = subprocess.run([env["CHROME_PATH"], "about:blank"], capture_output=True, text=True)
    assert refused.returncode == 1
    assert "hermes pm install chromium" in refused.stderr and "user's own browser is never used" in refused.stderr

    # Installing Hermes's Chromium later rewrites the script once the remembered answer expires.
    binary, _ = _fake_pm_chromium(homes / "tools")
    browser_runtime._child_browser_cache.clear()
    browser_runtime.pin_child_browser(env)
    assert str(binary) in open(env["CHROME_PATH"], encoding="utf-8").read()


@pytest.mark.platforms("posix")
def test_child_browser_never_breaks_a_spawn_or_falls_back_to_the_users_browser(homes):
    """A home the script can't be written to still gets a browser that isn't the user's, and no error."""
    unwritable = homes / "read-only"
    unwritable.mkdir()
    unwritable.chmod(0o500)
    try:
        env = {"HERMES_HOME": str(unwritable)}
        browser_runtime.pin_child_browser(env)
        assert env["CHROME_PATH"] == "/usr/bin/false"
        browser_runtime._child_browser_cache.clear()
        binary, _ = _fake_pm_chromium(homes / "tools")
        browser_runtime.pin_child_browser(env)
        assert env["CHROME_PATH"] == str(binary)
    finally:
        unwritable.chmod(0o700)
    assert "CHROME_PATH" not in (lone := {}) and browser_runtime.pin_child_browser(lone) is None and lone == {}
