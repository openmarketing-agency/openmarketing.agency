"""Upgrade the shipped OMA persona without replacing user customizations."""

from hashlib import sha256
from pathlib import Path

import pytest

from hermes_cli._startup_fast import project_root_str
from hermes_cli.config import ensure_hermes_home
from hermes_cli.default_soul import _normalize_soul, is_legacy_template_soul, starter_soul


# Every persona OMA shipped before the current one, oldest first. A stock copy of any of them upgrades.
SHIPPED = ("before-paused-create", "before-generated-assets", "before-public-files", "before-marketing-voice",
           "before-status-layout", "before-plain-words", "before-chat-layouts", "before-first-line")


@pytest.mark.parametrize("shipped", SHIPPED)
@pytest.mark.parametrize("customized", [False, True])
def test_upgrades_only_stock_oma_persona(tmp_path, monkeypatch, customized, shipped):
    fixture = Path(__file__).parents[1] / "fixtures" / f"oma-default-soul-{shipped}.md"
    existing = fixture.read_text(encoding="utf-8")
    if customized:
        existing += "\nUse British spelling.\n"
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    assert not is_legacy_template_soul(existing, home=tmp_path / "profiles" / "cloned")
    soul_path = tmp_path / "SOUL.md"
    soul_path.write_text(existing, encoding="utf-8")
    ensure_hermes_home()
    expected = existing if customized else starter_soul(tmp_path)
    assert soul_path.read_text(encoding="utf-8") == expected


def test_upgrades_previous_stock_oma_profile_opening(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    (tmp_path / "SOUL.md").write_text(
        "You are OMA Agent built by Open Marketing Agency powered by Hermes Agent.", encoding="utf-8",
    )
    ensure_hermes_home()

    assert (tmp_path / "SOUL.md").read_text(encoding="utf-8").startswith(
        "You are OMA Agent, built by Open Marketing Agency.",
    )


# The persona this build ships. An edit to SOUL.md changes it: add the old text as a fixture in SHIPPED and its
# fingerprint to _PREVIOUS_OMA_SOUL_SHA256 first, or every stock install keeps the old persona for good.
CURRENT = "efecb8f69cdfc127f646dd14c25c41abfcc88ac19ccf77db3a9415b4e79c8ce6"


def test_a_persona_edit_keeps_installs_upgrading():
    shipped = (Path(project_root_str()) / "SOUL.md").read_text(encoding="utf-8-sig")
    assert sha256(_normalize_soul(shipped).encode("utf-8")).hexdigest() == CURRENT, (
        "SOUL.md changed: keep its previous text upgradable (fixture + fingerprint), then update CURRENT")
