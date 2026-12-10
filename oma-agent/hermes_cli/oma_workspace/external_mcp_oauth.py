"""OAuth for Console-registered External MCPs.

The MCP SDK does discovery, client registration, PKCE, state checks and token exchange. This module
keeps each endpoint's tokens in the protected connector directory (never a profile), and moves the
browser redirect through Console's callback route instead of a loopback listener."""

from contextlib import contextmanager
import re
from secrets import compare_digest, token_urlsafe
from threading import Event, Lock, Thread
import time

from tools.mcp_dashboard_oauth import DashboardOAuthFlow, dashboard_oauth_flow, get_dashboard_oauth_flow

from .errors import WorkspaceError
from .integration_bindings import private_directory

CALLBACK_PATH = "/api/external-mcps/oauth/callback"
_CALLBACK = re.compile(r"(?:https://[a-z0-9.-]+(?::\d{1,5})?|http://(?:localhost|127\.0\.0\.1)(?::\d{1,5})?)"
                       + re.escape(CALLBACK_PATH))
_FLOW_ID = re.compile(r"[A-Za-z0-9_-]{32}")
_CALLBACK_KEYS = frozenset({"action", "state", "code", "error", "iss"})
_FLOW_TTL = 15 * 60
_MAX_LIVE = 4
_REFRESH_ONLY = "refresh-only"
_FLOWS: dict[str, DashboardOAuthFlow] = {}
_FLOWS_LOCK = Lock()
FAILED = "Authorization failed. The endpoint must support MCP OAuth with dynamic client registration."


def redirect_uri(value) -> str:
    if not isinstance(value, str) or not _CALLBACK.fullmatch(value):
        raise ValueError("Invalid OAuth callback URL.")
    return value


def authorized(home, ident) -> bool:
    from tools.mcp_oauth import HermesTokenStorage

    return HermesTokenStorage(ident, hermes_home=private_directory(home)).has_cached_tokens()


def forget(home, ident) -> None:
    from tools.mcp_oauth import remove_oauth_tokens

    remove_oauth_tokens(ident, hermes_home=private_directory(home))


@contextmanager
def runtime_flow(ident):
    """Outside a Console authorization, calls may refresh tokens but never start a browser sign-in."""
    if get_dashboard_oauth_flow() is not None:
        yield
        return
    flow = DashboardOAuthFlow(flow_id=_REFRESH_ONLY, server_name=ident, hermes_home="", redirect_uri="")
    flow.mark_error("Authorize this External MCP again in Console.", cancelled=True)
    with dashboard_oauth_flow(flow):
        yield


def provider(home, ident, url, callback):
    """The SDK auth for one endpoint. Build it inside :func:`runtime_flow` or :func:`begin`'s worker."""
    from tools import mcp_oauth
    from tools.mcp_oauth_manager import HermesMCPOAuthProvider
    from tools.mcp_oauth_provider import build_provider_kwargs

    token_home = private_directory(home)
    storage = mcp_oauth.HermesTokenStorage(ident, hermes_home=token_home)
    flow = get_dashboard_oauth_flow()
    if (flow is None or flow.flow_id == _REFRESH_ONLY) and not storage.has_cached_tokens():
        # Registering a client here would bind it to no Console callback; wait for an authorization.
        raise ValueError("Authorize this External MCP in Console.")
    cfg = mcp_oauth.apply_oauth_provider_defaults(
        {"redirect_uri": callback, "application_type": "web"} if callback else {"application_type": "web"},
        server_name=ident, server_url=url)
    auth = HermesMCPOAuthProvider(server_name=ident, server_url=url,
                                  **build_provider_kwargs(cfg, storage, ssh_proxy_hint=False))
    auth._hermes_home = str(token_home)
    return auth


def _gc() -> None:
    cutoff = time.time() - _FLOW_TTL
    with _FLOWS_LOCK:
        for flow_id in [key for key, flow in _FLOWS.items() if flow.created_at < cutoff and flow.worker_done]:
            del _FLOWS[flow_id]


def begin(home, ident, callback, authorize) -> dict:
    """Start the browser sign-in; ``authorize()`` lists the endpoint's tools with OAuth on a worker."""
    _gc()
    flow = DashboardOAuthFlow(flow_id=token_urlsafe(24), server_name=ident,
                              hermes_home=str(private_directory(home)), redirect_uri=callback)
    with _FLOWS_LOCK:
        live = [item for item in _FLOWS.values() if not item.worker_done]
        if any(item.server_name == ident for item in live):
            raise WorkspaceError(409, "Authorization for this External MCP is already in progress.")
        if len(live) >= _MAX_LIVE:
            raise WorkspaceError(429, "Too many External MCP authorizations are in progress. Try again shortly.")
        _FLOWS[flow.flow_id] = flow

    def run():
        try:
            with dashboard_oauth_flow(flow):
                authorize()
            flow.mark_approved()
        except Exception:  # upstream text may reflect secrets; Console gets fixed copy
            flow.mark_error(FAILED)
        finally:
            flow.mark_worker_done()

    Thread(target=run, daemon=True, name="external-mcp-oauth").start()
    # Answer once the SDK publishes its authorization URL, or the worker ends (already authorized).
    waiter = Event()
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline and not flow.worker_done and flow.snapshot()["status"] == "starting":
        waiter.wait(0.1)
    return status(flow.flow_id, ident)


def status(flow_id, ident) -> dict:
    with _FLOWS_LOCK:
        flow = _FLOWS.get(flow_id) if isinstance(flow_id, str) and _FLOW_ID.fullmatch(flow_id) else None
    if flow is None or flow.server_name != ident:
        raise WorkspaceError(404, "This authorization expired. Start again.")
    snapshot = flow.snapshot()
    state = snapshot["status"] if snapshot["status"] in ("authorization_required", "approved", "error") else "starting"
    if state == "approved" and not flow.worker_done:
        state = "starting"  # the worker is still recording the result
    elif state == "authorization_required" and flow.callback_received:
        # The provider sent the owner back: the worker is exchanging the code and listing tools. Reporting the
        # spent authorization URL here would end Console's wait before the result is known.
        state = "starting"
    url = snapshot["authorization_url"] if state == "authorization_required" else None
    if url is not None and not url.startswith("https://"):
        flow.mark_error(FAILED)
        state, url = "error", None
    return {"flow_id": flow_id, "status": state, "authorization_url": url}


def deliver(request) -> None:
    state = request.get("state")
    if (not {"action", "state"} <= request.keys() <= _CALLBACK_KEYS
            or any(not isinstance(request[key], str) or len(request[key]) > 2048 for key in request.keys() - {"action"})):
        raise WorkspaceError(422, "Invalid OAuth callback.")
    with _FLOWS_LOCK:
        flows = list(_FLOWS.values())
    for flow in flows:
        expected = flow.expected_state
        if flow.status == "authorization_required" and expected and compare_digest(expected, state):
            try:
                flow.deliver_callback(code=request.get("code"), state=state, error=request.get("error"),
                                      iss=request.get("iss"))
            except ValueError:
                raise WorkspaceError(409, "This authorization was already completed.") from None
            return
    raise WorkspaceError(404, "This authorization expired. Start again from External MCPs.")
