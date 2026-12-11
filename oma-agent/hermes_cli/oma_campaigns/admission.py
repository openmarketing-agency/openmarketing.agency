"""Read the OMA lifecycle latch at the native admission boundaries."""

from pathlib import Path
import re
import sqlite3

from hermes_constants import get_default_hermes_root
from hermes_cli.oma_campaigns.source import DEFAULT_CAMPAIGN_MODE, _member, read_mapping

_ID = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")


def _blocked(home: Path, campaign: str, *, profile: str | None = None,
             cron: bool = False, task_id: str | None = None, publication_task: bool = False,
             publication_release: bool = False, merge_task: bool = False) -> bool:
    if not _ID.fullmatch(campaign):
        return publication_release
    path = home / "oma" / "campaigns" / campaign / "config.yaml"
    try:
        if path.resolve() != path.absolute():
            return True
        run = read_mapping(_member(path.parent, path.name))
    except FileNotFoundError:
        return publication_release
    except (OSError, ValueError):
        return True
    if run.get("id") != campaign:
        return True
    roster = run.get("agents", [])
    if not isinstance(roster, list):
        return True
    if profile is not None and profile not in roster:
        return False
    mode = run.get("mode", DEFAULT_CAMPAIGN_MODE)
    if mode not in ("yolo", "approve", "control") or (cron and mode == "control"):
        return True
    installed = run.get("installation_state") == "installed"
    if run.get("installation_state") == "installing" or run.get(
        "lifecycle_state", "resumed" if installed else "paused") != "resumed":
        return True
    if task_id is not None and merge_task:
        # A pull request's merge card is created blocked and runs only once a person unblocks it with their decision.
        return False
    if task_id is not None and (mode == "control" or publication_task):
        from hermes_cli.oma_campaigns.publications import linked_publication_task
        return not linked_publication_task(path.parent, task_id, require_human=mode != "yolo", config=run,
                                           require_unclaimed=mode == "control" or publication_release)
    return False


def profile_work_paused(home: Path, *, cron: bool = False) -> bool:
    home = Path(home)
    if home.parent.name != "profiles" or "__" not in home.name:
        return False
    return _blocked(home.parent.parent, home.name.split("__", 1)[0], profile=home.name, cron=cron)


def profile_cron_disabled(home: Path) -> bool:
    home = Path(home)
    if home.parent.name != "profiles" or "__" not in home.name:
        return False
    campaign = home.name.split("__", 1)[0]
    path = home.parent.parent / "oma" / "campaigns" / campaign / "config.yaml"
    try:
        config = read_mapping(_member(path.parent, path.name))
    except FileNotFoundError:
        return False
    except (OSError, ValueError):
        return True
    return home.name in config.get("agents", []) and config.get("mode") == "control"


def campaign_cron_paused(home: Path, job: dict | None = None, *, manual: bool = False) -> bool:
    if not profile_work_paused(home, cron=True):
        return False
    if manual or profile_work_paused(home) or not profile_cron_disabled(home):
        return True
    from cron.extra_fire import queued
    from hermes_cli.oma_campaigns.analytics_cron import analyst_profile, is_managed_job

    # The profile's ticker may consume an explicit Refresh request, never a scheduled slot.
    return not (analyst_profile(home) if job is None else queued(job) and is_managed_job(home, job))


def board_work_paused(conn: sqlite3.Connection, *, task_id: str | None = None,
                      publication_release: bool = False) -> bool:
    # Claim paths can be called without a board slug; use the DB the caller actually opened.
    for _, name, filename in conn.execute("PRAGMA database_list"):
        if name != "main" or not filename:
            continue
        path = Path(filename)
        if path.parent.parent.name == "boards" and path.parent.name.startswith("campaign-"):
            creator = conn.execute("SELECT created_by FROM tasks WHERE id = ?", (task_id,)).fetchone() \
                if task_id is not None else None
            publication_task = creator is not None and creator[0] == "oma-publications"
            if publication_release and not publication_task:
                return True
            return _blocked(get_default_hermes_root(), path.parent.name.removeprefix("campaign-"),
                            task_id=task_id, publication_task=publication_task, publication_release=publication_release,
                            merge_task=creator is not None and creator[0] == "oma-pull-requests")
    return publication_release


def profile_busy(conn: sqlite3.Connection, task_id: str) -> bool:
    """On a campaign board each profile runs one card at a time: parallel runs of one role plan from the same
    board snapshot and share its browser session and accounts, so they queue or post the same work twice.
    The profile's other cards wait in ready until the running one ends."""
    for _, name, filename in conn.execute("PRAGMA database_list"):
        if name != "main" or not filename:
            continue
        path = Path(filename)
        if path.parent.parent.name != "boards" or not path.parent.name.startswith("campaign-"):
            return False
        return conn.execute(
            "SELECT 1 FROM tasks t WHERE t.id = ? AND t.assignee IS NOT NULL AND EXISTS ("
            "SELECT 1 FROM tasks r WHERE r.assignee = t.assignee AND r.status = 'running' AND r.id != t.id)",
            (task_id,),
        ).fetchone() is not None
    return False
