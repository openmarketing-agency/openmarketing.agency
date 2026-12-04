"""Use the published free submission forms of three browser-agent-friendly directories.

Each submission runs in a new local Chromium profile with a request fence. The
browser follows ordinary form controls, verifies an existing badge, and sends once.
"""

from html.parser import HTMLParser
import json
from pathlib import Path
import re
from time import monotonic, sleep
from urllib.parse import urlsplit
from uuid import uuid4

import anyio
import httpx2

from tools.mcp_approved_http import ApprovedEndpoint, approved_http_client, approved_https_url

from .directory_another import _public_ipv4
from .directory_provider import DirectoryGmail, DirectoryProviderError

_SUBMIT = "/submit/"
_VERIFY = "/submit/verify-badge/"
_CDN = "unpkg.com"
_SLUG = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*\Z")
_MAX_PAGE = 1024 * 1024


def _approved_fields(pairs):
    data = dict(pairs)
    if len(data) != len(pairs):
        raise ValueError("Duplicate listing fields.")
    return data


def _text(value, limit):
    return isinstance(value, str) and bool(value.strip()) and len(value) <= limit and "\0" not in value


def validate_details(description: str, url: str) -> dict:
    """Read the exact approved public form fields and the expected badge slug."""
    try:
        data = json.loads(description, object_pairs_hook=_approved_fields)
    except (TypeError, ValueError, RecursionError):
        data = None
    required = {"tagline", "description", "categories", "listing_slug"}
    if not isinstance(data, dict) or not required <= data.keys() <= required | {"tags"}:
        raise ValueError("The directory needs approved JSON with tagline, description, categories, and listing_slug.")
    if (not approved_https_url(url, (url,)) or not _text(data["tagline"], 255)
            or not _text(data["description"], 10000) or "\n" in data["tagline"] or "\r" in data["tagline"]
            or not _text(data["listing_slug"], 100) or not _SLUG.fullmatch(data["listing_slug"])):
        raise ValueError("The directory needs a public HTTPS website, valid copy, and the slug from its badge.")
    categories = data["categories"]
    if (not isinstance(categories, list) or not 1 <= len(categories) <= 3
            or any(not _text(category, 80) or category.strip() != category for category in categories)
            or len(set(categories)) != len(categories) or "tags" in data and not _text(data["tags"], 255)):
        raise ValueError("Choose one to three exact visible category labels and optional comma-separated tags.")
    return data


def _host(url: str) -> str:
    return (urlsplit(url).hostname or "").removeprefix("www.")


class _PublicProduct(HTMLParser):
    """Recognize the expected public product page and its product website link."""

    def __init__(self, public_url, product_url, title):
        super().__init__()
        self.public_url = public_url
        self.host = _host(product_url)
        self.title = title.strip()
        self.canonical = self.product_link = self.challenge = self._in_h1 = False
        self.h1 = ""

    def handle_starttag(self, tag, attrs):
        data = dict(attrs)
        if tag == "link" and data.get("rel") == "canonical":
            self.canonical |= data.get("href") == self.public_url
        if tag == "a" and isinstance(href := data.get("href"), str):
            try:
                parsed = urlsplit(href)
                self.product_link |= (parsed.scheme == "https" and parsed.netloc == parsed.hostname
                                      and (parsed.hostname or "").removeprefix("www.") == self.host)
            except ValueError:
                pass
        if tag == "h1":
            self._in_h1 = True
        if data.get("id") in ("challenge-form", "cf-challenge-running") or tag == "input" and data.get("type") == "password":
            self.challenge = True

    def handle_endtag(self, tag):
        if tag == "h1":
            self._in_h1 = False

    def handle_data(self, data):
        if self._in_h1 and len(self.h1) < 1000:
            self.h1 += data

    def matches(self):
        return self.canonical and self.product_link and self.h1.strip() == self.title


