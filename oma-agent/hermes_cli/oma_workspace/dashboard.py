"""Workspace calls to the same installation's Hermes dashboard (`hermes serve`)."""

from contextlib import closing
from http.client import HTTPConnection, HTTPException
import json
import os

from .errors import WorkspaceError
from .paths import open_directory, read_file

MAX_RESPONSE = 2 * 1024 * 1024


def request_local_dashboard(home, path, method="GET", body=None, *, timeout=2):
    """Call the same installation's dashboard without forwarding its session token."""
    try:
        with open_directory(home) as directory:
            token, _ = read_file(directory, ".oma-dashboard-token")
        port = int(os.environ.get("HERMES_DASHBOARD_PORT", "9119"))
        with closing(HTTPConnection("127.0.0.1", port, timeout=timeout)) as connection:
            connection.request(method, path, body=body, headers={
                "X-Hermes-Session-Token": token.decode().strip(),
                "Content-Type": "application/json",
            })
            response = connection.getresponse()
            payload = response.read(MAX_RESPONSE + 1)
            if len(payload) > MAX_RESPONSE:
                raise ValueError("Dashboard response exceeds size limit.")
            result = json.loads(payload)
    except (OSError, HTTPException, ValueError, WorkspaceError, RecursionError):
        raise WorkspaceError(503, "Could not reach the local agent dashboard.") from None
    return response.status, result
