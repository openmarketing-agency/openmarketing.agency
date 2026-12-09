"""Standalone OMA records adopt existing profiles without taking over their runtime."""

from hashlib import sha256
from pathlib import Path
import shutil

import pytest

from hermes_cli.config import atomic_config_replace, read_user_config_raw
from hermes_cli.oma_campaigns.source import read_mapping

BASE_TOOLSETS = ["file", "terminal", "web", "skills", "memory", "session_search", "browser"]


def _profile(path: Path, model, soul: str) -> Path:
    path.mkdir(parents=True, exist_ok=True)
    atomic_config_replace(path / "config.yaml", {
        "model": model, "agent": {"enabled_toolsets": BASE_TOOLSETS},
        "tools": {"tool_search": {"enabled": "on", "eager_toolsets": ["file", "skills", "memory"]}},
        "mcp_servers": {"legacy": {"headers": {"Authorization": "fixture-private-value"}}},
    })
    (path / "SOUL.md").write_text(soul, encoding="utf-8")
    return path


def test_startup_adopts_existing_profiles_and_bundles_default_only_skills(tmp_path, monkeypatch):
    from agent.runtime_scope import bind_profile_scope
    from agent.skill_selection import OMA_DEFAULT_ONLY_SKILLS, OMA_RETIRED_SKILLS
    from hermes_cli.oma_campaigns.standalone import seed_standalone_agents
    from tools import skills_tool
    import json

    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    _profile(tmp_path, "openrouter/test-model", "Custom default persona")
    maintenance = _profile(tmp_path / "profiles" / "maintenance", {"api_key": "fixture-private-value"}, "Custom ops persona")
    native_files = {p: p.read_bytes() for profile in (tmp_path, maintenance)
                    for p in (profile / "config.yaml", profile / "SOUL.md")}
    source = Path(__file__).resolve().parents[2]
    seed_standalone_agents(tmp_path, install_dir=source)
    assert not list((tmp_path / "oma-bundle" / "skills").rglob("open-webui"))
    records = tmp_path / "oma" / "agents"
    default, ops = (records / role for role in ("default", "maintenance"))
    refs = OMA_DEFAULT_ONLY_SKILLS - OMA_RETIRED_SKILLS
    saved = read_mapping(default / "config.yaml")
    assert saved["model"] == "openrouter/test-model" and saved["campaign_id"] is None
    for profile, record in ((tmp_path, default), (maintenance, ops)):
        assert read_mapping(record / "config.yaml")["oma_skills"] == ["humanizer"]
        with bind_profile_scope(profile, hydrate_secrets=False):
            loaded = json.loads(skills_tool.skill_view("humanizer", preprocess=False))
        assert loaded["success"], loaded
        installed = profile / "skills" / "humanizer"
        assert Path(loaded["skill_dir"]) == installed
        canonical = source / "oma-bundle" / "skills" / "writing" / "humanizer"
        for name in ("SKILL.md", "LICENSE"):
            assert (installed / name).read_bytes() == (canonical / name).read_bytes()
        assert "humanizer" not in read_user_config_raw(profile / "config.yaml").get("skills", {}).get("auto_load", [])
    assert {p: p.read_bytes() for p in native_files} == native_files
    assert "model" not in read_mapping(ops / "config.yaml") and "mcp_servers" not in saved
    assert (default / "SOUL.md").read_bytes() == b"Custom default persona"
    assert (ops / "SOUL.md").read_bytes() == b"Custom ops persona"
    assert {row["name"] for row in json.loads(skills_tool.skills_search("oma"))["skills"]} >= refs
    assert not json.loads(skills_tool.skill_view("oma/oma-operations", preprocess=False))["success"]
    with bind_profile_scope(maintenance, hydrate_secrets=False):
        assert not json.loads(skills_tool.skill_view("oma/oma-campaigns", preprocess=False))["success"]
        assert json.loads(skills_tool.skill_view("oma/oma-operations", preprocess=False))["success"]

    atomic_config_replace(default / "config.yaml", {**saved, "model": "operator-edit", "agent": {"enabled_toolsets": []}})
    (default / "SOUL.md").write_text("Operator edit", encoding="utf-8")
    edited = (default / "config.yaml").read_bytes()
    seed_standalone_agents(tmp_path, install_dir=source)
    assert (default / "config.yaml").read_bytes() == edited
    assert (default / "SOUL.md").read_bytes() == b"Operator edit"
    assert read_user_config_raw(tmp_path / "config.yaml")["model"] == "openrouter/test-model"


