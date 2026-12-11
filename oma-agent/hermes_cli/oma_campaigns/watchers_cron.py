"""The orchestrator's managed job that runs a campaign's tested activity watchers without a model.

The scheduler intercepts this job's ID (`cron/scheduler.py`), so a fire runs `activity.run_due` and never reaches a
model; each watcher keeps its own interval, and this job only wakes often enough to honour the shortest one. Paused
campaigns skip it through the campaign cron admission, and Control mode parks it with the profile's other jobs.
"""

from datetime import UTC, datetime, timedelta
from pathlib import Path

from hermes_cli.oma_campaigns.source import _member, read_mapping
from hermes_cli.oma_campaigns.watchers import MIN_EVERY, WatcherError, run_due

JOB_ID = "oma-campaign-watchers"
JOB_NAME = "Activity watchers"
SCHEDULE = f"every {MIN_EVERY}m"
PROMPT = "OMA runs this campaign's tested activity watchers. This job never starts a model."


def orchestrator_profile(profile: Path) -> bool:
    from hermes_cli.oma_campaigns.analytics import campaign_dir

    campaign = profile.name.partition("__")[0]
    if profile.parent.name != "profiles" or "__" not in profile.name:
        return False
    try:
        config = read_mapping(_member(campaign_dir(profile.parent.parent, campaign), "config.yaml"))
    except (OSError, ValueError):
        return False
    return (config.get("id") == campaign and config.get("installation_state") == "installed"
            and config.get("orchestrator") == profile.name)


def is_managed_job(profile: Path, job: dict) -> bool:
    return (job.get("id") == JOB_ID and not job.get("script") and job.get("no_agent") is False
            and job.get("prompt") == PROMPT and job.get("deliver") == "local" and orchestrator_profile(profile))


def ensure_job(profile: Path) -> None:
    from cron.jobs import _jobs_lock, load_jobs, parse_schedule, save_jobs, use_cron_store

    schedule = parse_schedule(SCHEDULE)
    now = datetime.now(UTC)
    with use_cron_store(profile), _jobs_lock():
        previous = next((job for job in load_jobs() if job.get("id") == JOB_ID), None)
        job = {**(previous or {
            "created_at": now.isoformat(), "enabled": True, "state": "scheduled",
            "repeat": {"times": None, "completed": 0},
            "next_run_at": (now + timedelta(minutes=schedule["minutes"])).isoformat(),
        }), "id": JOB_ID, "name": JOB_NAME, "script": None, "no_agent": False, "prompt": PROMPT,
            "schedule": schedule, "schedule_display": SCHEDULE, "deliver": "local", "failure_deliver": None}
        if previous != job:
            save_jobs([job])


def ensure_for_campaign(home: Path, config: dict) -> None:
    """Install the job on the campaign's orchestrator; Control mode keeps it parked with the other jobs."""
    if config.get("mode") == "control":
        return
    profile = _member(_member(home, "profiles"), config["orchestrator"])
    if profile.is_dir():
        ensure_job(profile)


def start_watchers(home: Path, campaign_id: str, config: dict, *, resumed: bool) -> None:
    """Retire watchers of removed tools. While the campaign runs, ask the orchestrator for a watcher on each tool
    still without one. The job exists only once a watcher has passed its test, so idle campaigns gain no job."""
    from hermes_cli.oma_campaigns.watchers import has_tested_watcher, queue_setup

    queue_setup(home, campaign_id, ask=resumed)
    if has_tested_watcher(home, campaign_id):
        ensure_for_campaign(home, config)


def run_scheduled(profile: Path, job: dict, job_name: str, silent: str) -> tuple[bool, str, str, str | None]:
    """One fire: the scheduler's run result. Never falls through to a model turn."""
    if not is_managed_job(profile, job):
        error = "This isn't the campaign's managed activity job; sync the campaign to restore it."
        return False, f"# {job_name}\n\n{error}", silent, error
    campaign_id, home = profile.name.partition("__")[0], profile.parent.parent
    try:
        result = run_due(home, campaign_id, profile)
    except (WatcherError, OSError, ValueError) as error:
        return False, f"# {job_name}\n\nCould not run the activity watchers: {error}", silent, str(error)
    if result is None:
        return True, f"# {job_name}\n\nNo activity watcher was due.", silent, None
    lines = [f"- {tool}: {result['new'].get(tool, 0)} new" for tool in result["ran"]
             if tool not in {failure["tool"] for failure in result["failed"]}]
    lines += [f"- {failure['tool']}: failed: {failure['error']}" for failure in result["failed"]]
    if result.get("card"):
        lines.append(f"Card {result['card']} has the new activity for the orchestrator.")
    if result.get("repair_card"):
        lines.append(f"Repair card {result['repair_card']} queued for the orchestrator.")
    return True, f"# {job_name}\n\nWatchers ran without a model turn:\n" + "\n".join(lines), silent, None
