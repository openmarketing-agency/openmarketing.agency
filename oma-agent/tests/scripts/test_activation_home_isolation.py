"""``hermes_isolate_home`` (scripts/_activation.sh): the OMA checkout stays off the account's Hermes.

An OMA developer usually also runs an installed Hermes, and a Hermes agent's
shell exports its ``HERMES_HOME``. Activation that resolved to that home would
read and write the installed Hermes's config, sessions and credentials, and a
``pm install`` into ``~/.hermes/tools`` re-stages this checkout's pins over the
ones it runs on. Every activation path (``activate``, ``activate.fish``,
``scripts/run-in-hermes-env``) asks this function, so it is pinned directly.
"""

from __future__ import annotations

import os
import subprocess
from pathlib import Path

import pytest

from tests.pm.activation_support import bash, posix

LIBRARY = Path(__file__).resolve().parents[2] / "scripts" / "_activation.sh"
REPORT = 'printf "%s|%s" "$HERMES_HOME" "${HERMES_RUNTIME_DIR-unset}"'


def _isolate(home: Path, **env: str) -> tuple[str, str]:
    child = {key: value for key, value in os.environ.items()
             if key not in ("HERMES_HOME", "HERMES_RUNTIME_DIR")}
    child.update(HOME=posix(home), **env)
    result = subprocess.run(
        [bash(), "-c", f'. "{posix(LIBRARY)}" && hermes_isolate_home && {REPORT}'],
        capture_output=True, text=True, env=child, check=True,
    )
    hermes_home, runtime_dir = result.stdout.split("|")
    return hermes_home, runtime_dir


@pytest.mark.platforms("posix")
@pytest.mark.parametrize("inherited", [None, ".hermes", ".hermes/", ".hermes/profiles/coder"])
def test_the_account_home_moves_to_a_separate_dev_home(tmp_path: Path, inherited):
    env = {} if inherited is None else {"HERMES_HOME": f"{posix(tmp_path)}/{inherited}"}
    dev = f"{posix(tmp_path)}/.oma-agent-dev"
    assert _isolate(tmp_path, **env) == (dev, f"{dev}/tools")


@pytest.mark.platforms("posix")
def test_a_link_to_the_account_home_moves_too(tmp_path: Path):
    (tmp_path / ".hermes").mkdir()
    (tmp_path / "linked").symlink_to(tmp_path / ".hermes")
    dev = f"{posix(tmp_path)}/.oma-agent-dev"
    assert _isolate(tmp_path, HERMES_HOME=posix(tmp_path / "linked")) == (dev, f"{dev}/tools")


@pytest.mark.platforms("posix")
def test_an_explicit_home_and_store_elsewhere_are_kept(tmp_path: Path):
    custom = posix(tmp_path / "work-home")
    assert _isolate(tmp_path, HERMES_HOME=custom) == (custom, "unset")
    store = posix(tmp_path / "store")
    assert _isolate(tmp_path, HERMES_HOME=custom, HERMES_RUNTIME_DIR=store) == (custom, store)


@pytest.mark.platforms("posix")
def test_the_account_tool_store_is_never_kept(tmp_path: Path):
    custom = posix(tmp_path / "work-home")
    account_store = f"{posix(tmp_path)}/.hermes/tools"
    assert _isolate(tmp_path, HERMES_HOME=custom, HERMES_RUNTIME_DIR=account_store) == (custom, f"{custom}/tools")
