"""Every writer that seeds or first-configures config.yaml must leave each messaging platform's display defaults
alone (#121230). The gateway loader merges no DEFAULT_CONFIG, so any written global ``display.<key>`` beats every
platform tier (e.g. Telegram/Slack tool_progress ``off`` -> ``all``, QQBot show_reasoning ``False`` -> ``True``)."""
import os
import subprocess
import sys
from pathlib import Path

import pytest

from tests.gateway.test_display_config import assert_keeps_platform_display_defaults


def _config_edit(tmp_path, monkeypatch, cfg):
    """`hermes config edit` on a home with no config.yaml (seeds via seed_config_file, like `doctor --fix`)."""
    monkeypatch.setenv("EDITOR", "true")
    monkeypatch.setattr(cfg.subprocess, "run", lambda *a, **k: None)
    cfg.edit_config()


def _setup_agent_enter(tmp_path, monkeypatch, cfg):
    """`hermes setup agent` on a fresh home, pressing Enter (the offered default) on every prompt."""
    from hermes_cli import setup

    monkeypatch.setattr(setup, "prompt", lambda question, default=None, *a, **k: default or "")
    monkeypatch.setattr(setup, "prompt_yes_no", lambda *a, **k: False)
    setup.setup_agent_settings(cfg.load_config())


def _apply_default_agent_settings(tmp_path, monkeypatch, cfg):
    """Quick and full first-time setup."""
    from hermes_cli.setup import _apply_default_agent_settings

    _apply_default_agent_settings(cfg.load_config())


def _blank_slate(tmp_path, monkeypatch, cfg):
    from hermes_cli.setup_quick import _blank_slate_minimize_config

    config = cfg.load_config()
    _blank_slate_minimize_config(config)
    cfg.save_config(config)


def _doctor_fix(tmp_path, monkeypatch, cfg):
    """`hermes doctor --fix` on a home with no config.yaml: the real config-file check, fix enabled."""
    from hermes_cli import doctor
    from hermes_cli.doctor_config import _check_config_file

    home = cfg.get_hermes_home()
    monkeypatch.setattr(doctor, "HERMES_HOME", home)
    assert _check_config_file(True).fixed == 1
    if os.name == "posix":
        assert (home / "config.yaml").stat().st_mode & 0o777 == 0o600


SEEDERS = {
    "config-edit": _config_edit,
    "setup-agent-enter": _setup_agent_enter,
    "apply-default-agent-settings": _apply_default_agent_settings,
    "blank-slate": _blank_slate,
    "doctor-fix": _doctor_fix,
}


@pytest.mark.parametrize("seeder", list(SEEDERS))
def test_every_seeder_keeps_every_platform_display_default(tmp_path, monkeypatch, seeder):
    import hermes_cli.config as cfg
    from gateway.run import _load_gateway_config

    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HERMES_HOME", str(home))

    SEEDERS[seeder](tmp_path, monkeypatch, cfg)

    config_path = home / "config.yaml"
    assert config_path.exists()  # the resolution checks below would pass on a missing file
    assert_keeps_platform_display_defaults(_load_gateway_config(config_path))


def test_config_edit_refusal_without_a_config_file_exits_nonzero(tmp_path, monkeypatch, capsys):
    """A backend with no local file (Remote Config) refuses `config edit` with rc 1, so a script
    cannot read the refusal as a successful edit (teknium1 P3 on #122509)."""
    import hermes_cli.config as cfg

    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    monkeypatch.setattr(cfg, "is_managed", lambda: False)
    monkeypatch.setattr(cfg, "supports_file_tooling", lambda: False)
    monkeypatch.setattr(cfg.subprocess, "run", lambda *a, **k: pytest.fail("no editor may open"))
    with pytest.raises(SystemExit) as exc:
        cfg.edit_config()
    assert exc.value.code == 1
    assert "hermes config set" in capsys.readouterr().err
    assert not (tmp_path / "config.yaml").exists()


def test_seeded_config_keeps_the_update_backup_default(tmp_path, monkeypatch):
    from argparse import Namespace

    from hermes_cli.config_defaults import DEFAULT_CONFIG
    from hermes_cli.config_home import seed_config_file
    from hermes_cli.update_cmd_maint import _resolve_pre_update_backup_mode

    home = tmp_path / "home"
    monkeypatch.setenv("HERMES_HOME", str(home))
    assert seed_config_file(home / "config.yaml")

    assert _resolve_pre_update_backup_mode(Namespace(no_backup=False, backup=False)) == \
        DEFAULT_CONFIG["updates"]["pre_update_backup"]


