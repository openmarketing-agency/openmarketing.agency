"""Launch approved products on TinyLaunch's free board through its documented REST API.

OMA signs in with the code TinyLaunch mails to the listing inbox, creates the maker profile and
startup from the approved draft, and books the first free launch date. Free launches only: the
premium flag and the paid directory tier are never sent. TinyLaunch has no status endpoint, so
OMA reads the public launch page once the launch day has come.
"""

import base64
from datetime import UTC, date, datetime
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import time
from urllib.parse import urlsplit

import httpx2

from hermes_cli.oma_workspace.external_mcp import _private_diagnostics
from hermes_cli.oma_workspace.integration_bindings import _read_private, private_directory
from tools.mcp_approved_http import approved_https_url
from utils import atomic_write_text

from .directory_provider import DirectoryGmail, DirectoryProviderError

_ORIGIN = "https://www.tinylaunch.com"
_API = "/api/v1"
_VENUE = {"name": "TinyLaunch", "website": "https://www.tinylaunch.com/", "submission_url": _ORIGIN + "/submit"}
_FIELDS = {"tagline", "description", "category", "logo_url", "maker", "launch_date"}
_MAKER = {"first_name", "last_name", "handle", "x_handle"}
_HANDLE = re.compile(r"[A-Za-z0-9_]{5,20}\Z")
_X_HANDLE = re.compile(r"@[A-Za-z0-9_]{1,19}\Z")
_ID = re.compile(r"[0-9]{1,12}\Z")
_TOKEN = re.compile(r"[A-Za-z0-9._~+/=-]{20,4096}\Z")
_MAX_RESPONSE = 2 * 1024 * 1024
_MAX_LOGO = 209_715
_LOGO_TYPES = {"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp"}
_TOKEN_SECONDS = 55 * 60
_CODE_WAIT = 75
_DATE_PAGES = 10


def _text(value: object, minimum: int, maximum: int) -> bool:
    return isinstance(value, str) and minimum <= len(value.strip()) and len(value) <= maximum


def _day(value: object) -> date | None:
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        return None
    try:
        return date.fromisoformat(value)
    except ValueError:
        return None


def _fields(pairs):
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("Duplicate launch fields.")
    return fields


def validate_details(description: str, url: str) -> dict:
    """Decode the approved TinyLaunch fields. Paid options are not fields, so they cannot be approved."""
    try:
        data = json.loads(description, object_pairs_hook=_fields)
    except (TypeError, ValueError, RecursionError):
        raise ValueError("TinyLaunch needs the approved launch fields as JSON.") from None
    if not isinstance(data, dict) or not {"tagline", "description", "category", "logo_url", "maker"} <= data.keys() <= _FIELDS:
        raise ValueError("TinyLaunch needs tagline, description, category, logo_url and maker, and optional "
                         "launch_date, without paid options.")
    if not _text(data["tagline"], 1, 60) or "\n" in data["tagline"] or "\r" in data["tagline"]:
        raise ValueError("TinyLaunch needs a one-line tagline of 1 to 60 characters.")
    if not _text(data["description"], 1, 10_000):
        raise ValueError("TinyLaunch needs a description of 1 to 10,000 characters.")
    category = data["category"]
    if not ((type(category) is int and 0 < category < 10_000) or _text(category, 1, 80)):
        raise ValueError("TinyLaunch needs a category ID or name.")
    if not approved_https_url(data["logo_url"], (data["logo_url"],)) or not approved_https_url(url, (url,)):
        raise ValueError("TinyLaunch needs HTTPS URLs for the product and its logo.")
    maker = data["maker"]
    if (not isinstance(maker, dict) or not {"first_name", "handle"} <= maker.keys() <= _MAKER
            or not _text(maker["first_name"], 1, 20) or not isinstance(maker["handle"], str)
            or not _HANDLE.fullmatch(maker["handle"])
            or ("last_name" in maker and not _text(maker["last_name"], 1, 20))
            or ("x_handle" in maker and (not isinstance(maker["x_handle"], str) or not _X_HANDLE.fullmatch(maker["x_handle"])))):
        raise ValueError("TinyLaunch's maker needs first_name (1-20 characters) and a handle of 5-20 letters, digits "
                         "or underscores; last_name and an @x_handle are optional.")
    launch = data.get("launch_date", "next-free")
    if launch != "next-free" and _day(launch) is None:
        raise ValueError("TinyLaunch's launch_date is next-free or a YYYY-MM-DD free date.")
    return data


def _paragraphs(text: str) -> str:
    from html import escape

    blocks = [block.strip() for block in re.split(r"\n\s*\n", text) if block.strip()]
    return "".join("<p>" + "<br>".join(escape(line) for line in block.splitlines()) + "</p>" for block in blocks)


