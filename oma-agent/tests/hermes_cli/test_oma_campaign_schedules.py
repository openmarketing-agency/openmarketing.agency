"""Exercise optimistic edits to campaign schedules against disposable authored and native stores."""

from datetime import UTC, datetime, timedelta
from hashlib import sha256
from http.client import HTTPResponse
import json
import os
import socket
from threading import Lock
from types import SimpleNamespace
from urllib.parse import quote

import pytest

from agent.runtime_scope import bind_profile_scope
from cron.extra_fire import RESTORE_KEY, queued
from cron.jobs import claim_dispatch, claim_job_for_fire, get_due_jobs, parse_schedule, use_cron_store
from hermes_cli.oma_campaigns import role_jobs
from hermes_cli.oma_campaigns.lifecycle import _activate_new_jobs, _control_cron, _prepare_recurring_jobs
from hermes_cli.oma_workspace.errors import WorkspaceError
from hermes_cli.oma_workspace.schedules import campaign_schedule, update_campaign_schedule
from hermes_cli.oma_workspace.server import AuthenticatedWorkspaceHandler, campaign_lifecycle_status, records
from hermes_yaml import safe_load


CAMPAIGN = "demo"
AGENT = "demo__orchestrator"
JOB = "review/monthly"
UNCHANGED = {"id": "otherjob", "name": "Unrelated native job", "schedule": {"kind": "interval", "minutes": 4}}


