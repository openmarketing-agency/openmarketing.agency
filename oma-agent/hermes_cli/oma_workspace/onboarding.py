"""Expose the default profile's staged onboarding board to the OMA Console."""

from pathlib import Path
import re
import sqlite3
import subprocess
import sys

from agent.redact import redact_credential_shapes
from hermes_cli import kanban_db
from hermes_cli._startup_fast import project_root_str
from hermes_cli.kanban_db_connect import connect_closing
from hermes_yaml import YAMLError, safe_load
from pm.environments import project_python

from .errors import WorkspaceError
from .paths import managed_path, open_directory, read_file
from .process import run_campaign_command


BOARD = "oma-onboarding"
KEY = re.compile(r"onboarding:([a-z0-9][a-z0-9-]{0,63})")
CAMPAIGN_ID = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
RESEARCH = ("brand-core", "market", "creatives-own", "playbook")


def _state(home: Path) -> dict:
    try:
        with open_directory(home) as profile, open_directory("oma", profile) as workspace, open_directory("brand", workspace) as brand:
            source, _ = read_file(brand, ".onboarding.yaml", max_size=16 * 1024)
        state = safe_load(source)
    except FileNotFoundError:
        return {}
    except (OSError, ValueError, YAMLError, RecursionError):
        raise WorkspaceError(503, "Could not read the saved onboarding plan.") from None
    if not isinstance(state, dict):
        raise WorkspaceError(502, "The saved onboarding plan is invalid.")
    return state


def _text(value: object, limit: int) -> str:
    return redact_credential_shapes(value, force=True, redact_url_credentials=True).strip()[:limit] if isinstance(value, str) else ""


def _block_reason(conn: sqlite3.Connection, task: kanban_db.Task) -> str:
    if task.status != "blocked":
        return ""
    for event in reversed(kanban_db.list_events(conn, task.id)):
        if event.kind == "blocked":
            return _text((event.payload or {}).get("reason"), 1000)
    return ""


def _cards() -> tuple[bool, list[dict]]:
    board = kanban_db.board_dir(BOARD)
    files = (board, board / "board.json", kanban_db.kanban_db_path(board=BOARD))
    if any(path.is_symlink() for path in files):
        raise WorkspaceError(503, "The onboarding board is unavailable.")
    try:
        if not kanban_db.board_exists(BOARD) or kanban_db.read_board_metadata(BOARD).get("archived"):
            return False, []
        with connect_closing(board=BOARD) as conn:
            cards = []
            for task in kanban_db.list_tasks(conn):
                key = KEY.fullmatch(task.idempotency_key or "")
                if task.created_by == BOARD and key:
                    cards.append({"key": key[1], "status": task.status, "startedAt": task.started_at,
                                  "completedAt": task.completed_at, "failure": _text(task.last_failure_error, 500),
                                  "blockReason": _block_reason(conn, task)})
            return True, cards
    except (OSError, sqlite3.Error):
        raise WorkspaceError(503, "Could not read the onboarding board.") from None


def onboarding_progress(home: Path) -> dict:
    exists, cards = _cards()
    state = _state(home) if exists else {}
    plan = state.get("campaigns")
    ids = [cid for cid in plan if isinstance(cid, str) and len(cid) <= 64 and CAMPAIGN_ID.fullmatch(cid)] if isinstance(plan, list) else []
    reported = state.get("provisioned")
    complete = isinstance(reported, dict) and bool(ids) and all(reported.get(cid) == "installed" for cid in ids)
    return {"state": "ready" if exists else "missing", "cards": cards, "campaignIds": ids,
            "confirmed": bool(state.get("provisioning_job")) or isinstance(reported, dict),
            "provisioningComplete": complete, "provisioningFailed": isinstance(reported, dict) and not complete}


def _run(home: Path, action: str, *args: str) -> dict:
    try:
        script = managed_path(home, "skills", "oma", BOARD, "scripts", "board.py")
        if not script.is_file():
            raise WorkspaceError(503, "The onboarding skill is unavailable in this agent installation.")
        # A native launcher may use the bare store Python. Skill subprocesses need the
        # dependency environment so their imports also work after the gateway strips PYTHONPATH.
        interpreter = project_python(Path(project_root_str()))
        python = str(interpreter) if interpreter.is_file() else sys.executable
        run_campaign_command(home / "oma", [python, str(script), action, str(home), *args],
                             {"HERMES_HOME": str(home)})
    except (OSError, ValueError, subprocess.SubprocessError):
        raise WorkspaceError(502, "oma-agent couldn’t update onboarding. Try again.") from None
    return onboarding_progress(home)


def start_onboarding(home: Path, url: str) -> dict:
    saved_url = _state(home).get("url")
    if saved_url and saved_url != url:
        raise WorkspaceError(409, "Onboarding is already set up for another project link.")
    return _run(home, "start", "--url", url)


def confirm_onboarding(home: Path) -> dict:
    cards = {card["key"]: card["status"] for card in onboarding_progress(home)["cards"]}
    if any(cards.get(key) != "done" for key in RESEARCH):
        raise WorkspaceError(409, "The plan isn’t ready yet. Confirm once the research finishes.")
    return _run(home, "confirm")
