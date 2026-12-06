"""Let a person work in the publisher's open browser tab: a CAPTCHA they solve, in the publisher's own Chrome.

The publisher browses with the user's Chrome sign-ins (``browser.use_real_profile``) when the campaign turns it
on. That browser keeps a DevTools port on loopback, so Workspace can show the tab the publisher asked a person
about and pass the person's clicks, typing and keys to it. Only a tab on the asked page's site is reachable,
and only while the publisher waits on that step.
"""

from __future__ import annotations

import json
from pathlib import Path
from urllib.parse import urlsplit

from agent.secret_scope import load_env_file
from hermes_cli.config import atomic_config_replace
from hermes_cli.oma_campaigns import publications
from hermes_cli.oma_campaigns.source import campaign_role_id, read_mapping

_TIMEOUT_S = 10
_MAX_TEXT = 500
# CDP key descriptions for the keys a person needs to finish a challenge or a form.
_KEYS = {
    "Enter": ("Enter", "Enter", 13, "\r"), "Tab": ("Tab", "Tab", 9, ""), "Backspace": ("Backspace", "Backspace", 8, ""),
    "Escape": ("Escape", "Escape", 27, ""), "ArrowUp": ("ArrowUp", "ArrowUp", 38, ""),
    "ArrowDown": ("ArrowDown", "ArrowDown", 40, ""), "Space": (" ", "Space", 32, " "),
}


class LiveBrowserError(ValueError):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


def _publisher_profile(home: Path, campaign_id: str) -> Path:
    return home / "profiles" / campaign_role_id(campaign_id, "publisher")


def real_browser(home: Path, campaign_id: str) -> bool:
    """Whether the campaign's publisher browses with the user's Chrome sign-ins."""
    try:
        config = read_mapping(_publisher_profile(home, campaign_id) / "config.yaml")
    except (OSError, ValueError):
        return False
    return (config.get("browser") or {}).get("use_real_profile") is True


def set_real_browser(home: Path, campaign_id: str, enabled: bool) -> dict:
    """Switch the publisher between OMA's browser and a copy of the user's Chrome profile (with its sign-ins).

    The Chrome copy runs in a visible window, so a person at the computer can also work in it directly.
    Turning it off removes the copied sign-ins and gives the publisher OMA's browser back.
    """
    if type(enabled) is not bool:
        raise LiveBrowserError(422, "Choose on or off.")
    profile = _publisher_profile(home, campaign_id)
    path = profile / "config.yaml"
    try:
        config = read_mapping(path)
    except FileNotFoundError:
        raise LiveBrowserError(404, "This campaign has no publisher yet.") from None
    agent = dict(config.get("agent") or {})
    toolsets = [name for name in agent.get("enabled_toolsets", []) if name != "camofox"]
    if "browser" not in toolsets:
        toolsets.append("browser")
    saved = load_env_file(profile / ".env")
    if not enabled and saved.get("CAMOFOX_URL") and saved.get("CAMOFOX_API_KEY"):
        toolsets.append("camofox")
    browser = {**(config.get("browser") or {}), "use_real_profile": enabled, "headed": enabled}
    atomic_config_replace(path, {**config, "agent": {**agent, "enabled_toolsets": toolsets}, "browser": browser})
    if not enabled:
        # Consent is off: remove the copies of the user's cookies and saved logins with it.
        from agent.runtime_scope import bind_profile_scope
        from hermes_cli.browser_connect import cleanup_real_profile_snapshots

        with bind_profile_scope(profile, hydrate_secrets=False):
            cleanup_real_profile_snapshots()
    return {"campaign_id": campaign_id, "real_browser": enabled}


def _debug_ports(profile: Path) -> list[int]:
    from tools.browser_launcher import running_instance

    root = profile / "browser-profile"
    if not root.is_dir():
        return []
    found = (running_instance(str(child)) for child in sorted(root.iterdir()) if child.is_dir())
    return [instance[0] for instance in found if instance]


def _same_site(host: str, asked: str) -> bool:
    host, asked = host.casefold().rstrip("."), asked.casefold().rstrip(".")
    return host == asked or host.endswith("." + asked) or asked.endswith("." + host)


def _page_socket(home: Path, campaign_id: str, step: dict) -> str:
    import requests

    from agent.proxy_bypass import loopback_request_kwargs

    asked = urlsplit(step["url"]).hostname or ""
    ports = _debug_ports(_publisher_profile(home, campaign_id))
    if not ports:
        raise LiveBrowserError(409, "The publisher's Chrome window isn't open. Turn on \"Use my Chrome sign-ins\" "
                                    "for this campaign, or solve the step in the window on the computer running OMA.")
    for port in ports:
        url = f"http://127.0.0.1:{port}/json/list"
        try:
            targets = requests.get(url, timeout=_TIMEOUT_S, **loopback_request_kwargs(url)).json()
        except (OSError, ValueError):
            continue
        for target in targets if isinstance(targets, list) else []:
            if (target.get("type") == "page" and _same_site(urlsplit(str(target.get("url", ""))).hostname or "", asked)
                    and str(target.get("webSocketDebuggerUrl", "")).startswith(f"ws://127.0.0.1:{port}/")):
                return target["webSocketDebuggerUrl"]
    raise LiveBrowserError(409, f"The publisher's tab on {asked} is no longer open.")