@pytest.mark.platforms("posix")
def test_fresh_maintenance_seed_from_a_read_only_release(tmp_path, monkeypatch):
    from hermes_cli import config_home
    from hermes_cli.oma_campaigns.standalone import main

    home = tmp_path / "agent"
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setenv("HERMES_HOME", str(home))
    assert config_home.seed_config_file(home / "config.yaml")
    source = Path(__file__).resolve().parents[2]
    template = tmp_path / "sealed-template"
    shutil.copytree(config_home.MAINTENANCE_TEMPLATE, template)
    monkeypatch.setattr(config_home, "MAINTENANCE_TEMPLATE", template)
    skills = template / "skills"
    for path in (*skills.rglob("*"), skills):
        path.chmod(0o555 if path.is_dir() else 0o444)

    assert main(["seed", "--install-dir", str(source), "--ensure-maintenance"]) == 0
    record = read_mapping(home / "oma/agents/maintenance/config.yaml")
    assert record["oma_skills"] == ["humanizer"]
    installed = home / "profiles/maintenance/skills/oma-operations/SKILL.md"
    bundled = skills / "oma-operations/SKILL.md"
    assert installed.read_bytes() == bundled.read_bytes()
    assert installed.stat().st_mode & 0o200
    assert bundled.stat().st_mode & 0o222 == 0


def test_startup_provides_analytics_skills_to_an_existing_campaign_analyst(tmp_path, monkeypatch):
    import json
    from agent.runtime_scope import bind_profile_scope
    from hermes_cli.oma_campaigns.standalone import seed_standalone_agents
    from tools.skills_tool import skill_view

    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    _profile(tmp_path, "openrouter/test-model", "Default persona")
    analyst = _profile(tmp_path / "profiles" / "demo__analyst", "openrouter/test-model", "Analyst persona")
    writer = _profile(tmp_path / "profiles" / "demo__writer", "openrouter/test-model", "Writer persona")
    campaign = tmp_path / "oma/campaigns/demo"
    campaign.mkdir(parents=True)
    (campaign / "config.yaml").write_text(
        "id: demo\ninstallation_state: installed\nagents: [demo__analyst, demo__writer]\n", encoding="utf-8",
    )
    (tmp_path / "oma-bundle/skills").mkdir(parents=True)
    seed_standalone_agents(tmp_path, install_dir=Path(__file__).resolve().parents[2])

    for name in ("analytics-dataset", "ga4-analytics", "google-search-analytics",
                 "composio-analytics", "social-media-analytics"):
        with bind_profile_scope(analyst, hydrate_secrets=False):
            loaded = json.loads(skill_view(name, preprocess=False))
            assert loaded["success"], loaded
        with bind_profile_scope(writer, hydrate_secrets=False):
            assert not json.loads(skill_view(name, preprocess=False))["success"]
    assert (analyst / "SOUL.md").read_text(encoding="utf-8") == "Analyst persona"


