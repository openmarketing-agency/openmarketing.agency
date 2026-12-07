"""Serve the publication calendar: every campaign's saved publications placed on the day they go live."""

import re
import sqlite3
from urllib.parse import parse_qs

from .errors import WorkspaceError

_CAMPAIGN = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")


def publication_calendar(root, query: str) -> dict:
    """``start`` and ``end`` are ISO-8601 times with a UTC offset; ``campaign`` narrows it to one campaign."""
    params = parse_qs(query, keep_blank_values=True, max_num_fields=3)
    campaign = params.get("campaign", [None])[0]
    if (not {"start", "end"} <= set(params) <= {"start", "end", "campaign"}
            or any(len(values) != 1 for values in params.values())
            or (campaign is not None and (len(campaign) > 64 or not _CAMPAIGN.fullmatch(campaign)))):
        raise WorkspaceError(422, "Give the calendar's start and end as ISO-8601 times with a UTC offset.")
    from hermes_cli.oma_campaigns.publications import PublicationError, calendar_publications

    try:
        return calendar_publications(root.parent, params["start"][0], params["end"][0], campaign_id=campaign)
    except PublicationError as exc:
        raise WorkspaceError(exc.status, str(exc)) from None
    except ValueError:
        raise WorkspaceError(422, "Invalid calendar request or campaign record.") from None
    except (OSError, sqlite3.Error):
        raise WorkspaceError(503, "Could not read campaign publications. Try again.") from None