class _LaunchPage(HTMLParser):
    """Find a link to the product's own site on the public launch page."""

    def __init__(self, product_url: str):
        super().__init__()
        self.hostname = (urlsplit(product_url).hostname or "").lower().removeprefix("www.")
        self.product_link = False

    def handle_starttag(self, tag, attrs):
        href = dict(attrs).get("href") if tag == "a" else None
        if href:
            try:
                parsed = urlsplit(href)
            except ValueError:
                return
            self.product_link |= (parsed.scheme in {"https", "http"} and not parsed.username and not parsed.password
                                  and (parsed.hostname or "").lower().removeprefix("www.") == self.hostname)


class TinyLaunchProvider(DirectoryGmail):
    """Sign in with the inbox's code and book a free launch; nothing here is visible to the campaign agent."""

    def __init__(self, home: Path, *, transport=None, read_mail=None, sleep=time.sleep, clock=time.time):
        super().__init__(home)
        self._transport = transport
        self._read_mail = read_mail
        self._sleep = sleep
        self._clock = clock

    # HTTP --------------------------------------------------------------------------------------

    def _request(self, method: str, path: str, *, token: str | None = None, payload=None,
                 may_write: bool = False) -> tuple[int, object, str]:
        headers = {"Accept": "application/json", "Accept-Encoding": "identity", "User-Agent": "OpenMarketingAgency/1.0"}
        if token:
            headers["Authorization"] = "Bearer " + token
        try:
            with _private_diagnostics(), httpx2.Client(
                base_url=_ORIGIN, timeout=15, trust_env=False, follow_redirects=False, transport=self._transport,
            ) as client:
                url = path
                for _ in range(4):
                    with client.stream(method, url, headers=headers, json=payload) as response:
                        if response.is_redirect and method == "GET":
                            target = httpx2.URL(str(response.url)).join(response.headers.get("location", ""))
                            if target.host not in {"www.tinylaunch.com", "tinylaunch.com"} or target.scheme != "https":
                                raise ValueError("TinyLaunch redirected away from its site.")
                            url = str(target)
                            continue
                        if response.headers.get("content-encoding", "identity").lower() != "identity":
                            raise ValueError("Unexpected TinyLaunch response.")
                        data = bytearray()
                        for part in response.iter_raw():
                            if len(data) + len(part) > _MAX_RESPONSE:
                                raise ValueError("Large TinyLaunch response.")
                            data.extend(part)
                        final = str(response.url)
                    text = bytes(data).decode(errors="replace")
                    try:
                        body = json.loads(text) if "json" in response.headers.get("content-type", "") else text
                    except (ValueError, RecursionError):
                        body = {}
                    return response.status_code, body, final
                raise ValueError("TinyLaunch redirected too many times.")
        except (httpx2.HTTPError, OSError, ValueError):
            raise DirectoryProviderError("TinyLaunch did not return a usable response.", may_have_written=may_write) from None

    @staticmethod
    def _error(body: object) -> str:
        return str(body.get("error", "")) if isinstance(body, dict) else ""

    # Sign-in -----------------------------------------------------------------------------------

    def _token_path(self) -> Path:
        return private_directory(self.home) / "launch-tinylaunch.json"

    def _saved_token(self, email: str) -> str | None:
        try:
            data = json.loads(_read_private(self._token_path(), limit=16 * 1024) or "{}")
        except (OSError, ValueError, RecursionError):
            return None
        if (isinstance(data, dict) and data.get("email") == email and isinstance(data.get("token"), str)
                and _TOKEN.fullmatch(data["token"]) and isinstance(data.get("expires_at"), int)
                and data["expires_at"] > self._clock() + 120):
            return data["token"]
        return None

    def _forget_token(self) -> None:
        try:
            self._token_path().unlink()
        except FileNotFoundError:
            pass

    def _mail(self, email: str, since: int) -> dict:
        if self._read_mail is not None:
            return self._read_mail(email, since)
        from .directory_web import read_venue_mail

        return read_venue_mail(self.home, "tinylaunch", _VENUE, email, since, gmail=self)

    def _sign_in(self, email: str) -> str:
        email = email.lower()
        if token := self._saved_token(email):
            return token
        since = int(self._clock()) - 5
        code, _, _ = self._request("POST", _API + "/auth/request-code", payload={"email": email, "create_user": True})
        if code == 429:
            raise DirectoryProviderError("TinyLaunch is rate limiting sign-in codes. OMA tries again later.")
        if code != 200:
            raise DirectoryProviderError("TinyLaunch did not send a sign-in code.")
        deadline = self._clock() + _CODE_WAIT
        found = None
        while True:
            mail = self._mail(email, since)
            found = mail.get("code") if isinstance(mail, dict) else None
            if (isinstance(found, str) and re.fullmatch(r"[0-9]{4,8}", found)) or self._clock() >= deadline:
                break
            self._sleep(10)
        if not isinstance(found, str) or not re.fullmatch(r"[0-9]{4,8}", found):
            raise DirectoryProviderError("TinyLaunch's sign-in code has not reached the inbox yet. OMA tries again later.")
        code, body, _ = self._request("POST", _API + "/auth/verify", payload={"email": email, "code": found})
        token = body.get("access_token") if isinstance(body, dict) else None
        if code != 200 or not isinstance(token, str) or not _TOKEN.fullmatch(token):
            raise DirectoryProviderError("TinyLaunch did not accept the sign-in code. OMA asks for a new one later.")
        atomic_write_text(self._token_path(), json.dumps({
            "email": email, "token": token, "expires_at": int(self._clock()) + _TOKEN_SECONDS,
        }), mode=0o600, fsync_dir=True)
        return token

    def _authorized(self, method, path, token, *, payload=None, may_write=False):
        code, body, final = self._request(method, path, token=token, payload=payload, may_write=may_write)
        if code == 401:
            self._forget_token()
            raise DirectoryProviderError("TinyLaunch ended the sign-in. OMA signs in again on the next check.",
                                         may_have_written=False)
        return code, body, final

    # Launch steps ------------------------------------------------------------------------------

    def _maker(self, token: str, maker: dict) -> None:
        code, _, _ = self._authorized("GET", _API + "/maker", token)
        if code == 200:
            return
        if code != 404:
            raise DirectoryProviderError("TinyLaunch did not return the maker profile.")
        profile = {"firstName": maker["first_name"], "handle": maker["handle"],
                   **({"lastName": maker["last_name"]} if maker.get("last_name") else {}),
                   **({"xHandle": maker["x_handle"]} if maker.get("x_handle") else {})}
        code, body, _ = self._authorized("POST", _API + "/maker", token, payload=profile, may_write=True)
        if code == 409 and self._error(body) == "handle_taken":
            raise DirectoryProviderError(f"The TinyLaunch handle {maker['handle']} is taken. Revise the launch with "
                                         "another maker handle.", needs_action=True, next_step="revise")
        if code not in (200, 201, 409):
            raise DirectoryProviderError("TinyLaunch did not create the maker profile.", needs_action=True)

    def _category(self, value) -> int:
        if type(value) is int:
            return value
        code, body, _ = self._request("GET", _API + "/categories")
        rows = body.get("categories") if code == 200 and isinstance(body, dict) else None
        wanted = value.strip().casefold()
        for row in rows if isinstance(rows, list) else []:
            if (isinstance(row, dict) and type(row.get("id")) is int
                    and str(row.get("category_name", "")).strip().casefold() == wanted):
                return row["id"]
        raise DirectoryProviderError(f"TinyLaunch has no category named {value!r}. Revise the launch with one of its "
                                     "categories.", needs_action=True, next_step="revise")

    def _logo(self, logo_url: str) -> dict:
        try:
            with _private_diagnostics(), httpx2.Client(timeout=15, trust_env=False, follow_redirects=True,
                                                       transport=self._transport) as client, \
                    client.stream("GET", logo_url, headers={"Accept-Encoding": "identity"}) as response:
                kind = response.headers.get("content-type", "").split(";")[0].strip().lower()
                data = bytearray()
                for part in response.iter_raw():
                    if len(data) + len(part) > _MAX_LOGO:
                        raise DirectoryProviderError("TinyLaunch takes a logo of at most 200 KB. Revise the launch "
                                                     "with a smaller logo.", needs_action=True, next_step="revise")
                    data.extend(part)
                status = response.status_code
                final = str(response.url)
        except httpx2.HTTPError:
            raise DirectoryProviderError("OMA could not download the approved logo.") from None
        if status != 200 or kind not in _LOGO_TYPES or not data or not final.startswith("https://"):
            raise DirectoryProviderError("TinyLaunch takes a PNG, JPEG or WebP logo. Revise the launch with one.",
                                         needs_action=True, next_step="revise")
        return {"filename": "logo" + _LOGO_TYPES[kind], "content_base64": base64.b64encode(bytes(data)).decode()}

    def _startup(self, token: str, url: str, name: str, data: dict) -> int:
        host = (urlsplit(url).hostname or "").lower().removeprefix("www.")
        code, body, _ = self._authorized("GET", _API + "/startups", token)
        rows = body.get("startups") if code == 200 and isinstance(body, dict) else None
        if not isinstance(rows, list):
            raise DirectoryProviderError("TinyLaunch did not list the account's startups.")
        for row in rows:
            if (isinstance(row, dict) and type(row.get("id")) is int and isinstance(row.get("url"), str)
                    and (urlsplit(row["url"]).hostname or "").lower().removeprefix("www.") == host):
                # A startup from an earlier attempt that stopped before booking its launch.
                return row["id"]
        startup = {"name": name, "tagline": data["tagline"], "description": _paragraphs(data["description"]),
                   "url": url, "category_id": self._category(data["category"]), "logo": self._logo(data["logo_url"])}
        code, body, _ = self._authorized("POST", _API + "/startups", token, payload=startup, may_write=True)
        if code in (400, 413):
            raise DirectoryProviderError(f"TinyLaunch refused the startup ({self._error(body) or 'invalid request'}). "
                                         "Revise the launch.", needs_action=True, next_step="revise")
        if code != 201 or not isinstance(body, dict) or type(body.get("id")) is not int:
            raise DirectoryProviderError("TinyLaunch did not confirm the startup.", may_have_written=True)
        return body["id"]

    def _free_date(self, wanted) -> str:
        today = datetime.fromtimestamp(self._clock(), UTC).date()
        for page in range(_DATE_PAGES):
            code, body, _ = self._request("GET", _API + f"/launch-dates?offset={page * 10}")
            windows = body.get("windows") if code == 200 and isinstance(body, dict) else None
            if not isinstance(windows, list):
                raise DirectoryProviderError("TinyLaunch did not list its launch dates.")
            for window in windows:
                day = _day(window.get("date")) if isinstance(window, dict) else None
                if day is None or day <= today or window.get("bookable_free") is not True:
                    continue
                if wanted == "next-free" or day.isoformat() == wanted:
                    return day.isoformat()
            if not isinstance(body.get("next_offset"), int):
                break
        if wanted == "next-free":
            raise DirectoryProviderError("TinyLaunch has no free launch date open. OMA checks again later.")
        raise DirectoryProviderError(f"TinyLaunch has no free slot on {wanted}. Revise the launch with next-free or "
                                     "another date.", needs_action=True, next_step="revise")

    # Route interface ---------------------------------------------------------------------------

    def status(self, url, submission_id=None, *, email=None, name=None, description=None, launch_date=None,
               key=None, account_id=None) -> dict:
        """Before submission there is nothing to read without signing in; submit checks for an earlier startup."""
        if submission_id is None:
            return {"status": "missing"}
        if not isinstance(submission_id, str) or not _ID.fullmatch(submission_id):
            raise DirectoryProviderError("The TinyLaunch launch identifier is invalid.", needs_action=True)
        receipt = {"status": "queued", "submission_id": submission_id,
                   "listing_url": f"{_ORIGIN}/launch/{submission_id}",
                   **({"launch_date": launch_date} if _day(launch_date) else {})}
        day = _day(launch_date)
        if day is not None and datetime.fromtimestamp(self._clock(), UTC).date() < day:
            return receipt
        code, body, final = self._request("GET", f"/launch/{submission_id}")
        if code != 200 or not isinstance(body, str):
            return receipt
        page = _LaunchPage(url)
        page.feed(body)
        page.close()
        parsed = urlsplit(final)
        if page.product_link and parsed.path.startswith(f"/launch/{submission_id}"):
            return {**receipt, "status": "live", "listing_url": _ORIGIN + parsed.path}
        return receipt

    def submit(self, url, email, name, description, *, key=None, account_id=None) -> dict:
        """Book a free launch on the first free date, or the approved one."""
        if not _text(name, 1, 30):
            raise DirectoryProviderError("TinyLaunch takes a product name of 1 to 30 characters. Revise the launch.",
                                         needs_action=True, next_step="revise")
        try:
            data = validate_details(description, url)
        except ValueError as error:
            raise DirectoryProviderError(str(error), needs_action=True, next_step="revise") from None
        launch = self._free_date(data.get("launch_date", "next-free"))
        token = self._sign_in(email)
        self._maker(token, data["maker"])
        startup = self._startup(token, url, name, data)
        code, body, _ = self._authorized("POST", _API + "/launches", token,
                                         payload={"startup_id": startup, "date": launch}, may_write=True)
        if code == 409 or self._error(body) in {"already_scheduled", "launch_exists"}:
            return {"status": "existing"}
        if code == 400:
            raise DirectoryProviderError("TinyLaunch refused the launch date. OMA picks another free date.",
                                         may_have_written=False)
        if (code != 201 or not isinstance(body, dict) or type(body.get("id")) is not int
                or body.get("premium") is not False or body.get("payment_url")):
            raise DirectoryProviderError("TinyLaunch did not confirm a free launch.", may_have_written=True)
        launch_id = str(body["id"])
        return {"status": "queued", "submission_id": launch_id, "launch_date": str(body.get("date") or launch),
                "listing_url": f"{_ORIGIN}/launch/{launch_id}"}