def test_startup_retry_keeps_local_collision_and_retries_failed_record_publish(tmp_path, monkeypatch):
    from agent.skill_selection import OMA_SKILL_INVENTORY
    from hermes_cli.oma_campaigns import standalone

    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    _profile(tmp_path, "root-model", "Default persona")
    maintenance = _profile(tmp_path / "profiles/maintenance", "ops-model", "Maintenance persona")
    local = maintenance / "skills/custom/editor/SKILL.md"
    local.parent.mkdir(parents=True)
    custom = b"---\nname: humanizer\n---\nKeep this local version.\n"
    local.write_bytes(custom)
    source = Path(__file__).resolve().parents[2]
    default_record = tmp_path / "oma/agents/default/config.yaml"
    link = standalone.os.link

    def interrupted(src, dst):
        if dst == default_record:
            raise OSError("interrupted publication")
        return link(src, dst)

    with monkeypatch.context() as fault:
        fault.setattr(standalone.os, "link", interrupted)
        with pytest.raises(OSError, match="interrupted publication"):
            standalone.seed_standalone_agents(tmp_path, install_dir=source)
    assert not default_record.exists()
    assert not (tmp_path / "skills/humanizer").exists()
    assert not (tmp_path / "skills" / OMA_SKILL_INVENTORY).exists()

    assert standalone.seed_standalone_agents(tmp_path, install_dir=source)["seeded"] == ["default", "maintenance"]
    assert read_mapping(default_record)["oma_skills"] == ["humanizer"]
    assert (tmp_path / "skills/humanizer/SKILL.md").is_file()
    assert local.read_bytes() == custom
    assert not (maintenance / "skills" / OMA_SKILL_INVENTORY).exists()
    assert "oma_skills" not in read_mapping(tmp_path / "oma/agents/maintenance/config.yaml")


def test_startup_does_not_restore_removed_humanizer_or_tombstoned_maintenance(tmp_path, monkeypatch):
    import json

    from agent.skill_selection import OMA_SKILL_INVENTORY
    from hermes_cli.oma_campaigns.standalone import main, sync_standalone_agent
    from hermes_constants import mark_named_profile_deleted
    from tools.skills_tool import skill_view

    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    _profile(tmp_path, "root-model", "Default persona")
    maintenance = tmp_path / "profiles/maintenance"
    mark_named_profile_deleted(maintenance)
    args = ["seed", "--install-dir", str(Path(__file__).resolve().parents[2]), "--ensure-maintenance"]
    assert main(args) == 0
    record = tmp_path / "oma/agents/default/config.yaml"
    atomic_config_replace(record, {**read_mapping(record), "oma_skills": ["humanizer", "social-strategy"]})
    sync_standalone_agent(tmp_path, "default")
    atomic_config_replace(record, {**read_mapping(record), "oma_skills": ["social-strategy"]})
    sync_standalone_agent(tmp_path, "default")
    inventory = tmp_path / "skills" / OMA_SKILL_INVENTORY
    skill = tmp_path / "skills/social-strategy/SKILL.md"
    skill.write_bytes(skill.read_bytes() + b"\nKeep my local edit.\n")
    before = {p: p.read_bytes() for p in (record, inventory, skill, tmp_path / "config.yaml", tmp_path / "SOUL.md")}

    assert main(args) == 0
    assert {p: p.read_bytes() for p in before} == before
    assert not json.loads(skill_view("humanizer", preprocess=False))["success"]
    assert not (tmp_path / "skills/humanizer").exists()
    assert not maintenance.exists()
    assert not (tmp_path / "oma/agents/maintenance").exists()


@pytest.mark.parametrize("existing_bundle", [False, True], ids=["fresh", "existing"])
def test_startup_seeds_missing_humanizer_without_replacing_shared_skills(tmp_path, monkeypatch, existing_bundle):
    import json

    from hermes_cli.oma_campaigns.standalone import seed_standalone_agents
    from tools.skills_tool import skill_view

    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    source = Path(__file__).resolve().parents[2]
    shared = tmp_path / "oma-bundle" / "skills"
    package = shared / "writing" / "humanizer"
    custom = shared / "custom" / "editorial-notes" / "SKILL.md"
    custom_text = "---\nname: editorial-notes\n---\nKeep the team's editorial notes.\n"
    if existing_bundle:
        custom.parent.mkdir(parents=True)
        custom.write_text(custom_text, encoding="utf-8")

    seed_standalone_agents(tmp_path, install_dir=source)

    loaded = json.loads(skill_view("humanizer", preprocess=False))
    assert loaded["success"], loaded
    assert loaded["name"] == "humanizer"
    assert Path(loaded["skill_dir"]) == package
    assert (package / "LICENSE").is_file()
    assert not (tmp_path / "skills" / "humanizer").exists()

    edited = package / "SKILL.md"
    edited_text = edited.read_text(encoding="utf-8") + "\nKeep this local editorial instruction.\n"
    edited.write_text(edited_text, encoding="utf-8")
    seed_standalone_agents(tmp_path, install_dir=source)
    assert edited.read_text(encoding="utf-8") == edited_text
    if existing_bundle:
        assert custom.read_text(encoding="utf-8") == custom_text


