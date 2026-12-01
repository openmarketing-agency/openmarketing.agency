"""Retry interrupted approval-to-Kanban handoffs; never send to a provider."""

from contextlib import nullcontext
import logging
from pathlib import Path
import sqlite3
from threading import Event, Thread

from hermes_cli.oma_campaigns import publications
from hermes_cli.oma_campaigns.install import _campaigns_dir
from hermes_cli.oma_campaigns.source import DEFAULT_CAMPAIGN_MODE
from hermes_cli.oma_campaigns.storage import campaign_data_exists, connect_campaign_data

_LOG = logging.getLogger(__name__)
_RETRY_SECONDS = 10


def recover_publication_handoffs(home: Path, *, stop: Event | None = None, edit_lock=None) -> None:
    try:
        campaigns = list(_campaigns_dir(home).iterdir())
    except FileNotFoundError:
        return
    for directory in campaigns:
        if stop is not None and stop.is_set():
            return
        try:
            if directory.is_symlink() or not directory.is_dir() or not campaign_data_exists(directory):
                continue
            with connect_campaign_data(directory) as conn:
                pending = conn.execute(
                    "SELECT id, revision, approved_by FROM publications WHERE status = 'approved' "
                    "AND approved_at IS NOT NULL AND task_id IS NULL ORDER BY seq",
                ).fetchall() if conn else []
            for publication_id, revision, approved_by in pending:
                if stop is not None and stop.is_set():
                    return
                # Release the workspace edit lock between handoffs. Mode or destination can
                # change since the scan; _enqueue also rechecks the current revision in SQLite.
                with edit_lock if edit_lock is not None else nullcontext():
                    try:
                        _, config = publications._campaign(home, directory.name)
                        if (config.get("installation_state") != "installed"
                                or config.get("lifecycle_state", "resumed") != "resumed"):
                            break
                        if not approved_by and config.get("mode", DEFAULT_CAMPAIGN_MODE) != "yolo":
                            continue
                        publications._enqueue(home, directory, config, publication_id, revision)
                    except (OSError, sqlite3.Error, ValueError):
                        # A stale revision, changed destination or unavailable board must not
                        # prevent recovery of other publications. The approval remains untouched.
                        _LOG.debug("Publisher handoff remains pending for %s revision %d.", publication_id, revision)
        except (OSError, sqlite3.Error, ValueError):
            _LOG.warning("Publication recovery could not read campaign state for %s.", directory.name)


class PublicationRecoveryWorker:
    def __init__(self, home: Path, *, edit_lock):
        self._stop = Event()
        self._thread = Thread(target=self._loop, args=(home, edit_lock), name="oma-publication-recovery", daemon=True)
        self._thread.start()

    def _loop(self, home: Path, edit_lock) -> None:
        while not self._stop.is_set():
            try:
                recover_publication_handoffs(home, stop=self._stop, edit_lock=edit_lock)
            except (OSError, ValueError):
                _LOG.warning("Publication recovery could not read workspace state.")
            self._stop.wait(_RETRY_SECONDS)

    def stop(self) -> None:
        self._stop.set()
        self._thread.join()
