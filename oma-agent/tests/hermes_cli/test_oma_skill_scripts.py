"""The OMA launcher runs the installed scripts with the Hermes dependencies."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import sysconfig

import pytest

from scripts.build.launchers import posix_launcher


@pytest.fixture
def oma_launcher(tmp_path):
    root = Path(__file__).resolve().parents[2]
    home = tmp_path / "oma profile"
    home.mkdir()
    for skill in ("oma-onboarding", "oma-creatives", "oma-brand"):
        shutil.copytree(root / "skills/oma" / skill, home / "skills/oma" / skill,
                        ignore=shutil.ignore_patterns("__pycache__"))
    launcher = tmp_path / "bin/hermes"
    launcher.parent.mkdir()

    launcher.write_text(posix_launcher("hermes", "hermes_cli.main:main", python=sys.executable,
                                       repo=str(root), site=sysconfig.get_path("purelib"), target="posix"))
    launcher.chmod(0o700)
    env = {**os.environ, "HOME": str(tmp_path), "HERMES_HOME": str(home),
           "PYTHONPATH": str(tmp_path / "foreign python")}
    command = [str(launcher), "--run-module", "hermes_cli.oma_workspace.skill_script"]

    def run(*args):
        return subprocess.run([*command, *args], cwd=tmp_path, env=env, capture_output=True,
                              text=True, timeout=30, check=False)

    return home, run


@pytest.mark.platforms("posix")
@pytest.mark.parametrize(("helper", "path", "marker"), [
    ("board", "oma-onboarding/scripts/board.py", "merge-config"),
    ("collect", "oma-creatives/scripts/collect.py", "organic"),
    ("visual-reference", "oma-brand/scripts/camofox_visual_reference.py", "--inventory"),
])
def test_launcher_reaches_installed_helper_help(oma_launcher, helper, path, marker):
    home, run = oma_launcher
    result = run(helper, "--help")
    assert result.returncode == 0, result.stderr
    assert marker in result.stdout
    # A missing installed copy must not silently fall back to a checkout copy.
    (home / "skills/oma" / path).unlink()
    result = run(helper, "--help")
    assert result.returncode == 2
    assert "not installed" in result.stderr


@pytest.mark.platforms("posix")
def test_launcher_preserves_helper_arguments_and_exit_status(oma_launcher):
    home, run = oma_launcher
    brand = home / "brand with spaces"
    brand.mkdir()
    (brand / "config.yaml").write_text("channels: {}\n")
    result = run("collect", "sources", str(brand), "own")
    assert result.returncode == 0, result.stderr
    assert json.loads(result.stdout)
    assert (brand / "research/own/sources.yaml").is_file()
    result = run("collect", "labels", "apply", str(brand), "own")
    assert result.returncode == 2
    assert "labels apply needs a JSON file" in result.stderr


@pytest.mark.platforms("posix")
def test_launcher_rejects_unregistered_script(oma_launcher):
    _, run = oma_launcher
    result = run("../../outside.py", "--help")
    assert result.returncode == 2
    assert "invalid choice" in result.stderr
