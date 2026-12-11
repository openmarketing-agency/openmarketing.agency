"""Resolve the installed campaign team that owns an open campaign Kanban board."""

from dataclasses import dataclass
from pathlib import Path
import sqlite3

from hermes_constants import get_default_hermes_root
from hermes_cli import kanban_db
from hermes_cli.kanban_db_connect import _main_db_file
from hermes_cli.oma_campaigns.source import campaign_role_id, checked_id, read_mapping


@dataclass(frozen=True)
class BoardTeam:
    record: dict
    board: str
    orchestrator: str
    roster: tuple[str, ...]


def board_team(conn: sqlite3.Connection) -> BoardTeam | None:
    """The installed campaign behind *conn*'s board, or None for any other board."""
    filename = _main_db_file(conn)
    if not filename:
        return None
    path = Path(filename)
    board = path.parent.name
    if (not board.startswith("campaign-") or path.name != "kanban.db"
            or path.parent.parent != kanban_db.boards_root().resolve()):
        return None
    try:
        campaign_id = checked_id(board.removeprefix("campaign-"))
        config = get_default_hermes_root().resolve() / "oma" / "campaigns" / campaign_id / "config.yaml"
        if config.resolve() != config:
            return None
        record = read_mapping(config)
    except (OSError, ValueError):
        return None
    orchestrator = campaign_role_id(campaign_id, "orchestrator")
    roster = record.get("agents")
    if (record.get("id") != campaign_id or record.get("installation_state") != "installed"
            or record.get("kanban_board", board) != board or record.get("orchestrator") != orchestrator
            or not isinstance(roster, list) or orchestrator not in roster):
        return None
    return BoardTeam(record, board, orchestrator, tuple(roster))