def _read_public(public_url):
    async def read():
        hostname = urlsplit(public_url).hostname
        ip = await anyio.to_thread.run_sync(_public_ipv4, hostname, abandon_on_cancel=True)
        endpoint = ApprovedEndpoint("Directory public listing", public_url, ip)
        async with approved_http_client(httpx2, "directory-public-listing", endpoint, still_approved=lambda: True) as client:
            async with client.stream("GET", public_url) as response:
                body = bytearray()
                async for part in response.aiter_raw():
                    if len(body) + len(part) > _MAX_PAGE:
                        raise ValueError("Large directory listing.")
                    body.extend(part)
                return response.status_code, response.headers.get("content-type", ""), body.decode(errors="replace")

    async def bounded():
        with anyio.fail_after(10):
            return await read()

    try:
        return anyio.run(bounded)
    except (OSError, ValueError, TimeoutError, httpx2.HTTPError):
        raise DirectoryProviderError("The directory did not return a usable public listing.") from None


def _allow_request(method: str, url: str, host: str, phase: str, sent: bool) -> bool:
    parts = urlsplit(url)
    if parts.scheme != "https" or parts.netloc != parts.hostname:
        return False
    if parts.hostname == _CDN and method == "GET":
        return parts.path in ("/htmx.org@2.0.4", "/htmx.org@2.0.4/dist/htmx.min.js")
    if parts.hostname != host:
        return False
    if method in ("GET", "HEAD"):
        return True
    if method != "POST" or parts.query or sent:
        return False
    return parts.path == _VERIFY and phase == "verify" or parts.path == _SUBMIT and phase == "submit"


class _DirectoryBrowser:
    """Drive one fresh standard Chromium tab and allow only known site operations."""

    def __init__(self, socket, host):
        self.socket = socket
        self.host = host
        self.ident = 0
        self.session = None
        self.phase = "read"
        self.sent = False
        self.verify_sent = False
        self.deadline = monotonic() + 28

    def _send(self, name, params):
        self.ident += 1
        packet = {"id": self.ident, "method": name, "params": params}
        if self.session:
            packet["sessionId"] = self.session
        self.socket.send(json.dumps(packet))
        return self.ident

    def call(self, name, **params):
        ident = self._send(name, params)
        while True:
            remaining = self.deadline - monotonic()
            if remaining <= 0:
                raise TimeoutError
            packet = json.loads(self.socket.recv(timeout=remaining))
            if packet.get("method") == "Fetch.requestPaused":
                values = packet["params"]
                req = values["request"]
                method, url = req["method"], req["url"]
                allowed = _allow_request(method, url, self.host, self.phase, self.sent)
                if allowed and method == "POST":
                    if self.phase == "verify":
                        allowed = not self.verify_sent
                        self.verify_sent = True
                    else:
                        self.sent = True
                if allowed:
                    self._send("Fetch.continueRequest", {"requestId": values["requestId"]})
                else:
                    self._send("Fetch.failRequest", {"requestId": values["requestId"], "errorReason": "BlockedByClient"})
            if packet.get("id") == ident:
                if "error" in packet:
                    raise ValueError("Directory browser command failed.")
                return packet["result"]

    def evaluate(self, expression):
        reply = self.call("Runtime.evaluate", expression=expression, returnByValue=True)
        if reply.get("exceptionDetails"):
            raise ValueError("Directory browser page evaluation failed.")
        return reply["result"].get("value")

    def wait_for(self, expression, timeout=8):
        until = monotonic() + timeout
        while monotonic() < until:
            value = self.evaluate(expression)
            if value:
                return value
            sleep(0.2)
        return None


_CHALLENGE = r"""(!!document.querySelector('#challenge-form, #cf-challenge-running, [data-sitekey],
  iframe[src*="captcha"], iframe[src*="challenges.cloudflare"], input[type="password"]')
  || /verify (that )?you are human|checking your browser/i.test(document.body?.innerText.slice(0,300) || ''))"""

