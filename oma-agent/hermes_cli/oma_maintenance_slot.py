"""Installation-local native admission for the maintenance assignee and Incidents chat.

The intake lock passes from dispatcher to the receipt client. The execution lock is
held independently by the actual managed worker (or chat). Chat and new dispatches
must acquire both, so an abruptly lost receipt client cannot free a live worker's
slot. The kernel releases locks on process exit; no PID reuse or time-based steal.
"""
import errno
import os
from contextlib import ExitStack, nullcontext
from contextvars import ContextVar
from pathlib import Path

from hermes_cli import kanban_db as kb

QUEUE_ENV = "OMA_MAINTENANCE_QUEUE"
_SLOT_FD_ENV = "_OMA_MAINTENANCE_SLOT_FD"
_RESERVED: ContextVar[int | None] = ContextVar("oma_maintenance_spawn_fd", default=None)
_INCIDENT_TOOLS = frozenset({"kanban_show", "kanban_block", "kanban_complete", "kanban_heartbeat"})


def enabled():
    return os.environ.get(QUEUE_ENV) == "1"


def incident_worker_scope(active):
    from tools.hosted_tool_policy import restricted_tool_scope

    return restricted_tool_scope(_INCIDENT_TOOLS) if active else nullcontext()


def operator_board(assignee, board):
    from hermes_cli.oma_maintenance import BOARD, PROFILE, MaintenanceError, board_ready, profile_ready

    if not enabled() or kb._canonical_assignee(assignee) != PROFILE:
        return board
    if kb._explicit_board_intent_pinned():
        # A campaign worker may not hop boards. Leave the request for its broker.
        if os.environ.get("HERMES_KANBAN_BOARD") != BOARD:
            raise MaintenanceError("Ask the OMA operator to queue this request on the Maintenance board.")
    elif kb._normalize_board_slug(board) not in (None, "default", BOARD):
        raise MaintenanceError("Assign maintenance work only on the Maintenance board.")
    board_ready()
    profile_ready()
    return BOARD


def _try_lock(name, *, root=None):
    import fcntl  # OMA native is Linux/macOS only.

    directory = root if root is not None else kb.kanban_home() / "kanban"
    directory.mkdir(parents=True, exist_ok=True)
    fd = os.open(directory / f".oma-maintenance-{name}.lock", os.O_NOFOLLOW | os.O_CREAT | os.O_RDWR, 0o600)
    handle = os.fdopen(fd, "r+b")
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError as exc:
        handle.close()
        if exc.errno in (errno.EACCES, errno.EAGAIN):
            return None
        raise
    return handle


def try_execution(*, root=None):
    return _try_lock("execution", root=root)


def try_admission(*, chat=False):
    with ExitStack() as stack:
        intake = _try_lock("intake")
        if intake is None:
            return None
        stack.enter_context(intake)
        execution = try_execution()
        if execution is None:
            return None
        if chat:
            stack.enter_context(execution)
        else:
            execution.close()
        return stack.pop_all(), intake.fileno()


def spawn_options(env) -> tuple[int, ...]:
    fd = _RESERVED.get()
    if fd is None:
        return ()
    env[QUEUE_ENV] = "1"
    env[_SLOT_FD_ENV] = str(fd)
    return (fd,)


def retain_submitter_admission():
    # The dispatcher passes the fd only to this client. An exec by the client
    # must not accidentally give a detached replacement gateway this lock.
    if (value := os.environ.pop(_SLOT_FD_ENV, None)) is not None:
        os.set_inheritable(int(value), False)


def maintenance_db(path):
    return bool(path) and Path(path).resolve() == (kb.board_dir("maintenance") / "kanban.db").resolve()


def _defer(conn, row, kind, result, *, dry_run):
    result.skipped_nonspawnable.append(row["id"])
    if dry_run:
        return
    with kb.write_txn(conn):
        last = conn.execute("SELECT kind FROM task_events WHERE task_id = ? ORDER BY id DESC LIMIT 1",
                            (row["id"],)).fetchone()
        if not last or last[0] != kind:
            kb._append_event(conn, row["id"], kind, {"board": "maintenance", "assignee": "maintenance"})


def dispatch(run, conn, row, assignee, result, **kwargs):
    if assignee != "maintenance" or not enabled():
        return run(conn, row, assignee, result, **kwargs)
    from hermes_cli.oma_maintenance import MaintenanceError, board_ready, profile_ready

    # The connection, not the active-board preference or a caller's slug, is authoritative.
    path = conn.execute("PRAGMA database_list").fetchone()[2]
    kind = "maintenance_off_board"
    try:
        if maintenance_db(path):
            kind = "maintenance_board_unavailable"
            board_ready()
            kind = "maintenance_profile_unavailable"
            profile_ready()
            kind = "maintenance_busy"
            kwargs["board"] = "maintenance"
            admission = try_admission()
            if admission is not None:
                stack, fd = admission
                with stack:
                    token = _RESERVED.set(fd)
                    try:
                        return run(conn, row, assignee, result, **kwargs)
                    finally:
                        _RESERVED.reset(token)
    except (MaintenanceError, OSError):
        pass  # A missing board or lock is a deferral, never permission to spawn.
    _defer(conn, row, kind, result, dry_run=kwargs["dry_run"])
    return False