@pytest.mark.parametrize("existing_bundle", [False, True], ids=["fresh", "existing"])
def test_startup_seeds_missing_cinetic_without_replacing_local_copies(tmp_path, monkeypatch, existing_bundle):
    import json

    from hermes_cli.oma_campaigns.standalone import seed_standalone_agents
    from tools.skills_tool import skill_view

    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    shared = tmp_path / "oma-bundle" / "skills"
    package = shared / "video" / "cinetic"
    if existing_bundle:
        (shared / "writing").mkdir(parents=True)

    seed_standalone_agents(tmp_path, install_dir=Path(__file__).resolve().parents[2])

    loaded = json.loads(skill_view("cinetic", preprocess=False))
    assert loaded["success"], loaded
    assert Path(loaded["skill_dir"]) == package
    assert (package / "LICENSE.txt").is_file()
    assert (package / "kit" / "scripts" / "new-film.mjs").is_file()
    assert not any(path.is_symlink() for path in package.rglob("*"))

    edited = package / "SKILL.md"
    edited_text = edited.read_text(encoding="utf-8") + "\nUse the team's house style.\n"
    edited.write_text(edited_text, encoding="utf-8")
    seed_standalone_agents(tmp_path, install_dir=Path(__file__).resolve().parents[2])
    assert edited.read_text(encoding="utf-8") == edited_text


@pytest.mark.parametrize("existing_bundle", [False, True], ids=["fresh", "existing"])
def test_startup_seeds_both_openscreen_skills_with_the_capture_script(tmp_path, monkeypatch, existing_bundle):
    import json

    from hermes_cli.oma_campaigns.standalone import seed_standalone_agents
    from tools.skills_tool import skill_view

    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    shared = tmp_path / "oma-bundle" / "skills"
    if existing_bundle:
        (shared / "writing").mkdir(parents=True)

    seed_standalone_agents(tmp_path, install_dir=Path(__file__).resolve().parents[2])

    for name in ("openscreen-demo", "openscreen-capture"):
        loaded = json.loads(skill_view(name, preprocess=False))
        assert loaded["success"], loaded
        assert Path(loaded["skill_dir"]) == shared / "video" / name
        assert (shared / "video" / name / "LICENSE.txt").is_file()
    # The image's `capture` tool runs this same script (oma/build.sh copies it from the bundle).
    assert (shared / "video" / "openscreen-capture" / "scripts" / "capture.mjs").is_file()


def test_startup_preserves_an_existing_cinetic_in_another_category(tmp_path, monkeypatch):
    from hermes_cli.oma_campaigns.standalone import seed_standalone_agents

    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    shared = tmp_path / "oma-bundle" / "skills"
    custom = shared / "custom" / "cinetic"
    custom.mkdir(parents=True)
    (custom / "SKILL.md").write_text("---\nname: cinetic\n---\nTeam copy.\n", encoding="utf-8")

    seed_standalone_agents(tmp_path, install_dir=Path(__file__).resolve().parents[2])

    assert not (shared / "video" / "cinetic").exists()


@pytest.mark.parametrize("relative", ["write/humanizer", "custom/team-editor"], ids=["legacy", "custom"])
def test_startup_preserves_an_existing_humanizer_in_another_category(tmp_path, monkeypatch, relative):
    import json

    from hermes_cli.oma_campaigns.standalone import seed_standalone_agents
    from tools.skills_tool import skill_view

    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    shared = tmp_path / "oma-bundle" / "skills"
    custom = shared / relative
    custom.mkdir(parents=True)
    custom_file = custom / "SKILL.md"
    custom_text = "---\nname: humanizer\n---\nFollow the team's editorial style.\n"
    custom_file.write_text(custom_text, encoding="utf-8")

    seed_standalone_agents(tmp_path, install_dir=Path(__file__).resolve().parents[2])

    loaded = json.loads(skill_view("humanizer", preprocess=False))
    assert loaded["success"], loaded
    assert Path(loaded["skill_dir"]) == custom
    assert custom_file.read_text(encoding="utf-8") == custom_text
    assert not (shared / "writing" / "humanizer").exists()