@pytest.fixture
def workspace(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    root = tmp_path / "oma"
    records = {
        f"campaigns/{CAMPAIGN}/config.yaml": (
            "id: demo\nname: Demo\ndescription: A test campaign\norchestrator: demo__orchestrator\n"
            "agents: [demo__orchestrator]\ninstallation_state: installed\nlifecycle_state: paused\nmode: approve\n"
        ),
        f"agents/{AGENT}/config.yaml": (
            "id: demo__orchestrator\nname: Planner\ndescription: Campaign planner\ncampaign_id: demo\n"
            "jobs:\n  - id: review/monthly\n    name: Review\n    schedule: every 1d # retain this comment\n"
            "    prompt: Review evidence.\n"
        ),
    }
    for relative, source in records.items():
        path = root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(source)
    profile = tmp_path / "profiles" / AGENT
    (profile / "cron").mkdir(parents=True)
    (profile / "config.yaml").write_text(
        "kanban: {profile_board: campaign-demo, orchestrator_profile: demo__orchestrator}\n"
    )
    return root, profile


def authored(root):
    return root / "agents" / AGENT / "config.yaml"


def campaign(root):
    return root / "campaigns" / CAMPAIGN / "config.yaml"


def edit(root, schedule, *, timezone=None, repeat=None, revision=None, agent=AGENT, job=JOB):
    return update_campaign_schedule(root, CAMPAIGN, agent, job, {
        "revision": revision or sha256(authored(root).read_bytes()).hexdigest(),
        "schedule": schedule, "timezone": timezone, "repeat": repeat,
    })


def store(profile, filename="jobs.json"):
    return profile / "cron" / filename


def write_store(profile, *, filename="jobs.json", **overrides):
    job = {"id": "review123", "oma_job_id": JOB, "name": "Review", "prompt": "Review evidence.",
           "state": "scheduled", "enabled": True, "deliver": "local", "schedule": parse_schedule("every 1d"),
           "repeat": {"times": None, "completed": 4}, "last_run_at": "2025-01-01T12:00:00+00:00",
           "last_status": "ok", **overrides}
    jobs = [job, UNCHANGED]
    store(profile, filename).write_text(json.dumps({"jobs": jobs} if filename == "jobs.json" else jobs))
    return job


def read_native(profile):
    return json.loads(store(profile).read_text())["jobs"]


def test_paused_edit_preserves_work_and_blocks_stale_dispatch(workspace):
    root, profile = workspace
    previous = write_store(profile)
    reply = edit(root, "0 9 * * MON-FRI", timezone="Asia/Kathmandu", repeat=3)
    assert reply["job"] == {"id": JOB, "name": "Review", "schedule": "0 9 * * MON-FRI",
                           "timezone": "Asia/Kathmandu", "repeat": 3}
    assert "# retain this comment" in authored(root).read_text()
    assert safe_load(authored(root).read_bytes())["jobs"][0]["prompt"] == "Review evidence."
    job, unrelated = read_native(profile)
    assert unrelated == UNCHANGED
    assert job["id"] != previous["id"] and job["state"] == "scheduled" and job["enabled"] is True
    assert job["last_run_at"] == previous["last_run_at"] and job["last_status"] == "ok"
    assert job["repeat"] == {"times": 3, "completed": 0}
    assert datetime.fromisoformat(job["next_run_at"]).hour == 9
    with bind_profile_scope(profile, hydrate_secrets=False), use_cron_store(profile):
        assert claim_job_for_fire(previous["id"]) is False
    status = campaign_schedule(root, CAMPAIGN, safe_load(campaign(root).read_bytes()))
    row, = status["jobs"]
    assert status["state"] == "ready" and row["revision"] == reply["revision"] and row["jobId"] == JOB
    assert row["state"] == "paused" and row["nextRun"] == ""


@pytest.mark.parametrize("mode", ["approve", "control"])
def test_running_campaign_rejects_changes_and_accepts_noop(workspace, mode):
    root, profile = workspace
    campaign(root).write_text(campaign(root).read_text().replace("paused", "resumed").replace("approve", mode))
    filename = role_jobs.CONTROL_JOBS if mode == "control" else "jobs.json"
    write_store(profile, filename=filename)
    before = authored(root).read_bytes(), store(profile, filename).read_bytes()
    with pytest.raises(WorkspaceError, match="Pause the campaign") as conflict:
        edit(root, "every 2h")
    assert conflict.value.status == 409
    assert edit(root, "every 1d")["revision"] == sha256(before[0]).hexdigest()
    assert (authored(root).read_bytes(), store(profile, filename).read_bytes()) == before


@pytest.mark.parametrize("schedule,timezone,repeat", [
    ("every 0m", None, None), ("in 0m", None, None), ("0 25 * * *", None, None),
    ("2001-01-01T09:00:00Z", None, None), ("every 2h", "Mars/Olympus", None),
    ("every 2h", None, True), ("in 30m", None, 2),
    ("2099-11-01T01:30:00", "America/New_York", None),
])
def test_invalid_schedules_leave_yaml_and_native_store_intact(workspace, schedule, timezone, repeat):
    root, profile = workspace
    write_store(profile)
    before = authored(root).read_bytes(), store(profile).read_bytes()
    with pytest.raises(WorkspaceError) as error:
        edit(root, schedule, timezone=timezone, repeat=repeat)
    assert error.value.status == 422
    assert (authored(root).read_bytes(), store(profile).read_bytes()) == before


def test_optimistic_revision_and_ownership(workspace):
    root, profile = workspace
    previous = write_store(profile)
    with pytest.raises(WorkspaceError) as stale:
        edit(root, "every 2h", revision="a" * 64)
    assert stale.value.status == 409
    for target in ({"agent": "another__writer"}, {"job": UNCHANGED["id"]}):
        with pytest.raises(WorkspaceError) as foreign:
            edit(root, "every 2h", **target)
        assert foreign.value.status == 404
    assert read_native(profile) == [previous, UNCHANGED]


def test_legacy_installation_uses_its_verified_native_profile(workspace, monkeypatch):
    from hermes_cli import kanban_db

    root, profile = workspace
    monkeypatch.setenv("HERMES_KANBAN_HOME", str(root.parent))
    kanban_db.create_board("campaign-demo")
    legacy = campaign(root).read_text().replace("installation_state: installed", "kanban_board: campaign-demo")
    campaign(root).write_text(legacy.replace("lifecycle_state: paused\n", ""))
    write_store(profile, next_run_at="2099-01-01T00:00:00Z")
    projected, = records(root)["campaigns"]
    assert projected["installationState"] == "installed" and projected["lifecycleState"] == "resumed"
    assert campaign_lifecycle_status(root, CAMPAIGN)["state"] == "resumed"
    row, = campaign_schedule(root, CAMPAIGN, safe_load(campaign(root).read_bytes()))["jobs"]
    assert row["state"] == "scheduled" and row["nextRun"] == "2099-01-01T00:00:00Z"
    with pytest.raises(WorkspaceError, match="Pause the campaign") as conflict:
        edit(root, "every 2h")
    assert conflict.value.status == 409

    campaign(root).write_text(legacy)
    edit(root, "every 2h")
    job, _ = read_native(profile)
    assert job["schedule"]["minutes"] == 120
    row, = campaign_schedule(root, CAMPAIGN, safe_load(campaign(root).read_bytes()))["jobs"]
    assert row["state"] == "paused"


def test_unrelated_runtime_board_cannot_be_edited(workspace):
    root, profile = workspace
    previous = write_store(profile)
    config = profile / "config.yaml"
    config.write_text(config.read_text().replace("campaign-demo", "campaign-other"))
    with pytest.raises(WorkspaceError) as error:
        edit(root, "every 2h")
    assert error.value.status == 412
    assert read_native(profile) == [previous, UNCHANGED]


def test_edit_rearms_completed_job_as_pinned_one_time(workspace):
    root, profile = workspace
    write_store(profile, state="completed", enabled=False)
    edit(root, "2099-12-01T09:30:00", timezone="Asia/Kathmandu")
    job, _ = read_native(profile)
    assert job["state"] == "paused" and job["enabled"] is False and job["next_run_at"] is None
    _activate_new_jobs([profile])
    job, _ = read_native(profile)
    assert job["state"] == "scheduled" and job["enabled"] is True
    assert job["next_run_at"] == "2099-12-01T09:30:00+05:45"
    assert job["repeat"] == {"times": 1, "completed": 0}
    assert job.get("last_run_at") is None


@pytest.mark.parametrize("scenario", ["untouched", "edited", "edited_then_resynced"])
def test_first_resume_uses_the_regular_slot_only_after_a_schedule_edit(workspace, scenario):
    root, profile = workspace
    edited = scenario != "untouched"
    if edited:
        write_store(profile, last_run_at=None, last_status=None)
        edit(root, "every 2h")
    if scenario == "edited_then_resynced":
        record = authored(root)
        record.write_text(record.read_text().replace("Review evidence.", "Review progress."))
    declared = safe_load(authored(root).read_bytes())["jobs"]
    changed = role_jobs.apply_role_jobs(profile, role_jobs.plan_role_jobs(profile, declared))
    assert changed is (scenario != "edited")

    _activate_new_jobs([profile])
    before = next(job for job in read_native(profile) if job.get("oma_job_id") == JOB)
    _prepare_recurring_jobs([profile])
    after = next(job for job in read_native(profile) if job.get("oma_job_id") == JOB)
    if edited:
        assert not queued(after)
        assert after["next_run_at"] == before["next_run_at"]
        assert datetime.fromisoformat(after["next_run_at"]) > datetime.now(UTC)
    else:
        assert queued(after)
        assert after[RESTORE_KEY] == before["next_run_at"]


def test_edit_retains_paused_state_and_parks_relative_time(workspace):
    root, profile = workspace
    campaign(root).write_text(campaign(root).read_text().replace("approve", "control"))
    write_store(profile, filename=role_jobs.CONTROL_JOBS, state="paused", enabled=False, paused_reason="Operator paused")
    edit(root, "in 2h")
    assert not store(profile).exists()
    job, unrelated = json.loads(store(profile, role_jobs.CONTROL_JOBS).read_text())
    assert unrelated == UNCHANGED and job["enabled"] is False and job["paused_reason"] == "Operator paused"
    run_at = datetime.fromisoformat(job["schedule"]["run_at"])
    assert timedelta(hours=1, minutes=59) < run_at - datetime.now(UTC) <= timedelta(hours=2)
    _control_cron([profile], park=False)
    restored, _ = read_native(profile)
    assert restored["schedule"]["run_at"] == run_at.isoformat()
    assert restored["state"] == "paused"


def test_draft_validates_and_an_expired_one_time_cannot_block_sync(workspace):
    root, profile = workspace
    campaign(root).write_text(campaign(root).read_text().replace("installation_state: installed\n", ""))
    edit(root, "2099-12-01T09:30:00Z")
    assert not store(profile).exists()
    row, = campaign_schedule(root, CAMPAIGN, safe_load(campaign(root).read_bytes()))["jobs"]
    assert row["state"] == "draft"
    declared = safe_load(authored(root).read_bytes())["jobs"]
    declared[0]["schedule"] = "2001-01-01T09:00:00Z"
    assert role_jobs.apply_role_jobs(profile, role_jobs.plan_role_jobs(profile, declared))
    _activate_new_jobs([profile])
    job, = read_native(profile)
    assert job["state"] == "completed" and job["enabled"] is False


@pytest.mark.parametrize("outcome", ["expired", "completed", "interrupted"])
def test_terminal_job_is_not_recreated_after_settlement_and_sync(workspace, outcome):
    root, profile = workspace
    campaign(root).write_text(campaign(root).read_text().replace("paused", "resumed"))
    record = authored(root)
    record.write_text(record.read_text().replace("every 1d", "in 2h"))
    declared = safe_load(record.read_bytes())["jobs"]
    old = "2001-01-01T09:00:00+00:00"
    last_run = old if outcome == "completed" else None
    previous = write_store(profile, schedule={"kind": "once", "display": "once in 2h", "run_at": old},
                           repeat={"times": 1, "completed": int(outcome != "expired")}, last_run_at=last_run,
                           next_run_at=None if last_run else old, state="completed" if last_run else "scheduled",
                           enabled=last_run is None)
    with bind_profile_scope(profile, hydrate_secrets=False), use_cron_store(profile):
        if outcome == "interrupted":
            assert claim_dispatch(previous["id"]) is False
        get_due_jobs()
    plan = role_jobs.plan_role_jobs(profile, declared)
    assert not role_jobs.apply_role_jobs(profile, plan)
    job = next(job for job in read_native(profile) if job.get("oma_job_id") == JOB)
    assert job["id"] == previous["id"] and job["state"] == "completed" and job["enabled"] is False
    row, = campaign_schedule(root, CAMPAIGN, safe_load(campaign(root).read_bytes()))["jobs"]
    assert row["state"] == ("completed" if last_run else "expired")


def test_live_claim_conflict_and_native_save_rollback(workspace, monkeypatch):
    root, profile = workspace
    write_store(profile, fire_claim={"at": datetime.now(UTC).isoformat(), "by": f"localhost:{os.getpid()}:claim"})
    before = authored(root).read_bytes(), store(profile).read_bytes()
    with pytest.raises(WorkspaceError) as running:
        edit(root, "every 2h")
    assert running.value.status == 409
    assert (authored(root).read_bytes(), store(profile).read_bytes()) == before
    write_store(profile)
    before = authored(root).read_bytes(), store(profile).read_bytes()

    def unavailable(*args, **kwargs):
        raise OSError("read-only test store")

    monkeypatch.setattr(role_jobs, "save_jobs", unavailable)
    with pytest.raises(OSError):
        edit(root, "every 2h")
    assert (authored(root).read_bytes(), store(profile).read_bytes()) == before


def test_queued_manual_request_preserves_the_new_schedule(workspace):
    root, profile = workspace
    now = datetime.now(UTC).isoformat()
    write_store(profile, next_run_at=now, manual_run_at=now, manual_run_prompt="Retained one-off context",
                manual_run_restore_at="2099-01-01T00:00:00Z")
    edit(root, "in 2h")
    job, _ = read_native(profile)
    assert queued(job) and job["manual_run_prompt"] == "Retained one-off context"
    assert job[RESTORE_KEY] == job["schedule"]["run_at"]


def test_private_patch_requires_auth_and_decodes_the_authored_job_id(workspace):
    root, profile = workspace
    write_store(profile)
    key = "a" * 64
    server = SimpleNamespace(root=root, edit_lock=Lock(), workspace_key=key)
    path = f"/workspace/campaigns/{CAMPAIGN}/jobs/{AGENT}/{quote(JOB, safe='')}"
    body = json.dumps({"revision": sha256(authored(root).read_bytes()).hexdigest(),
                       "schedule": "every 2h", "timezone": None, "repeat": None}).encode()

    def request(authorization):
        client, listener = socket.socketpair()
        with client, listener:
            client.sendall((f"PATCH {path} HTTP/1.0\r\n"
                            f"Content-Type: application/json\r\nContent-Length: {len(body)}\r\n"
                            f"{authorization}\r\n").encode() + body)
            AuthenticatedWorkspaceHandler(listener, None, server)
            with HTTPResponse(client) as response:
                response.begin()
                return response.status, json.load(response)

    assert request("")[0] == 401
    status, payload = request(f"Authorization: Bearer {key}\r\n")
    assert status == 200 and payload["job"]["id"] == JOB