class _Page:
    def __init__(self, socket_url: str):
        from websockets.sync.client import connect

        from agent.proxy_bypass import loopback_connect_kwargs

        self._ids = iter(range(1, 1_000_000))
        self._ws = connect(socket_url, open_timeout=_TIMEOUT_S, close_timeout=2, max_size=None,
                           **loopback_connect_kwargs(socket_url))

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self._ws.close()

    def call(self, method: str, params: dict | None = None) -> dict:
        message_id = next(self._ids)
        self._ws.send(json.dumps({"id": message_id, "method": method, "params": params or {}}))
        while True:
            message = json.loads(self._ws.recv(timeout=_TIMEOUT_S))
            if message.get("id") == message_id:
                if "error" in message:
                    raise LiveBrowserError(502, "The browser refused that action.")
                return message.get("result", {})


def _picture(page: _Page) -> dict:
    metrics = page.call("Page.getLayoutMetrics").get("cssVisualViewport", {})
    shot = page.call("Page.captureScreenshot", {"format": "jpeg", "quality": 70})
    location = page.call("Runtime.evaluate", {"expression": "location.href", "returnByValue": True})
    return {"image": "data:image/jpeg;base64," + shot["data"], "width": metrics.get("clientWidth"),
            "height": metrics.get("clientHeight"), "url": location.get("result", {}).get("value", "")}


def _step(home: Path, campaign_id: str, publication_id: str) -> dict:
    step = publications.active_person_step(home, campaign_id, publication_id)
    if step is None:
        raise LiveBrowserError(409, "This listing is not waiting for you in the browser.")
    return step


def view(home: Path, campaign_id: str, publication_id: str) -> dict:
    """A current picture of the tab the publisher asked a person about."""
    step = _step(home, campaign_id, publication_id)
    try:
        with _Page(_page_socket(home, campaign_id, step)) as page:
            return {**_picture(page), "reason": step["reason"]}
    except (OSError, TimeoutError) as exc:
        raise LiveBrowserError(503, "The publisher's browser did not answer. Try again.") from exc


def _number(value: object, upper: object) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not 0 <= value <= (upper or 10_000):
        raise LiveBrowserError(422, "Click inside the page.")
    return float(value)


def act(home: Path, campaign_id: str, publication_id: str, action: object) -> dict:
    """Pass one click, text entry, key or scroll from the person to the tab, then show the result."""
    step = _step(home, campaign_id, publication_id)
    if not isinstance(action, dict) or action.get("type") not in ("click", "text", "key", "scroll"):
        raise LiveBrowserError(422, "Send a click, text, key or scroll.")
    try:
        with _Page(_page_socket(home, campaign_id, step)) as page:
            metrics = page.call("Page.getLayoutMetrics").get("cssVisualViewport", {})
            kind = action["type"]
            if kind == "click" and set(action) == {"type", "x", "y"}:
                point = {"x": _number(action["x"], metrics.get("clientWidth")),
                         "y": _number(action["y"], metrics.get("clientHeight"))}
                page.call("Input.dispatchMouseEvent", {"type": "mouseMoved", **point})
                for event in ("mousePressed", "mouseReleased"):
                    page.call("Input.dispatchMouseEvent", {"type": event, **point, "button": "left", "clickCount": 1})
            elif (kind == "text" and set(action) == {"type", "text"} and isinstance(action["text"], str)
                  and 0 < len(action["text"]) <= _MAX_TEXT):
                page.call("Input.insertText", {"text": action["text"]})
            elif kind == "key" and set(action) == {"type", "key"} and action["key"] in _KEYS:
                key, code, number, text = _KEYS[action["key"]]
                common = {"key": key, "code": code, "windowsVirtualKeyCode": number, "nativeVirtualKeyCode": number}
                page.call("Input.dispatchKeyEvent", {"type": "keyDown", **common, **({"text": text} if text else {})})
                page.call("Input.dispatchKeyEvent", {"type": "keyUp", **common})
            elif (kind == "scroll" and set(action) == {"type", "dy"} and isinstance(action["dy"], int)
                  and not isinstance(action["dy"], bool) and abs(action["dy"]) <= 5_000):
                page.call("Input.dispatchMouseEvent", {"type": "mouseWheel", "x": 10, "y": 10, "deltaX": 0,
                                                       "deltaY": action["dy"]})
            else:
                raise LiveBrowserError(422, "Send a click, text, key or scroll.")
            return {**_picture(page), "reason": step["reason"]}
    except (OSError, TimeoutError) as exc:
        raise LiveBrowserError(503, "The publisher's browser did not answer. Try again.") from exc