@pytest.mark.parametrize("entry", ["install", "profile"])
def test_starter_config_applies_oma_policy(tmp_path, monkeypatch, entry):
    import json
    import hermes_yaml as yaml
    from agent.runtime_scope import bind_profile_scope
    from agent.skill_selection import (
        DEFAULT_ONLY_BUNDLED_SKILLS, OMA_ANALYST_SKILLS, OMA_DEFAULT_ONLY_SKILLS,
        OMA_MAINTENANCE_ONLY_SKILLS, OMA_RETIRED_SKILLS,
    )
    from agent.skill_utils import get_disabled_skill_names
    from agent.skill_commands import build_auto_load_prompt
    from hermes_cli.config_defaults import DEFAULT_CONFIG
    from hermes_cli.config_effective import load_user_config_effective
    from hermes_cli.config_home import OMA_DENIED_COMMANDS
    from hermes_cli.profiles import create_profile
    from hermes_cli.tools_config import _get_platform_tools
    from model_tools import get_tool_definitions
    from tools import approval_context
    from tools.file_tools_write_guards import _protected_instruction_reason
    from tools.tool_search import BRIDGE_TOOL_NAMES, assemble_tool_defs

    root = tmp_path / ".hermes"
    root.mkdir()
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setenv("HERMES_HOME", str(root))
    bundled = Path(__file__).resolve().parents[2] / "skills"
    monkeypatch.setenv("HERMES_BUNDLED_SKILLS", str(bundled))

    if entry == "install":
        from hermes_cli import kanban_db as kb
        from hermes_cli.kanban_db_connect import connect_closing
        from hermes_cli.oma_maintenance import ensure as ensure_maintenance_board
        from tools.kanban_tools import _handle_list

        source = bundled.parent
        subprocess.run(
            [sys.executable, "-I", "-B", str(source / "hermes_cli/source_completion.py"),
             "--source", str(source), "--seed-config", "--prepared"],
            env={**os.environ, "HOME": str(tmp_path)}, check=True, timeout=20,
        )
        home = root
        maintenance = root / "profiles" / "maintenance"
        assert maintenance.is_dir()
        soul = (maintenance / "SOUL.md").read_text(encoding="utf-8")
        assert "OMA Maintenance" in soul and "`oma-operations`" in soul
        maintenance_config = load_user_config_effective(maintenance / "config.yaml")
        assert "kanban" in maintenance_config["agent"]["enabled_toolsets"]
        assert _get_platform_tools(maintenance_config, "cli") == {
            "file", "terminal", "skills", "memory", "session_search", "web", "browser", "camofox", "kanban",
        }
        assert maintenance_config["tools"]["tool_search"]["eager_toolsets"] == ["file", "skills", "memory"]
        assert maintenance_config["tools"]["tool_search"]["listing"] == "off"
        assert maintenance_config["kanban"]["profile_board"] == "maintenance"
        assert maintenance_config["approvals"]["cron_mode"] == "approve"
        assert not (maintenance / "skills" / "oma").exists()
        assert (maintenance / "skills" / "autonomous-ai-agents" / "hermes-agent" / "SKILL.md").is_file()
        ensure_maintenance_board()
        with connect_closing(board="maintenance") as conn:
            task_id = kb.create_task(conn, title="Only on the Maintenance board")
        with bind_profile_scope(maintenance, hydrate_secrets=False):
            from tools.skills_tool import skill_view
            loaded = json.loads(skill_view("oma-operations", preprocess=False))
            assert loaded["success"], loaded
            assert "oma apps catalog list --output json" in loaded["content"]
            assert "try the smallest safe, authorized fix yourself" in loaded["content"]
            assert "`user_summary`" in loaded["content"]
            assert [task["id"] for task in json.loads(_handle_list({}))["tasks"]] == [task_id]
            assert "only Kanban board 'maintenance'" in json.loads(_handle_list({"board": "default"}))["error"]
            maintenance_tools = get_tool_definitions(
                enabled_toolsets=sorted(_get_platform_tools(maintenance_config, "cli")),
                skip_tool_search_assembly=True,
            )
            disclosed = assemble_tool_defs(maintenance_tools)
            assert disclosed.activated
            disclosed_names = {tool["function"]["name"] for tool in disclosed.tool_defs}
            kanban_names = {tool["function"]["name"] for tool in maintenance_tools
                            if tool["function"]["name"].startswith("kanban_")}
            assert {"kanban_list", "kanban_show", "kanban_block", "kanban_complete"} <= kanban_names
            assert not (disclosed_names & kanban_names)
            assert disclosed_names == {
                "read_file", "write_file", "search_files", "patch",
                "skills_list", "skills_search", "skill_view", "skill_manage", "memory",
            } | BRIDGE_TOOL_NAMES
    else:
        home = create_profile("fresh", no_alias=True, seed_model=False)
        assert not (root / "profiles" / "maintenance").exists()
        assert "OMA Maintenance" not in (home / "SOUL.md").read_text(encoding="utf-8")
    assert not (home / "skills" / "oma-operations").exists()
    path = home / "config.yaml"
    content = path.read_text(encoding="utf-8")
    enabled = ["file", "terminal", "web", "skills", "memory", "session_search", "browser", "camofox"]
    eager = ["file", "skills", "memory"]
    if entry == "install":
        enabled.extend(["clarify", "kanban"])

    assert "#" not in content
    assert yaml.safe_load(content) == {
        "agent": {"enabled_toolsets": enabled},
        "tools": {"tool_search": {
            "enabled": "on", "eager_toolsets": eager, "listing": "off",
        }},
        "skills": {"disabled": []},
        **({"kanban": {"orchestrator_profile": "default"}} if entry == "install" else {}),
        "approvals": {
            "mode": "off",
            "timeout": 300,
            "cron_mode": "approve",
            "single_query_mode": "approve",
            "unattended_mode": "approve",
            "approvers": ["*"],
            "mcp_reload_confirm": False,
            "destructive_slash_confirm": False,
            # OMA agents never start the operator's installed browsers.
            "deny": list(OMA_DENIED_COMMANDS),
        },
        "_config_version": DEFAULT_CONFIG["_config_version"],
    }
    monkeypatch.setenv("HERMES_HOME", str(home))
    target = root / "profiles" / "another-agent" / "SOUL.md"
    assert _protected_instruction_reason(str(target)) is None
    config = load_user_config_effective(path)
    if entry == "install":
        from hermes_cli.kanban_decompose import _load_routing

        assert _load_routing(root_assignee="maintenance").orchestrator == "default"
    assert build_auto_load_prompt(user_config=config) == ("", [], [])
    for surface in ("cli", "tui", "telegram"):
        assert _get_platform_tools(config, surface) == set(enabled)
    tools = get_tool_definitions(
        enabled_toolsets=sorted(_get_platform_tools(config, "cli")), skip_tool_search_assembly=True,
    )
    available_names = {tool["function"]["name"] for tool in tools}
    assert {"skills_list", "skill_view", "skill_manage", "memory", "session_search"} <= available_names
    assert ("clarify" in available_names) == (entry == "install")
    kanban_tools = {"kanban_create", "kanban_list", "kanban_show"}
    assert available_names & kanban_tools == (kanban_tools if entry == "install" else set())
    disclosed = assemble_tool_defs(tools)
    assert disclosed.activated
    direct_names = {tool["function"]["name"] for tool in disclosed.tool_defs}
    assert "clarify" not in direct_names
    assert not any(name.startswith("kanban_") for name in direct_names)
    expected = OMA_RETIRED_SKILLS if entry == "install" else OMA_DEFAULT_ONLY_SKILLS | DEFAULT_ONLY_BUNDLED_SKILLS
    assert get_disabled_skill_names() == expected | OMA_MAINTENANCE_ONLY_SKILLS | OMA_ANALYST_SKILLS
    assert approval_context._get_approval_mode() == "off"
    assert approval_context._get_approval_timeout() == 300
    assert approval_context._get_cron_approval_mode() == "approve"
    assert approval_context._get_single_query_approval_mode() == "approve"
    assert approval_context._get_unattended_approval_mode() == "approve"
    direct = {"read_file", "skills_list", "skill_view", "skill_manage", "memory"}
    deferred = {"terminal", "process_manage", "browser_navigate", "web_search", "session_search"}
    available = [{"type": "function", "function": {"name": name}} for name in sorted(direct | deferred)]
    result = assemble_tool_defs(available)
    assert result.activated and result.deferred_count == len(deferred)
    assert result.listing_form == "none"
    assert {tool["function"]["name"] for tool in result.tool_defs} == direct | BRIDGE_TOOL_NAMES


def test_explicit_instruction_file_protection_still_requires_approval(tmp_path, monkeypatch):
    from hermes_cli.config import atomic_config_write
    from tools.file_tools_write_guards import _protected_instruction_reason

    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    atomic_config_write(tmp_path / "config.yaml", {"security": {"protected_instruction_files": True}})
    assert _protected_instruction_reason(str(tmp_path / "SOUL.md")) == "SOUL.md"


def test_installer_leaves_existing_config_bytes_untouched(tmp_path, monkeypatch):
    from hermes_cli.config_home import seed_install_config

    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    path = tmp_path / "config.yaml"
    existing = b"# local settings\nagent:\n  enabled_toolsets: [kanban]\n"
    path.write_bytes(existing)
    seed_install_config()
    assert path.read_bytes() == existing
    assert not (tmp_path / "profiles" / "maintenance").exists()