# Use visible labels rather than setting the styled radio/checkboxes hidden by CSS.
_FILL = r"""((approved) => {
  const form = document.querySelector('#submit-form');
  const visible = (el) => !!(el && el.getClientRects().length && getComputedStyle(el).visibility === 'visible');
  if (!form || new URL(form.action).href !== location.href) return false;
  const labels = [...form.querySelectorAll('label')];
  const free = labels.find(label => visible(label) && label.querySelector('input[type=radio][name=tier][value=free]'));
  if (!free || !free.innerText.trim().startsWith('Free')) return false;
  free.click();
  for (const name of approved.categories) {
    const matching = labels.filter(label => visible(label) && label.querySelector('input[type=checkbox][name=categories]')
      && (label.innerText.trim() === name || label.innerText.trim().endsWith(' ' + name)));
    if (matching.length !== 1) return false;
    if (!matching[0].querySelector('input[name=categories]').checked) matching[0].click();
  }
  if (form.querySelectorAll('input[name=categories]:checked').length !== approved.categories.length) return false;
  for (const [name, value] of Object.entries(approved.fields)) {
    const field = form.querySelector('input[name="' + name + '"], textarea[name="' + name + '"]');
    if (!visible(field) || field.type === 'hidden' || field.disabled || field.readOnly) return false;
    field.value = value;
    field.dispatchEvent(new Event('input', {bubbles: true}));
    field.dispatchEvent(new Event('change', {bubbles: true}));
    if (field.value !== value) return false;
  }
  const verify = form.querySelector('#verify-btn');
  if (!visible(verify) || verify.getAttribute('hx-post') !== '/submit/verify-badge/' || verify.innerText.trim() !== 'Verify Badge') return false;
  verify.click();
  return true;
})(PAYLOAD)"""

_BADGE = r"""(() => {
  const result = document.querySelector('#verify-result')?.innerText.trim() || '';
  if (/not found|missing|could not|couldn't|not verified|couldn’t|no badge/i.test(result)) return 'missing';
  if (/\bbadge (?:verified|found)\b|\bfound (?:our|the|your) badge\b|\bsuccessfully verified\b/i.test(result)) return 'verified';
  return '';
})()"""

_SEND = r"""(() => {
  const form = document.querySelector('#submit-form');
  const button = form?.querySelector('#submit-btn');
  if (!form || new URL(form.action).href !== location.href || !button || button.disabled
      || !button.getClientRects().length || button.innerText.trim() !== 'Submit free listing'
      || form.querySelector('input[name=tier]:checked')?.value !== 'free'
      || form.querySelector('input[name=extra_sites]:checked, input[name=newsletter_opt_in]:checked')
      || !form.checkValidity()) return false;
  button.click();
  return true;
})()"""


def _submit_browser(host, fields, categories):
    from hermes_cli.browser_runtime import chromium_executable
    from tools.browser_launcher import launch_chromium, stop_browser
    from websockets.exceptions import WebSocketException
    from websockets.sync.client import connect

    executable = chromium_executable()
    if not executable:
        raise DirectoryProviderError("Install the standard local Chromium browser for directory submission.", needs_action=True)
    key, browser = "directory-" + uuid4().hex, None
    try:
        pins = ", ".join("MAP " + name + " " + _public_ipv4(name) for name in (host, _CDN))
        launch, _ = launch_chromium(key, executable=executable, ephemeral=True, headed=False, sandbox_bypass=False,
                                    extra_args=("--no-proxy-server", "--host-resolver-rules=" + pins), timeout=12)
        if launch is None or urlsplit(launch.cdp_url).hostname not in ("127.0.0.1", "localhost"):
            raise DirectoryProviderError("The isolated local Chromium browser could not start.", needs_action=True)
        with connect(launch.cdp_url, open_timeout=5, close_timeout=1, max_size=_MAX_PAGE, proxy=None) as socket:
            browser = _DirectoryBrowser(socket, host)
            target = browser.call("Target.createTarget", url="about:blank")["targetId"]
            browser.session = browser.call("Target.attachToTarget", targetId=target, flatten=True)["sessionId"]
            browser.call("Fetch.enable", patterns=[{"urlPattern": "*", "requestStage": "Request"}])
            expected = f"https://{host}{_SUBMIT}"
            browser.call("Page.navigate", url=expected)
            loaded = browser.wait_for(f"location.href === {json.dumps(expected)} && document.readyState !== 'loading'")
            if not loaded or browser.evaluate(_CHALLENGE):
                raise DirectoryProviderError("The directory needs an operator to open its public form.", needs_action=True)
            browser.phase = "verify"
            payload = json.dumps({"fields": fields, "categories": categories})
            if not browser.evaluate(_FILL.replace("PAYLOAD", payload)):
                raise DirectoryProviderError("The approved fields could not be matched to the directory's visible form.",
                                             needs_action=True)
            if browser.wait_for(_BADGE) != "verified" or not browser.verify_sent or browser.evaluate(_CHALLENGE):
                raise DirectoryProviderError("The directory did not verify the existing free-listing badge.", needs_action=True)
            browser.phase = "submit"
            if not browser.evaluate(_SEND):
                raise DirectoryProviderError("The directory's free submission form could not be confirmed.", needs_action=True)
            # Drain the network event before closing the browser, with one permitted submit request.
            browser.wait_for("location.pathname !== '/submit/' || !!document.querySelector('#submit-form .errorlist')")
            if not browser.sent:
                raise DirectoryProviderError("The browser did not send the free directory form.")
    except DirectoryProviderError:
        raise
    except (OSError, ValueError, TimeoutError, WebSocketException, KeyError):
        raise DirectoryProviderError("The standard browser could not confirm the directory submission.",
                                     may_have_written=bool(browser and browser.sent)) from None
    finally:
        stop_browser(key)