def test_startup_seeds_each_standalone_record_from_its_native_starter(tmp_path, monkeypatch):
    from hermes_cli.config_home import seed_install_config
    from hermes_cli.oma_campaigns.standalone import main, sync_standalone_agent

    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    monkeypatch.setenv("HERMES_DISABLE_LAZY_INSTALLS", "1")
    seed_install_config()
    paths = {
        "default": tmp_path / "config.yaml",
        "maintenance": tmp_path / "profiles" / "maintenance" / "config.yaml",
    }
    before = {role: path.read_bytes() for role, path in paths.items()}

    assert main(["seed", "--ensure-maintenance"]) == 0

    for role, path in paths.items():
        native = read_user_config_raw(path)
        saved = read_mapping(tmp_path / "oma" / "agents" / role / "config.yaml")
        keys = ["agent", "tools", "skills", "approvals", "_config_version"]
        if role == "default":
            keys.append("kanban")
        else:
            assert "kanban" not in saved
        assert {key: saved[key] for key in keys} == {key: native[key] for key in keys}
        assert "_default_plugins_installed" not in saved
        assert sync_standalone_agent(tmp_path, role)["updated"] == []
        assert path.read_bytes() == before[role]


def test_startup_adopts_saved_plugin_state_without_copying_other_native_settings(tmp_path, monkeypatch):
    from hermes_cli.oma_campaigns.standalone import seed_standalone_agents

    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    plugins = {"enabled": ["camofox"], "disabled": []}
    atomic_config_replace(tmp_path / "config.yaml", {
        "agent": {"enabled_toolsets": [], "max_turns": 99},
        "tools": {"tool_search": {"enabled": "off", "eager_toolsets": None, "listing": "off"}},
        "skills": {"disabled": [], "extra_dirs": ["/private/local-skills"]},
        "plugins": {**plugins, "settings": {"example": {"api_key": "fixture-private-value"}}},
        "_default_plugins_installed": ["camofox"],
    })
    assert seed_standalone_agents(tmp_path)["seeded"] == ["default"]
    saved = read_mapping(tmp_path / "oma" / "agents" / "default" / "config.yaml")
    assert saved["plugins"] == plugins
    assert saved["_default_plugins_installed"] == ["camofox"]
    assert saved["agent"] == {"enabled_toolsets": []}
    assert saved["skills"] == {"disabled": []}
    assert saved["tools"]["tool_search"]["eager_toolsets"] is None


@pytest.mark.parametrize("role", ["default", "maintenance"])
def test_sync_applies_only_saved_settings_to_the_owning_profile(tmp_path, monkeypatch, role):
    from hermes_cli.oma_campaigns.standalone import StaleRecord, seed_standalone_agents, sync_standalone_agent

    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    root = _profile(tmp_path, "root-model", "Default persona")
    ops = _profile(tmp_path / "profiles" / "maintenance", "ops-model", "Maintenance persona")
    native, untouched = (root, ops) if role == "default" else (ops, root)
    untouched_bytes = (untouched / "config.yaml").read_bytes()
    seed_standalone_agents(tmp_path, install_dir=Path(__file__).resolve().parents[2])
    source = tmp_path / "oma" / "agents" / role
    record = source / "config.yaml"
    old_revision = sha256(record.read_bytes()).hexdigest()
    settings = {"model": {"default": "new-model", "api_key": "${MODEL_KEY}"},
                "integration_connections": {"docs": {"source": "external-mcp", "endpoint_id": "example"}}}
    atomic_config_replace(record, {**read_mapping(record), **settings,
                                   "agent": {"enabled_toolsets": ["mcp-oma-external-docs"], "disabled_toolsets": ["tts"],
                                             "reasoning_effort": "high", "max_turns": 99},
                                   "tools": {"tool_search": {"enabled": "off", "eager_toolsets": None}}})
    (source / "SOUL.md").write_text("Updated persona.\n", encoding="utf-8")
    with pytest.raises(StaleRecord):
        sync_standalone_agent(tmp_path, role, revision=old_revision)
    assert read_user_config_raw(native / "config.yaml")["model"] != settings["model"]

    assert set(sync_standalone_agent(tmp_path, role)["updated"]) == {
        "model", "mcp_servers", "_oma_managed_mcp_servers", "agent.enabled_toolsets", "agent.disabled_toolsets",
        "agent.reasoning_effort", "SOUL.md", "approvals.deny",
    }
    applied = read_user_config_raw(native / "config.yaml")
    assert applied["model"] == settings["model"]
    assert applied["mcp_servers"]["oma-external-docs"] == {"oma_approved_endpoint": "example"}
    assert "integration_connections" not in applied and "mcp_servers" not in read_mapping(record)
    assert "mcp-oma-external-docs" in applied["agent"]["enabled_toolsets"]
    assert applied["agent"]["disabled_toolsets"] == ["tts"]
    assert applied["agent"]["reasoning_effort"] == "high"
    assert applied["tools"]["tool_search"] == {"enabled": "on", "eager_toolsets": ["file", "skills", "memory"]}
    assert (native / "SOUL.md").read_bytes() == b"Updated persona.\n"
    assert (untouched / "config.yaml").read_bytes() == untouched_bytes
    assert sync_standalone_agent(tmp_path, role)["updated"] == []


