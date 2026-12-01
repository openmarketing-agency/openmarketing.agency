"""Read and edit authored campaign schedules without granting access to unrelated Hermes jobs."""

from contextlib import ExitStack, contextmanager
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from io import StringIO
import json
from pathlib import Path
import re
import sqlite3

from agent.runtime_scope import bind_profile_scope
from cron.extra_fire import RESTORE_KEY, queued
from cron.jobs import ONESHOT_GRACE_SECONDS
from cron.jobs_time import normalize_timezone
from hermes_cli.config_backend import ConfigBackendUnavailable, require_file_tooling
from hermes_cli.oma_campaigns.install import _install_lock, _status
from hermes_cli.oma_campaigns.role_jobs import (CONTROL_JOBS, JobInProgress, check_new_schedule,
                                               role_job_definition, role_job_source, save_role_schedule)
from hermes_cli.oma_campaigns.schema import validate_record
from hermes_cli.oma_campaigns.source import _job_ids, campaign_fields, campaign_role_id
from hermes_constants import named_profile_is_live
from hermes_yaml import YAMLError, roundtrip_yaml, safe_load

from .errors import WorkspaceError
from .paths import managed_path, open_directory, read_file, replace_file


_AGENT_ID = re.compile(r"[a-z0-9][a-z0-9_-]{0,63}")
_CAMPAIGN_ID = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
_REVISION = re.compile(r"[a-f0-9]{64}")


def _text(value, limit=None):
    return value.strip()[:limit] if isinstance(value, str) else ""


def project_schedule(job):
    source_id = job.get("id")
    return {
        **({"id": source_id} if isinstance(source_id, str) and source_id.strip() else {}),
        "name": _text(job.get("name")) or _text(source_id), "schedule": _text(job.get("schedule")),
        **({"timezone": job["timezone"]} if _text(job.get("timezone")) else {}),
        **({"repeat": job["repeat"]} if type(job.get("repeat")) is int and job["repeat"] > 0 else {}),
    }


def _record(source, record_id):
    data = safe_load(source)
    if not isinstance(data, dict) or data.get("id") != record_id:
        raise ValueError("Invalid workspace record")
    return data


def _declarations(data, agent_id):
    jobs = data.get("jobs", [])
    _job_ids(jobs, agent_id)
    return {job["id"]: job for job in jobs}


def _snapshot(home, agent_id, filename):
    try:
        with open_directory(home) as base, open_directory("profiles", base) as profiles, \
                open_directory(agent_id, profiles) as profile, open_directory("cron", profile) as cron:
            data = json.loads(read_file(cron, filename)[0])
    except FileNotFoundError:
        return {}
    if isinstance(data, dict):
        data = data.get("jobs")
    if not isinstance(data, list) or any(not isinstance(job, dict) for job in data):
        raise ValueError("Invalid scheduled-job snapshot")
    result = {}
    for job in data:
        source = role_job_source(job)
        if isinstance(source, str):
            if source in result:
                raise ValueError("Duplicate scheduled-job snapshot")
            result[source] = job
    return result


def _expired(job):
    deadline = job.get("schedule", {}).get("run_at") if isinstance(job.get("schedule"), dict) else None
    if (not isinstance(deadline, str) or job.get("last_run_at") or queued(job)
            or job.get("fire_claim") or job.get("run_claim")
            or (job.get("catch_up") is True and job.get("state") != "completed")):
        return False
    try:
        return datetime.fromisoformat(deadline) < datetime.now(UTC) - timedelta(seconds=ONESHOT_GRACE_SECONDS)
    except (TypeError, ValueError):
        return False


def _display_state(job, *, installed, suspended):
    if not installed:
        return "draft"
    if not job:
        return "unavailable"
    if _expired(job):
        return "expired"
    state = _text(job.get("state"), 40)
    return "paused" if suspended and state not in {"completed", "error"} else state


def _schedule_row(agent_id, declaration, revision, native, *, installed, suspended):
    schedule = project_schedule(declaration)
    source_id = schedule["id"]
    return {
        "id": agent_id + ":" + source_id, "agent": agent_id, "jobId": source_id, "revision": revision,
        "name": schedule["name"][:160], "scheduleExpression": schedule["schedule"],
        "timezone": schedule.get("timezone"), "repeat": schedule.get("repeat"),
        "schedule": _text(native.get("schedule_display") or schedule["schedule"], 120),
        "state": _display_state(native, installed=installed, suspended=suspended),
        "nextRun": "" if suspended else _text(native.get(RESTORE_KEY) if queued(native) else native.get("next_run_at"), 48),
        "lastRun": _text(native.get("last_run_at"), 48), "lastStatus": _text(native.get("last_status"), 40),
    }


def _installation(home, campaign_id, campaign):
    marker = campaign.get("installation_state")
    if marker is None:
        if "kanban_board" not in campaign:
            return "draft"
        # Legacy manifests used a verified board and roster instead of a marker.
        with bind_profile_scope(home, hydrate_secrets=False):
            return _status(home, campaign_id, campaign)["state"]
    if marker in ("installing", "installed"):
        return marker
    raise ValueError("The campaign's installation status is invalid.")


