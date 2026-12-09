"""Which Composio toolkits have a connected account, cached so each page load doesn't ask Composio.

Every campaign page, tool list, start check and connection refresh needs the same answer, and asking
Composio takes a network round trip through the shared router. Composio is asked only when an answer
is missing or stale, or when the person asks to check again (``fresh``), for example after signing in.
A connected toolkit stays fresh longer than an unconnected one: signing in is the change a person waits
on, so an unconnected answer goes stale quickly.
"""

from hashlib import sha256
import json
from threading import Lock
from time import monotonic

from hermes_cli.oma_campaigns.integrations import integration_catalog

from .custom_mcp import MCPCheckError, toolkit_connections

CONNECTED_TTL = 300.0
UNCONNECTED_TTL = 30.0
_PROBE = Lock()
_ANSWERS: dict[tuple[str, str], dict[str, tuple[bool, float]]] = {}


def _account(url, headers):
    """Answers belong to one router and key; changing either starts over."""
    return url, sha256(json.dumps(sorted(headers.items())).encode()).hexdigest()


def _cached(account, slugs, *, stale=False):
    answers, now, found = _ANSWERS.get(account, {}), monotonic(), {}
    for slug in slugs:
        answer = answers.get(slug)
        if answer is None:
            return None
        connected, at = answer
        if not stale and now - at > (CONNECTED_TTL if connected else UNCONNECTED_TTL):
            return None
        found[slug] = connected
    return found


def lookup(url, headers, slugs, *, fresh=False):
    """Return ``(connections, error)``: ``{slug: connected}`` for each slug, or ``({}, message)``."""
    if not slugs:
        return {}, None
    account = _account(url, headers)
    if not fresh and (hit := _cached(account, slugs)) is not None:
        return hit, None
    # Leave time for the 20-second probe and local I/O within the Console's 25-second read deadline.
    if not _PROBE.acquire(timeout=2):
        # Another check is asking Composio; an older answer beats an error.
        older = _cached(account, slugs, stale=True)
        return (older, None) if older is not None else ({}, "Another Composio connection check is running. Try again in a moment.")
    try:
        # The check this one waited for may already have answered it.
        if not fresh and (hit := _cached(account, slugs)) is not None:
            return hit, None
        names = {item["composio"].lower(): item.get("name") for item in integration_catalog().values() if item.get("composio")}
        found = toolkit_connections(url, headers, [slug.lower() for slug in slugs], names=names)
        # A toolkit Composio didn't report on has no active connection.
        connections = {slug: found.get(slug.lower(), False) for slug in slugs}
        now = monotonic()
        _ANSWERS.setdefault(account, {}).update({slug: (connected, now) for slug, connected in connections.items()})
        return connections, None
    except MCPCheckError as error:
        return {}, str(error)
    finally:
        _PROBE.release()