def test_sync_refuses_to_override_an_explicit_exclusion_of_required_tools(tmp_path, monkeypatch):
    from hermes_cli.oma_campaigns.standalone import seed_standalone_agents, sync_standalone_agent

    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    _profile(tmp_path, "existing-model", "Default persona")
    seed_standalone_agents(tmp_path)
    record = tmp_path / "oma/agents/default/config.yaml"
    saved = read_mapping(record)
    atomic_config_replace(record, {**saved, "model": "must-not-apply", "agent": {
        **saved["agent"], "disabled_toolsets": ["debugging"],
    }})
    with pytest.raises(ValueError, match=r"agent\.disabled_toolsets.*debugging"):
        sync_standalone_agent(tmp_path, "default")
    assert read_user_config_raw(tmp_path / "config.yaml")["model"] == "existing-model"


def test_standalone_sync_saves_explicit_env_and_tracks_names(tmp_path, monkeypatch):
    from agent.secret_scope import load_env_file
    from hermes_cli.oma_campaigns.standalone import seed_standalone_agents, sync_standalone_agent

    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    _profile(tmp_path, "root-model", "Default persona")
    ops = _profile(tmp_path / "profiles" / "maintenance", "ops-model", "Maintenance persona")
    seed_standalone_agents(tmp_path)
    target = tmp_path / "oma" / "agents" / "maintenance" / "config.yaml"
    values = {"EXTRA_TOOL_TOKEN": "fixture-explicit-value"}
    assert sync_standalone_agent(tmp_path, "maintenance", env=values)["updated"] == ["agent.enabled_toolsets", "approvals.deny", "env"]
    assert sync_standalone_agent(tmp_path, "maintenance", env={})["updated"] == []
    assert load_env_file(ops / ".env") == values
    assert not (tmp_path / ".env").exists()
    saved = read_mapping(target)
    assert saved["all-keys"] == saved["available-keys"] == ["EXTRA_TOOL_TOKEN"]
    assert values["EXTRA_TOOL_TOKEN"] not in target.read_text()