def campaign_lifecycle_projection(home, campaign_id, campaign):
    """Report the saved lifecycle, including the verified state of markerless installations."""
    installation = campaign.get("installation_state")
    if installation is None and "kanban_board" in campaign:
        try:
            if _installation(home, campaign_id, campaign) == "installed":
                installation = "installed"
        except ValueError:
            raise WorkspaceError(422, "This campaign's installation is invalid.") from None
        except (OSError, RuntimeError, ConfigBackendUnavailable, sqlite3.Error):
            raise WorkspaceError(503, "Could not verify this campaign's installation.") from None
    initial = "resumed" if installation == "installed" else "paused"
    state = "paused" if installation == "installing" else campaign.get("lifecycle_state", initial)
    if state not in ("paused", "pausing", "resumed"):
        raise WorkspaceError(422, "The campaign's lifecycle state is invalid.")
    return installation if isinstance(installation, str) else "", state


def _campaign_suspended(campaign, *, installed):
    initial = "resumed" if installed else "paused"
    return campaign.get("mode") == "control" or campaign.get("lifecycle_state", initial) != "resumed"


def campaign_schedule(root, campaign_id, data):
    """Read declared jobs, including work still in draft or parked by Control mode."""
    try:
        installed = _installation(root.parent, campaign_id, data) == "installed"
    except (OSError, ValueError, ConfigBackendUnavailable):
        return {"state": "partial", "jobs": []}
    control = data.get("mode") == "control"
    suspended = _campaign_suspended(data, installed=installed)
    jobs, partial = [], False
    roster = data.get("agents")
    if not isinstance(roster, list):
        return {"state": "partial", "jobs": jobs}
    for agent_id in dict.fromkeys(agent for agent in roster if isinstance(agent, str) and _AGENT_ID.fullmatch(agent)):
        if agent_id == campaign_role_id(campaign_id, "analyst"):
            continue
        try:
            with open_directory(root) as workspace, open_directory("agents", workspace) as agents, \
                    open_directory(agent_id, agents) as agent:
                source, _ = read_file(agent)
                record = _record(source, agent_id)
            if record.get("campaign_id") != campaign_id:
                continue
            declarations = _declarations(record, agent_id)
        except (OSError, WorkspaceError, ValueError, YAMLError, RecursionError):
            partial = True
            continue
        if not declarations:
            continue
        native = {}
        if installed:
            try:
                native = _snapshot(root.parent, agent_id, "jobs.json")
                if control:
                    native = {**_snapshot(root.parent, agent_id, CONTROL_JOBS), **native}
            except (OSError, WorkspaceError, ValueError, RecursionError):
                partial = True
            partial |= not control and not declarations.keys() <= native.keys()
        revision = sha256(source).hexdigest()
        unregistered = {"state": "paused"} if control else {}
        jobs.extend(_schedule_row(agent_id, declaration, revision, native.get(job_id, unregistered),
                                  installed=installed, suspended=suspended)
                    for job_id, declaration in declarations.items())
    return {"state": "partial" if partial else "ready", "jobs": jobs}


def _update_fields(request):
    if (not isinstance(request, dict) or set(request) != {"revision", "schedule", "timezone", "repeat"}
            or not isinstance(request["revision"], str) or not _REVISION.fullmatch(request["revision"])):
        raise WorkspaceError(422, "The schedule update is missing required fields.")
    schedule, zone, repeat = (request[key] for key in ("schedule", "timezone", "repeat"))
    if not isinstance(schedule, str) or not schedule.strip() or len(schedule) > 1000 or re.search(r"[\x00-\x1f\x7f]", schedule):
        raise WorkspaceError(422, "Enter a valid schedule on one line.")
    if zone is not None and (not isinstance(zone, str) or not zone.strip() or len(zone) > 128):
        raise WorkspaceError(422, "Choose a valid IANA timezone or inherit the agent timezone.")
    if repeat is not None and (type(repeat) is not int or not 1 <= repeat <= 2**53 - 1):
        raise WorkspaceError(422, "Enter a whole number of runs greater than zero.")
    try:
        return {"schedule": schedule.strip(), "timezone": normalize_timezone(zone), "repeat": repeat}
    except ValueError:
        raise WorkspaceError(422, "Choose a valid IANA timezone or inherit the agent timezone.") from None


@contextmanager
def _campaign_lock(path):
    with ExitStack() as locks:
        try:
            locks.enter_context(_install_lock(path))
        except ValueError:
            raise WorkspaceError(409, "A campaign operation is in progress. Reload and try again.") from None
        yield


