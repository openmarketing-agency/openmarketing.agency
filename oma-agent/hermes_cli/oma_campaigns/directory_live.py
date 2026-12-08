"""Let a person work in the publisher's open browser tab: a CAPTCHA or check they solve from Approvals.

By default the publisher browses in OMA's own Camofox browser, which runs headless on the same machine or server
as OMA. Workspace shows the tab the publisher asked a person about through Camofox's REST API (a screenshot) and
passes the person's clicks, typing and keys back to it, so it works on a server with no desktop and no user browser.
When a campaign has explicitly switched the publisher to a copy of the user's Chrome (``browser.use_real_profile``),
the same view goes through that Chrome's DevTools port on loopback instead. Either way only a tab on the asked
page's site is reachable, and only while the publisher waits on that step.
"""

from __future__ import annotations

import base64
import json
import time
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
    gone = False

    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


class _TabGone(LiveBrowserError):
    gone = True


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
        raise LiveBrowserError(409, "The publisher's Chrome window isn't open.")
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


class _ChromeTab:
    """The asked tab in the user's Chrome copy, through its DevTools port."""

    def __init__(self, home: Path, campaign_id: str, step: dict):
        self._page = _Page(_page_socket(home, campaign_id, step))

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self._page.__exit__()

    def size(self) -> tuple[float, float]:
        metrics = self._page.call("Page.getLayoutMetrics").get("cssVisualViewport", {})
        return metrics.get("clientWidth"), metrics.get("clientHeight")

    def picture(self) -> dict:
        width, height = self.size()
        shot = self._page.call("Page.captureScreenshot", {"format": "jpeg", "quality": 70})
        location = self._page.call("Runtime.evaluate", {"expression": "location.href", "returnByValue": True})
        return {"image": "data:image/jpeg;base64," + shot["data"], "width": width, "height": height,
                "url": location.get("result", {}).get("value", "")}

    def click(self, x: float, y: float) -> None:
        point = {"x": x, "y": y}
        self._page.call("Input.dispatchMouseEvent", {"type": "mouseMoved", **point})
        for event in ("mousePressed", "mouseReleased"):
            self._page.call("Input.dispatchMouseEvent", {"type": event, **point, "button": "left", "clickCount": 1})

    def text(self, value: str) -> None:
        self._page.call("Input.insertText", {"text": value})

    def key(self, name: str) -> None:
        key, code, number, text = _KEYS[name]
        common = {"key": key, "code": code, "windowsVirtualKeyCode": number, "nativeVirtualKeyCode": number}
        self._page.call("Input.dispatchKeyEvent", {"type": "keyDown", **common, **({"text": text} if text else {})})
        self._page.call("Input.dispatchKeyEvent", {"type": "keyUp", **common})

    def touch(self) -> None:
        pass  # Chrome keeps an idle tab open.

    def scroll(self, dy: int) -> None:
        self._page.call("Input.dispatchMouseEvent", {"type": "mouseWheel", "x": 10, "y": 10, "deltaX": 0, "deltaY": dy})


def _png_size(data: bytes) -> tuple[int, int]:
    if len(data) < 24 or data[:8] != b"\x89PNG\r\n\x1a\n":
        raise LiveBrowserError(502, "The browser sent back an unreadable picture.")
    return int.from_bytes(data[16:20], "big"), int.from_bytes(data[20:24], "big")


