"""OMA's managed campaign jobs, intercepted before a cron fire reaches a model.

- The campaign analytics job (analyst profile): refreshes OMA's own publication counts, then runs the tested
  collectors instead of a model turn; until there are any, the analyst's managed turn collects by hand.
- The activity watchers job (orchestrator profile): runs the tested activity watchers and never reaches a model.
"""

from pathlib import Path
from typing import Optional

_RunResult = tuple[bool, str, str, Optional[str]]


def managed_job_result(job: dict, job_id: str, job_name: str, extra_prompt: Optional[str], cancel_event, home: Path,
                       silent: str) -> tuple[Optional[_RunResult], Optional[str]]:
    """``(early_result, extra_prompt)``: a result ends the fire here; otherwise the prompt continues."""
    from hermes_cli.oma_campaigns.analytics_cron import JOB_ID, refresh_collectors, refresh_publications
    from hermes_cli.oma_campaigns.watchers_cron import JOB_ID as WATCHERS_JOB_ID, run_scheduled

    if job_id == WATCHERS_JOB_ID:
        # Tested activity watchers are plain code: this job never reaches a model, whatever its fields say.
        return run_scheduled(home, job, job_name, silent), None
    if job_id != JOB_ID:
        return None, extra_prompt
    from hermes_cli.oma_campaigns.analytics import AnalyticsError

    try:
        refresh_publications(home, job, cancel_event)
    except AnalyticsError as exc:
        return (False, f"# {job_name}\n\n{exc}", silent, str(exc)), None
    except (OSError, ValueError):
        return (False, f"# {job_name}\n\nCould not refresh local publication counts.", silent,
                "Could not refresh local publication counts."), None
    if job.get("no_agent"):
        error = "Sync the campaign to upgrade its Analyst job."
        return (False, f"# {job_name}\n\n{error}", silent, error), None
    # Tested collectors replace the model turn; until there are any, the analyst collects by hand.
    collected = refresh_collectors(home, job)
    if collected is not None:
        return (True, f"# {job_name}\n\n{collected}", silent, None), None
    # Refresh always starts the same managed turn, not an editable per-fire task.
    return None, None