class BrowserDirectoryProvider(DirectoryGmail):
    """Publish only the approved free listing through the exact venue's browser interface."""

    host = ""

    def __init__(self, home: Path, *, read_public=None, submit_browser=None):
        super().__init__(home)
        self._read_public = _read_public if read_public is None else read_public
        self._submit_browser = _submit_browser if submit_browser is None else submit_browser

    def status(self, url, submission_id=None, *, email, name, description) -> dict:
        """Confirm the expected public listing and the approved associated website."""
        details = validate_details(description, url)
        slug = details["listing_slug"]
        if submission_id is not None and submission_id != slug:
            raise DirectoryProviderError("The directory receipt does not match the approved badge slug.", needs_action=True)
        public_url = f"https://{self.host}/product/{slug}/"
        code, content_type, text = self._read_public(public_url)
        page = _PublicProduct(public_url, url, name)
        if "text/html" in content_type.lower():
            page.feed(text)
            page.close()
        if page.challenge or code in (401, 403, 429):
            raise DirectoryProviderError("The directory blocked its listing lookup.", needs_action=True)
        if code == 404:
            return {"status": "missing"}
        if code != 200 or "text/html" not in content_type.lower():
            raise DirectoryProviderError("The directory did not confirm its public listing status.")
        if page.matches():
            return {"status": "live", "submission_id": slug, "listing_url": public_url}
        return {"status": "existing"}

    def submit(self, url, email, name, description) -> dict:
        """Preflight the slug, verify the badge in Chromium and send the free form once."""
        details = validate_details(description, url)
        if self.status(url, email=email, name=name, description=description)["status"] != "missing":
            return {"status": "existing"}
        fields = {"website_url": url, "name": name, "tagline": details["tagline"],
                  "description": details["description"], "tags": details.get("tags", ""), "email": email}
        self._submit_browser(self.host, fields, details["categories"])
        receipt = self.status(url, email=email, name=name, description=description)
        if receipt["status"] == "live":
            return receipt
        raise DirectoryProviderError("The sent directory form has no confirmed live listing yet.", may_have_written=True)


class IndieLineupProvider(BrowserDirectoryProvider):
    """Use IndieLineup's explicitly documented agent-friendly free form."""

    host = "indielineup.com"


class TheAIToolsDirProvider(BrowserDirectoryProvider):
    """Use TheAIToolsDir's explicitly documented agent-friendly free form."""

    host = "theaitoolsdir.com"


class TheDevToolsDirProvider(BrowserDirectoryProvider):
    """Use TheDevToolsDir's explicitly documented agent-friendly free form."""

    host = "thedevtoolsdir.com"
