"""Exercise Humanizer delivery guidance and on-demand loading through OMA campaign profiles."""

import json
from pathlib import Path

import pytest

from tests.skills.test_oma_campaigns_skill import bundle as bundle  # noqa: PLC0414 -- register the shared campaign fixture


@pytest.mark.parametrize("setup", ["install", "create"])
def test_new_campaign_profiles_install_humanizer_on_demand(bundle, tmp_path, capsys, setup):
    from agent.runtime_scope import bind_profile_scope
    from hermes_cli.config import atomic_config_replace, read_user_config_raw
    from hermes_cli.oma_campaigns.source import read_mapping
    from tools.skills_tool import skill_view

    home, source, main = bundle
    publisher = source / "agents/demo__publisher/config.yaml"
    atomic_config_replace(publisher, {**read_mapping(publisher), "oma_skills": ["humanizer", "shared"]})
    if setup == "create":
        definition = (source / "campaigns/demo/config.yaml").rename(tmp_path / "demo.yaml")
        command = ["create", str(definition)]
    else:
        command = ["install", "demo"]
    assert main(command) == 0, capsys.readouterr().err

    for role, expected in {
        "orchestrator": ["shared", "humanizer"], "worker": ["humanizer"],
        "publisher": ["humanizer", "shared"], "analyst": ["humanizer"],
    }.items():
        agent_id = f"demo__{role}"
        assert read_mapping(source / "agents" / agent_id / "config.yaml")["oma_skills"] == expected
        profile = home / "profiles" / agent_id
        with bind_profile_scope(profile, hydrate_secrets=False):
            loaded = json.loads(skill_view("humanizer", preprocess=False))
        assert loaded["success"], loaded
        assert Path(loaded["skill_dir"]) == profile / "skills/humanizer"
        native = read_user_config_raw(profile / "config.yaml")
        assert "oma_skills" not in native and "humanizer" not in native["skills"].get("auto_load", [])
        soul = (profile / "SOUL.md").read_text(encoding="utf-8")
        assert ("`humanizer`" in soul) == (role not in {"publisher", "analyst"})
        if role == "publisher":
            assert "publish the saved content immediately and unchanged" in soul
        if role == "analyst":
            assert "Do not publish, message accounts, or guess missing metrics." in soul


def test_legacy_campaign_provisions_only_the_new_analyst(bundle, capsys):
    import shutil

    from agent.runtime_scope import bind_profile_scope
    from hermes_cli.config import atomic_config_replace
    from hermes_cli.oma_campaigns.source import read_mapping
    from hermes_cli.oma_campaigns.sync import sync_agent
    from tools.skills_tool import skill_view

    home, source, main = bundle
    assert main(["install", "demo"]) == 0, capsys.readouterr().err
    worker = home / "profiles/demo__worker"
    worker_record = source / "agents/demo__worker/config.yaml"
    atomic_config_replace(worker_record, {**read_mapping(worker_record), "oma_skills": []})
    sync_agent(home, "demo__worker")
    analyst = home / "profiles/demo__analyst"
    shutil.rmtree(analyst)
    analyst_record = source / "agents/demo__analyst/config.yaml"
    atomic_config_replace(analyst_record, {**read_mapping(analyst_record), "oma_skills": ["shared"]})
    campaign = source / "campaigns/demo/config.yaml"
    current = read_mapping(campaign)
    atomic_config_replace(campaign, {**current, "agents": [a for a in current["agents"] if a != "demo__analyst"]})
    shutil.rmtree(home / "oma-bundle/skills/writing/humanizer")
    unchanged = {path: path.read_bytes() for path in (worker_record, worker / "SOUL.md", worker / "config.yaml")}

    for _ in range(2):
        assert main(["install", "demo"]) == 0, capsys.readouterr().err
        assert read_mapping(analyst_record)["oma_skills"] == ["shared", "humanizer"]
        assert not (worker / "skills/humanizer").exists()
        assert {path: path.read_bytes() for path in unchanged} == unchanged
    with bind_profile_scope(analyst, hydrate_secrets=False):
        loaded = json.loads(skill_view("humanizer", preprocess=False))
    assert loaded["success"], loaded
    assert Path(loaded["skill_dir"]) == analyst / "skills/humanizer"
    assert (analyst / "skills/shared/SKILL.md").is_file()