class _CamofoxTab:
    """The asked tab in OMA's own Camofox browser, through its REST API (works headless, on a server)."""

    def __init__(self, home: Path, campaign_id: str, step: dict):
        profile = _publisher_profile(home, campaign_id)
        saved = load_env_file(profile / ".env")
        try:
            config = read_mapping(profile / "config.yaml")
        except (OSError, ValueError):
            config = {}
        self._base = saved.get("CAMOFOX_URL", "").strip().rstrip("/")
        self._user = str(((config.get("browser") or {}).get("camofox") or {}).get("user_id") or "").strip()
        if not self._base or not self._user:
            raise LiveBrowserError(409, "OMA's browser isn't set up for this campaign's publisher. Reinstall the "
                                        "campaign so its publisher gets OMA's browser.")
        key = saved.get("CAMOFOX_API_KEY", "").strip()
        self._headers = {"Authorization": f"Bearer {key}"} if key else {}
        self._asked = urlsplit(step["url"]).hostname or ""
        self._tab, self._url, self._size = self._find(), "", (0, 0)

    def __enter__(self):
        return self

    def __exit__(self, *_):
        pass

    def _call(self, method: str, path: str, **kwargs):
        import requests

        from agent.proxy_bypass import loopback_request_kwargs

        url = self._base + path
        response = requests.request(method, url, headers=self._headers, timeout=_TIMEOUT_S,
                                    **loopback_request_kwargs(url), **kwargs)
        if response.status_code == 404:
            raise _TabGone(409, f"The publisher's tab on {self._asked} is no longer open.")
        if not response.ok:
            raise LiveBrowserError(502, "The browser refused that action.")
        return response

    def _tabs(self) -> list[dict]:
        tabs = self._call("GET", "/tabs", params={"userId": self._user}).json().get("tabs", [])
        return [tab for tab in tabs if isinstance(tab, dict)] if isinstance(tabs, list) else []

    def _find(self) -> str:
        for tab in reversed(self._tabs()):
            if _same_site(urlsplit(str(tab.get("url", ""))).hostname or "", self._asked) and tab.get("tabId"):
                return str(tab["tabId"])
        raise _TabGone(409, f"The publisher's tab on {self._asked} is no longer open.")

    def _post(self, action: str, body: dict) -> None:
        self._call("POST", f"/tabs/{self._tab}/{action}", json={"userId": self._user, **body})

    def size(self) -> tuple[float, float]:
        if not self._size[0]:
            self.picture()
        return self._size

    def picture(self) -> dict:
        shot = self._call("GET", f"/tabs/{self._tab}/screenshot", params={"userId": self._user}).content
        self._size = _png_size(shot)
        url = next((str(tab.get("url", "")) for tab in self._tabs() if str(tab.get("tabId")) == self._tab), "")
        return {"image": "data:image/png;base64," + base64.b64encode(shot).decode("ascii"),
                "width": self._size[0], "height": self._size[1], "url": url}

    def click(self, x: float, y: float) -> None:
        self._post("click", {"coordinates": {"x": x, "y": y}})

    def text(self, value: str) -> None:
        self._post("type", {"text": value, "mode": "keyboard"})

    def key(self, name: str) -> None:
        self._post("press", {"key": name})

    def scroll(self, dy: int) -> None:
        self._post("mouse-wheel", {"deltaY": dy})

    def touch(self) -> None:
        # Camofox closes a tab after five idle minutes; a screenshot does not count, a script call does.
        self._post("evaluate", {"expression": "document.readyState"})


def _tab(home: Path, campaign_id: str, step: dict):
    """The publisher's own browser: OMA's Camofox unless the campaign switched to the user's Chrome copy."""
    return (_ChromeTab if real_browser(home, campaign_id) else _CamofoxTab)(home, campaign_id, step)


def _step(home: Path, campaign_id: str, publication_id: str) -> dict:
    step = publications.active_person_step(home, campaign_id, publication_id)
    if step is None:
        raise LiveBrowserError(409, "This listing is not waiting for you in the browser.")
    return step


_TOUCH_EVERY_S = 60.0
_touched: dict[tuple[str, str], float] = {}


def keep_open(home: Path, campaign_id: str, step: dict) -> bool:
    """Keep the asked tab open while a person is on the way or looking at it. False if it is already gone."""
    key = (campaign_id, step.get("url", ""))
    if time.monotonic() - _touched.get(key, -_TOUCH_EVERY_S) < _TOUCH_EVERY_S:
        return True
    try:
        with _tab(home, campaign_id, step) as tab:
            tab.touch()
    except LiveBrowserError as exc:
        return not exc.gone  # only a tab that is really gone stops the wait; a setup problem is reported elsewhere
    except (OSError, TimeoutError):
        return True
    _touched[key] = time.monotonic()
    return True


def view(home: Path, campaign_id: str, publication_id: str) -> dict:
    """A current picture of the tab the publisher asked a person about."""
    step = _step(home, campaign_id, publication_id)
    try:
        with _tab(home, campaign_id, step) as tab:
            if time.monotonic() - _touched.get((campaign_id, step.get("url", "")), -_TOUCH_EVERY_S) >= _TOUCH_EVERY_S:
                tab.touch()
                _touched[(campaign_id, step.get("url", ""))] = time.monotonic()
            return {**tab.picture(), "reason": step["reason"]}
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
        with _tab(home, campaign_id, step) as tab:
            kind = action["type"]
            if kind == "click" and set(action) == {"type", "x", "y"}:
                width, height = tab.size()
                tab.click(_number(action["x"], width), _number(action["y"], height))
            elif (kind == "text" and set(action) == {"type", "text"} and isinstance(action["text"], str)
                  and 0 < len(action["text"]) <= _MAX_TEXT):
                tab.text(action["text"])
            elif kind == "key" and set(action) == {"type", "key"} and action["key"] in _KEYS:
                tab.key(action["key"])
            elif (kind == "scroll" and set(action) == {"type", "dy"} and isinstance(action["dy"], int)
                  and not isinstance(action["dy"], bool) and abs(action["dy"]) <= 5_000):
                tab.scroll(action["dy"])
            else:
                raise LiveBrowserError(422, "Send a click, text, key or scroll.")
            return {**tab.picture(), "reason": step["reason"]}
    except (OSError, TimeoutError) as exc:
        raise LiveBrowserError(503, "The publisher's browser did not answer. Try again.") from exc