def test_sync_updates_and_prunes_managed_packages_without_touching_unrelated_skills(tmp_path, monkeypatch):
    import json
    import shutil

    from hermes_cli.oma_campaigns.standalone import seed_standalone_agents, sync_standalone_agent
    from tools import skills_tool

    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    _profile(tmp_path, "root-model", "Default persona")
    source = Path(__file__).resolve().parents[2]
    seed_standalone_agents(tmp_path, install_dir=source)
    record = tmp_path / "oma" / "agents" / "default" / "config.yaml"
    config = read_mapping(record)
    shared = tmp_path / "oma-bundle" / "skills"
    bundle = shared / "social-media-skills" / "social-strategy"
    starter = tmp_path / "skills" / "oma-brand"
    shutil.copytree(shared / "oma" / "oma-brand", starter)
    starter_bytes = (starter / "SKILL.md").read_bytes()
    local = tmp_path / "skills" / "personal"
    local.mkdir(parents=True)
    (local / "SKILL.md").write_text("---\nname: personal\n---\nKeep me", encoding="utf-8")
    atomic_config_replace(record, {**config, "oma_skills": ["social-strategy"]})
    assert sync_standalone_agent(tmp_path, "default")["updated"] == ["agent.enabled_toolsets", "approvals.deny", "oma_skills"]
    installed = tmp_path / "skills" / "social-strategy"
    assert (starter / "SKILL.md").read_bytes() == starter_bytes
    assert (installed / "SKILL.md").read_bytes() == (bundle / "SKILL.md").read_bytes()
    (bundle / "extra.md").write_text("Edited source package", encoding="utf-8")
    sync_standalone_agent(tmp_path, "default")
    assert (installed / "extra.md").read_text(encoding="utf-8") == "Edited source package"

    atomic_config_replace(record, {key: value for key, value in config.items() if key != "oma_skills"})
    assert sync_standalone_agent(tmp_path, "default")["updated"] == []
    assert installed.is_dir()

    atomic_config_replace(record, {**config, "model": "don't-apply", "oma_skills": ["omactl", "unavailable"]})
    with pytest.raises(ValueError, match="eligible OMA package"):
        sync_standalone_agent(tmp_path, "default")
    assert installed.is_dir() and read_mapping(tmp_path / "config.yaml")["model"] == "root-model"

    atomic_config_replace(record, {**config, "oma_skills": []})
    assert sync_standalone_agent(tmp_path, "default")["updated"] == ["oma_skills"]
    assert not installed.exists() and bundle.exists() and local.exists()
    assert not json.loads(skills_tool.skill_view("social-strategy", preprocess=False))["success"]
    assert (starter / "SKILL.md").read_bytes() == starter_bytes
    atomic_config_replace(record, {**config, "oma_skills": ["social-strategy"]})
    sync_standalone_agent(tmp_path, "default")
    assert json.loads(skills_tool.skill_view("social-strategy", preprocess=False))["skill_dir"] == str(installed)


def test_legacy_inventory_does_not_own_or_hide_starters(tmp_path, monkeypatch):
    import json

    from agent.skill_selection import OMA_SKILL_INVENTORY
    from hermes_cli.oma_campaigns.standalone import seed_standalone_agents, sync_standalone_agent
    from tools import skills_tool

    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    _profile(tmp_path, "root-model", "Default persona")
    seed_standalone_agents(tmp_path, install_dir=Path(__file__).resolve().parents[2])
    record = tmp_path / "oma" / "agents" / "default" / "config.yaml"
    atomic_config_replace(record, {**read_mapping(record), "oma_skills": []})
    starter = tmp_path / "skills" / "oma-brand" / "SKILL.md"
    starter.parent.mkdir(parents=True)
    starter.write_text("---\nname: oma-brand\n---\nKeep my edits", encoding="utf-8")
    inventory = tmp_path / "skills" / OMA_SKILL_INVENTORY
    inventory.write_text(json.dumps({"owned": {"oma-brand": "oma-brand"}, "pruned": ["oma-agents"]}), encoding="utf-8")

    assert json.loads(skills_tool.skill_view("oma-agents", preprocess=False))["success"]
    assert sync_standalone_agent(tmp_path, "default")["updated"] == ["agent.enabled_toolsets", "approvals.deny", "oma_skills"]
    assert json.loads(inventory.read_text(encoding="utf-8")) == {"owned": {}, "pruned": []}
    assert starter.read_text(encoding="utf-8").endswith("Keep my edits")


def test_sync_rejects_non_standalone_or_missing_profiles(tmp_path, monkeypatch):
    from hermes_cli.oma_campaigns.standalone import seed_standalone_agents, sync_standalone_agent

    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    _profile(tmp_path, "root-model", "Default persona")
    seed_standalone_agents(tmp_path)
    with pytest.raises(FileNotFoundError):
        sync_standalone_agent(tmp_path, "maintenance")
    record = tmp_path / "oma" / "agents" / "default" / "config.yaml"
    atomic_config_replace(record, {**read_mapping(record), "campaign_id": "demo"})
    with pytest.raises(ValueError, match="standalone"):
        sync_standalone_agent(tmp_path, "default")
    with pytest.raises(ValueError):
        sync_standalone_agent(tmp_path, "demo__publisher")