def test_campaign_default_humanizer_respects_the_authored_skill_allowlist(bundle, capsys):
    from hermes_cli.config import atomic_config_replace
    from hermes_cli.oma_campaigns.source import read_mapping

    home, source, main = bundle
    campaign = source / "campaigns/demo/config.yaml"
    worker = source / "agents/demo__worker/config.yaml"
    atomic_config_replace(worker, {**read_mapping(worker), "skills": {"enabled": ["shared"]}})
    before = {path: path.read_bytes() for path in (campaign, worker)}

    assert main(["install", "demo"]) == 1
    assert "demo__worker: configured skills would not be available: humanizer" in capsys.readouterr().err
    assert {path: path.read_bytes() for path in before} == before
    assert not (home / "profiles/demo__worker").exists()


@pytest.mark.parametrize("setup", ["install", "sync", "sync-native-persona"])
def test_campaign_writer_loads_humanizer_before_delivering_copy(bundle, capsys, setup):
    from agent.runtime_scope import bind_profile_scope
    from hermes_cli.config import atomic_config_replace, read_user_config_raw
    from hermes_cli.oma_campaigns.source import read_mapping
    from hermes_cli.oma_campaigns.standalone import seed_standalone_agents
    from hermes_cli.oma_campaigns.sync import sync_agent
    from tools.skills_tool import skill_view

    home, source, main = bundle
    seed_standalone_agents(home, install_dir=Path(__file__).resolve().parents[2])
    record = source / "agents/demo__worker/config.yaml"
    writer = home / "profiles/demo__worker"
    publisher = home / "profiles/demo__publisher"
    local_skill = writer / "skills/editorial-notes/SKILL.md"
    local_text = "---\nname: editorial-notes\n---\nKeep the team's editorial notes.\n"

    if setup != "install":
        assert main(["install", "demo"]) == 0, capsys.readouterr().err
        atomic_config_replace(record, {**read_mapping(record), "oma_skills": []})
        sync_agent(home, "demo__worker")
        assert not (writer / "skills/humanizer").exists()
        assert "humanizer" not in (writer / "SOUL.md").read_text(encoding="utf-8")
        local_skill.parent.mkdir(parents=True)
        local_skill.write_text(local_text, encoding="utf-8")
        if setup == "sync-native-persona":
            (record.parent / "SOUL.md").unlink()

    saved = read_mapping(record)
    atomic_config_replace(record, {
        **saved, "oma_skills": ["humanizer"],
        "agent": {"enabled_toolsets": ["file", "skills"]},
    })
    if setup != "install":
        assert {"SOUL.md", "oma_skills"} <= set(sync_agent(home, "demo__worker")["updated"])
        assert local_skill.read_text(encoding="utf-8") == local_text
    else:
        assert main(["install", "demo"]) == 0, capsys.readouterr().err

    with bind_profile_scope(writer, hydrate_secrets=False):
        loaded = json.loads(skill_view("humanizer", preprocess=False))
    assert loaded["success"], loaded
    assert loaded["name"] == "humanizer"
    assert Path(loaded["skill_dir"]) == writer / "skills/humanizer"
    config = read_user_config_raw(writer / "config.yaml")
    assert "humanizer" not in config.get("skills", {}).get("auto_load", [])

    writer_soul = (writer / "SOUL.md").read_text(encoding="utf-8")
    assert "I am the worker." in writer_soul
    assert "`skill_view`" in writer_soul and "`humanizer`" in writer_soul
    assert "before saving" in writer_soul and "handing off" in writer_soul
    publisher_soul = (publisher / "SOUL.md").read_text(encoding="utf-8")
    assert "humanizer" not in publisher_soul
    assert "publish the saved content immediately and unchanged" in publisher_soul

    if setup == "sync-native-persona":
        assert sync_agent(home, "demo__worker")["updated"] == []
        atomic_config_replace(record, {**read_mapping(record), "oma_skills": []})
        assert {"SOUL.md", "oma_skills"} <= set(sync_agent(home, "demo__worker")["updated"])
        restored = (writer / "SOUL.md").read_text(encoding="utf-8")
        assert "I am the worker." in restored and "`humanizer`" not in restored