def _native_profile(home, campaign_id, agent_id, campaign):
    installation = _installation(home, campaign_id, campaign)
    if installation in ("installing", "incomplete") or campaign.get("lifecycle_state") == "pausing":
        raise WorkspaceError(412, "Wait for the campaign to finish installing or pausing before editing schedules.")
    if installation != "installed":
        return None
    board = f"campaign-{campaign_id}"
    profile = home / "profiles" / agent_id
    if campaign.get("kanban_board", board) != board or not named_profile_is_live(profile):
        raise WorkspaceError(412, "The runtime profile does not belong to this campaign.")
    try:
        with open_directory(home / "profiles") as profiles, open_directory(agent_id, profiles) as directory:
            config = safe_load(read_file(directory)[0])
    except FileNotFoundError:
        raise WorkspaceError(412, "The campaign agent profile is unavailable.") from None
    routing = config.get("kanban") if isinstance(config, dict) else None
    if (not isinstance(routing, dict) or routing.get("profile_board") != board
            or routing.get("orchestrator_profile") != campaign["orchestrator"]):
        raise WorkspaceError(412, "The runtime profile does not belong to this campaign.")
    return profile


def _write_schedule(root, campaign_id, agent_id, job_id, request, fields):
    with ExitStack() as records:
        workspace = records.enter_context(open_directory(root))
        campaigns = records.enter_context(open_directory("campaigns", workspace))
        campaign_file = records.enter_context(open_directory(campaign_id, campaigns))
        records.enter_context(_campaign_lock(managed_path(root, "campaigns", campaign_id, "config.yaml")))
        campaign_source, _ = read_file(campaign_file)
        campaign = _record(campaign_source, campaign_id)
        if agent_id not in campaign_fields(campaign, campaign_id)["agents"]:
            raise WorkspaceError(404, "This campaign job was not found.")
        agents = records.enter_context(open_directory("agents", workspace))
        agent = records.enter_context(open_directory(agent_id, agents))
        source, mode = read_file(agent)
        record = _record(source, agent_id)
        if record.get("campaign_id") != campaign_id:
            raise WorkspaceError(404, "This campaign job was not found.")
        if request["revision"] != sha256(source).hexdigest():
            raise WorkspaceError(409, "This agent’s schedules changed. Close and reopen the editor to load the latest schedule.")
        original = _declarations(record, agent_id).get(job_id)
        if original is None:
            raise WorkspaceError(404, "This campaign job was not found.")
        if all(original.get(key) == value for key, value in fields.items()):
            return {"revision": request["revision"], "job": project_schedule(original)}
        profile = _native_profile(root.parent, campaign_id, agent_id, campaign)
        if profile is not None and campaign.get("lifecycle_state", "resumed") != "paused":
            raise WorkspaceError(409, "Pause the campaign before editing its schedule.")
        yaml = roundtrip_yaml()
        document = yaml.load(source)
        edited = next(job for job in document["jobs"] if job["id"] == job_id)
        for key, value in fields.items():
            if value is None:
                edited.pop(key, None)
            else:
                edited[key] = value
        buffer = StringIO()
        yaml.dump(document, buffer)
        updated = buffer.getvalue().encode()
        validate_record("agent", _record(updated, agent_id), "Saved campaign agent")

        def save_record():
            replace_file(agent, "config.yaml", mode, updated, lambda: read_file(agent)[0] == source
                         and read_file(campaign_file)[0] == campaign_source)

        def restore_record():
            replace_file(agent, "config.yaml", mode, source, lambda: read_file(agent)[0] == updated)

        with bind_profile_scope(profile or root.parent, hydrate_secrets=False):
            try:
                definition = role_job_definition(edited, validate_edit=True)
                check_new_schedule(definition)
            except OverflowError:
                raise WorkspaceError(422, "Choose a shorter schedule interval or delay.") from None
            if profile is None:
                save_record()
            else:
                control = campaign.get("mode") == "control"
                save_role_schedule(profile, job_id, definition, control=control,
                                   save_record=save_record, restore_record=restore_record)
        return {"revision": sha256(updated).hexdigest(), "job": project_schedule(edited)}


def update_campaign_schedule(root: Path, campaign_id: str, agent_id: str, job_id: str, request: object) -> dict:
    """Apply a scoped optimistic edit to a declared job and its installed scheduler entry."""
    if (len(campaign_id) > 64 or not _CAMPAIGN_ID.fullmatch(campaign_id) or not _AGENT_ID.fullmatch(agent_id)
            or not job_id.strip() or agent_id == campaign_role_id(campaign_id, "analyst")):
        raise WorkspaceError(404, "This campaign job was not found.")
    fields = _update_fields(request)
    try:
        require_file_tooling("OMA campaign schedule edits")
        return _write_schedule(root, campaign_id, agent_id, job_id, request, fields)
    except (FileNotFoundError, NotADirectoryError):
        raise WorkspaceError(404, "This campaign job was not found.") from None
    except JobInProgress as error:
        raise WorkspaceError(409, str(error)) from None
    except ConfigBackendUnavailable:
        raise WorkspaceError(412, "The agent's configuration backend does not support schedule edits.") from None
    except (ValueError, UnicodeError, YAMLError, RecursionError) as error:
        raise WorkspaceError(422, str(error) if type(error) is ValueError else "Enter a valid schedule.") from None
    except (RuntimeError, sqlite3.Error):
        raise WorkspaceError(503, "Could not update the agent's native schedule.") from None