def test_native_seed_keeps_oma_operations_outside_extra_skill_sync(tmp_path, monkeypatch):
    from hermes_cli.oma_campaigns.standalone import main, sync_standalone_agent

    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    _profile(tmp_path, "root-model", "Default persona")
    source = Path(__file__).resolve().parents[2]
    assert main(["seed", "--install-dir", str(source), "--ensure-maintenance"]) == 0
    installed = tmp_path / "profiles" / "maintenance" / "skills" / "oma-operations" / "SKILL.md"
    assert installed.is_file()
    record = tmp_path / "oma" / "agents" / "maintenance" / "config.yaml"
    config = read_mapping(record)
    atomic_config_replace(record, {**config, "oma_skills": ["omactl", "oma-operations"]})
    assert sync_standalone_agent(tmp_path, "maintenance")["updated"] == ["oma_skills"]
    atomic_config_replace(record, {**config, "oma_skills": []})
    assert sync_standalone_agent(tmp_path, "maintenance")["updated"] == []
    assert installed.is_file()
    assert main(["seed", "--install-dir", str(source), "--ensure-maintenance"]) == 0
    assert installed.is_file() and read_mapping(record)["oma_skills"] == []


def test_existing_maintenance_profile_loads_replacement_without_removing_legacy_copies(tmp_path, monkeypatch):
    import json
    from agent.runtime_scope import bind_profile_scope
    from hermes_cli.oma_campaigns.standalone import main
    from tools.skills_tool import skill_view

    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    _profile(tmp_path, "root-model", "Default persona")
    maintenance = _profile(tmp_path / "profiles" / "maintenance", "ops-model", "Keep my persona")
    old_copies = [maintenance / "skills" / "omactl" / "SKILL.md",
                  tmp_path / "oma-bundle" / "skills" / "oma" / "omactl" / "SKILL.md"]
    old_content = b"---\nname: omactl\ndescription: Old commands.\n---\n\n# Old skill\n"
    for path in old_copies:
        path.parent.mkdir(parents=True)
        path.write_bytes(old_content)

    source = Path(__file__).resolve().parents[2]
    assert main(["seed", "--install-dir", str(source), "--ensure-maintenance"]) == 0
    with bind_profile_scope(maintenance, hydrate_secrets=False):
        loaded = json.loads(skill_view("oma-operations", preprocess=False))
        assert loaded["success"], loaded
        for name in ("omactl", "oma/omactl"):
            assert not json.loads(skill_view(name, preprocess=False))["success"]
    assert all(path.read_bytes() == old_content for path in old_copies)
    assert (maintenance / "SOUL.md").read_text(encoding="utf-8") == "Keep my persona"


def test_campaign_analyst_skills_are_refused_on_other_roles(tmp_path):
    from hermes_cli.oma_campaigns.source import resolve_agent_skills

    pkg = tmp_path / "social-media-analytics"
    pkg.mkdir()
    (pkg / "SKILL.md").write_text("x")
    index = {"social-media-analytics": [pkg]}
    with pytest.raises(ValueError, match="belongs to the campaign analyst"):
        resolve_agent_skills(["social-media-analytics"], "demo__orchestrator", index)
    assert resolve_agent_skills(["social-media-analytics"], "demo__analyst", index) == {"social-media-analytics": pkg}


def test_validate_agent_flags_analyst_skills_on_other_roles(tmp_path, capsys):
    from hermes_cli.oma_campaigns.__main__ import main

    record = tmp_path / "config.yaml"
    for agent_id, code in (("demo__orchestrator", 1), ("demo__analyst", 0)):
        record.write_text(f"id: {agent_id}\ncampaign_id: demo\nname: Demo\ndescription: Demo role.\n"
                          "oma_skills: [social-strategy, social-media-analytics]\n")
        assert main(["validate", "agent", str(record)]) == code
    assert "belong to the campaign analyst" in capsys.readouterr().err
