"""Device-code sign-in for model providers, relayed to this installation's Hermes dashboard.

The dashboard owns sessions and pollers and saves credentials in the default profile's auth.json,
which the maintenance and campaign profiles read as their fallback store. No token crosses Console."""

import re
from urllib.parse import quote

from . import model_catalog
from .dashboard import request_local_dashboard
from .errors import WorkspaceError

PATH = "/workspace/agents/provider-auth"
_PROVIDER = re.compile(r"[a-z0-9][a-z0-9_.-]{0,63}")
_SESSION = re.compile(r"[A-Za-z0-9_-]{16,64}")
_STATUS_COPY = {
    "pending": "", "approved": "",
    "denied": "The sign-in was declined. Start again to retry.",
    "expired": "The sign-in code expired. Start again.",
    "cancelled": "Sign-in cancelled.",
    "error": "The provider couldn't complete the sign-in. Try again shortly.",
}
_SHAPES = {
    "start": {"action", "provider"}, "poll": {"action", "provider", "sessionId"},
    "cancel": {"action", "sessionId"}, "disconnect": {"action", "provider"},
}


def _provider(home, request) -> str:
    provider = request["provider"]
    if (not isinstance(provider, str) or not _PROVIDER.fullmatch(provider)
            or not model_catalog.device_sign_in(home, provider)):
        raise WorkspaceError(422, "Choose a provider that supports sign-in from Console.")
    return quote(provider, safe="")


def _session(request) -> str:
    session = request["sessionId"]
    if not isinstance(session, str) or not _SESSION.fullmatch(session):
        raise WorkspaceError(422, "This sign-in session is not valid.")
    return session


def _start(home, request):
    path = f"/api/providers/oauth/{_provider(home, request)}/start"
    status, payload = request_local_dashboard(home, path, "POST", timeout=20)
    payload = payload if isinstance(payload, dict) else {}
    url = payload.get("verification_url")
    if (status != 200 or not isinstance(payload.get("session_id"), str) or not _SESSION.fullmatch(payload["session_id"])
            or not isinstance(url, str) or not url.startswith("https://")):
        raise WorkspaceError(502, "The provider couldn't start a sign-in. Try again shortly.")
    return {"sessionId": payload["session_id"], "userCode": str(payload.get("user_code") or ""),
            "verificationUrl": url, "expiresIn": int(payload.get("expires_in") or 900),
            "pollInterval": max(2, int(payload.get("poll_interval") or 5))}


def _poll(home, request):
    path = f"/api/providers/oauth/{_provider(home, request)}/poll/{_session(request)}"
    status, payload = request_local_dashboard(home, path, timeout=10)
    if status == 404:
        return {"status": "expired", "message": _STATUS_COPY["expired"]}
    state = payload.get("status") if isinstance(payload, dict) else None
    if status != 200 or state not in _STATUS_COPY:
        raise WorkspaceError(502, "Couldn't read the sign-in status.")
    return {"status": state, "message": _STATUS_COPY[state]}


def _cancel(home, request):
    request_local_dashboard(home, f"/api/providers/oauth/sessions/{_session(request)}", "DELETE", timeout=10)
    return {"status": "cancelled", "message": _STATUS_COPY["cancelled"]}


def _disconnect(home, request):
    status, _ = request_local_dashboard(home, f"/api/providers/oauth/{_provider(home, request)}", "DELETE", timeout=10)
    if status not in (200, 409):  # 409: nothing was stored
        raise WorkspaceError(502, "Couldn't sign out of this provider.")
    return {"status": "signed_out", "message": ""}


_ACTIONS = {"start": _start, "poll": _poll, "cancel": _cancel, "disconnect": _disconnect}


def update(home, request) -> dict:
    if (not isinstance(request, dict) or request.get("action") not in _SHAPES
            or set(request) != _SHAPES[request["action"]]):
        raise WorkspaceError(422, "Choose a sign-in action.")
    return _ACTIONS[request["action"]](home, request)
