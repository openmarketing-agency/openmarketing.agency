"""Deliver free AZN8 listings via its documented API and the workspace's pinned Gmail inbox.

Account secrets are private to the Workspace. Public receipts never contain mailbox
messages, verification tokens, or account credentials.
"""

from base64 import urlsafe_b64decode
from hashlib import sha256
import json
from pathlib import Path
import re
from secrets import token_urlsafe
from time import monotonic, time
from urllib.parse import parse_qs, urlsplit

from hermes_cli.oma_workspace.external_mcp import _private_diagnostics
from hermes_cli.oma_workspace.integration_bindings import _read_private, private_directory
from tools.skill_usage import skill_file_lock
from utils import atomic_write_text

from .directory_provider import DirectoryGmail, DirectoryProviderError, _message_body, _trusted_verification

_ORIGIN = "https://azn8.com"
_LISTINGS = "/api/v1/listings"
_VERIFY = "/api/auth/verify-email"
_RESET_REQUEST = "/api/auth/request-password-reset"
_RESET = "/api/auth/reset-password"
_RESET_TOKEN = re.compile(r"[A-Za-z0-9_-]{8,256}\Z")
_MAX_RESPONSE = 1024 * 1024
_SLUG = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*\Z")
_API_KEY = re.compile(r"azn8_[A-Za-z0-9_-]{12,256}\Z")
_JWT = re.compile(r"[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){2}\Z")
_SESSION_RETRY_MINIMUM = 120


def _client():
    import httpx2

    return httpx2.Client(base_url=_ORIGIN, timeout=8, trust_env=False, follow_redirects=False, headers={
        "Accept": "application/json", "Accept-Encoding": "identity", "User-Agent": "OpenMarketingAgency-AZN8-Agent/1.0",
    })


def _request(client, method: str, path: str, **kwargs) -> tuple[int, dict]:
    import httpx2

    # The path can carry a verification token. Keep HTTP diagnostics out of publisher and Workspace logs.
    deadline = monotonic() + 15
    try:
        with _private_diagnostics(), client.stream(method, path, **kwargs) as response:
            if response.is_redirect or response.headers.get("content-encoding", "identity").lower() != "identity":
                raise ValueError
            raw = bytearray()
            for chunk in response.iter_raw():
                raw.extend(chunk)
                if len(raw) > _MAX_RESPONSE or monotonic() > deadline:
                    raise ValueError
            data = json.loads(raw)
            if not isinstance(data, dict):
                raise ValueError
            return response.status_code, data
    except (httpx2.HTTPError, ValueError):
        raise DirectoryProviderError("AZN8 did not return a usable API response.",
                                     may_have_written=method != "GET" or path == _VERIFY) from None


def _product_host(url: str) -> str:
    try:
        parsed = urlsplit(url)
        if parsed.scheme == "https" and parsed.hostname and not parsed.username and not parsed.password:
            return parsed.hostname.lower().removeprefix("www.")
    except ValueError:
        pass
    raise DirectoryProviderError("AZN8 needs a verified HTTPS product URL.")


def _payload(url: str, name: str, tagline: str, description: str) -> dict:
    _product_host(url)
    if not 1 <= len(name.strip()) <= 80 or not 1 <= len(tagline.strip()) <= 160 or len(description) > 4000 or len(url) > 500:
        raise DirectoryProviderError("AZN8 requires a name up to 80 characters, a tagline up to 160, and a description up to 4,000.")
    data = {"website_url": url, "name": name, "tagline": tagline}
    if description:
        data["description"] = description
    return data


def _verification_token(link: str, address: str) -> str:
    try:
        parsed = urlsplit(link)
        token, = parse_qs(parsed.query).get("token", [])
        if (parsed.scheme != "https" or parsed.netloc != "azn8.com" or parsed.path != _VERIFY or parsed.fragment
                or len(token) > 4096 or not _JWT.fullmatch(token)):
            raise ValueError
        encoded = token.split(".")[1]
        claims = json.loads(urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4)))
        # AZN8 validates the JWT signature. Check its intended mailbox and action before passing it on.
        if (not isinstance(claims, dict) or not isinstance(claims.get("email"), str) or claims["email"].lower() != address
                or claims.get("updateTo") or claims.get("requestType")):
            raise ValueError
        return token
    except (ValueError, TypeError):
        raise DirectoryProviderError("The AZN8 email does not contain a matching account verification link.") from None


def _credential_path(home: Path, email: str) -> Path:
    return private_directory(home) / ("directory-azn8-" + sha256(email.lower().encode()).hexdigest() + ".json")


def _load(path: Path) -> dict | None:
    raw = _read_private(path, limit=1024)
    try:
        if raw is None:
            return None
        state = json.loads(raw)
        if (not isinstance(state, dict) or not isinstance(state.get("password"), str)
                or type(state.get("requested_at")) is not int or type(state.get("registered")) is not bool
                or type(state.get("last_sign_in_at", 0)) is not int
                or "key" in state and (not isinstance(state["key"], str) or not _API_KEY.fullmatch(state["key"]))):
            raise ValueError
        return state
    except (TypeError, ValueError):
        raise DirectoryProviderError("The Workspace could not read its saved AZN8 credentials.") from None


def _save(path: Path, state: dict) -> None:
    atomic_write_text(path, json.dumps(state), mode=0o600, fsync_dir=True)


def _bearer(key: str) -> dict:
    return {"Authorization": f"Bearer {key}"}


def _save_key(path: Path, state: dict, key: object) -> None:
    if not isinstance(key, str) or not _API_KEY.fullmatch(key):
        raise DirectoryProviderError("AZN8 did not return a valid API key for the approved inbox.")
    state.update(registered=True, key=key)
    _save(path, state)


def _establish_key(client, path: Path, state: dict, email: str) -> bool:
    state["last_sign_in_at"] = int(time())
    _save(path, state)
    status, session = _request(client, "POST", "/api/auth/sign-in/email", json={"email": email, "password": state["password"]})
    if status == 403 and session.get("code") == "EMAIL_NOT_VERIFIED":
        state.update(registered=True, requested_at=state["last_sign_in_at"])
        _save(path, state)
        return False
    if status == 401:
        # The account exists, but not with this password: OMA did not create it, or someone changed it. Ask the
        # person for the password, or for leave to reset it through the inbox.
        raise DirectoryProviderError(
            f"AZN8 already has an account for {email}, and OMA doesn't know its password. Enter the password, "
            "or let OMA reset it through the inbox.", needs_action=True, next_step="account_password")
    user = session.get("user")
    if status != 200 or not isinstance(user, dict) or str(user.get("email", "")).lower() != email or user.get("emailVerified") is not True:
        raise DirectoryProviderError("AZN8 did not confirm sign-in for the approved inbox.")
    status, data = _request(client, "POST", "/api/v1/api-keys", json={"name": "Open Marketing Agency"})
    if status not in {200, 201}:
        raise DirectoryProviderError("AZN8 could not create an API key for the verified inbox.")
    _save_key(path, state, data.get("key"))
    return True


def _listing(row: dict, host: str) -> dict | None:
    url = row.get("website_url", "") if isinstance(row, dict) else ""
    try:
        website = urlsplit(url) if isinstance(url, str) else urlsplit("")
    except ValueError:
        return None
    if website.scheme not in {"http", "https"} or (website.hostname or "").lower().removeprefix("www.") != host:
        return None
    slug = row.get("slug")
    if not isinstance(slug, str) or len(slug) > 128 or not _SLUG.fullmatch(slug):
        raise DirectoryProviderError("AZN8 returned an invalid listing identifier.")
    state = row.get("status")
    if state == "live":
        return {"status": "live", "submission_id": slug, "listing_url": f"{_ORIGIN}/listing/{slug}"}
    if state in {"draft", "pending"}:
        return {"status": "queued", "submission_id": slug}
    return {"status": "existing", "submission_id": slug}


def _search_listing(client, host: str, key: str | None = None) -> dict:
    # Public q does not guarantee exact domain search. Never use a public miss to overwrite an
    # owned listing: publish checks the full private inventory before it calls the write route.
    params = {"limit": 50, **({"mine": "1"} if key else {"q": host})}
    headers = _bearer(key) if key else {}
    for page in range(1, 9):
        code, data = _request(client, "GET", _LISTINGS, params={**params, "page": page}, headers=headers)
        if key and code in {401, 403}:
            raise DirectoryProviderError("AZN8 did not authorize the Workspace's saved API key.", needs_action=True)
        rows, total, limit = data.get("listings"), data.get("total"), data.get("limit")
        if (code != 200 or not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows)
                or type(total) is not int or type(limit) is not int or not 1 <= limit <= 50 or total < 0):
            raise DirectoryProviderError("AZN8 could not confirm its existing listings.")
        for row in rows:
            if result := _listing(row, host):
                return result
        if page * limit >= total:
            return {"status": "missing"}
    raise DirectoryProviderError("AZN8's existing listings could not be checked within this run.")



def _reset_token(link: str) -> str | None:
    """The token of an AZN8 password-reset link, by its API path or its reset page."""
    try:
        parsed = urlsplit(link.rstrip(".,)"))
    except ValueError:
        return None
    if parsed.scheme != "https" or parsed.netloc != "azn8.com":
        return None
    if parsed.path.startswith(_RESET + "/"):
        token = parsed.path.removeprefix(_RESET + "/")
    elif parsed.path == "/reset-password":
        tokens = parse_qs(parsed.query).get("token", [])
        token = tokens[0] if len(tokens) == 1 else ""
    else:
        return None
    return token if _RESET_TOKEN.fullmatch(token) else None


def _reset_pending(state: dict) -> bool:
    return bool(state.get("reset_requested_at")) and not state.get("reset_done_at")


def _send_reset(client, path: Path, state: dict, email: str) -> None:
    status, _ = _request(client, "POST", _RESET_REQUEST,
                         json={"email": email, "redirectTo": _ORIGIN + "/reset-password"})
    if status not in {200, 201, 202}:
        raise DirectoryProviderError("AZN8 did not accept the password reset request.")
    state["reset_sent_at"] = int(time())
    _save(path, state)

class AZN8Provider:
    """Use an account created by this Workspace to publish one approved AZN8 listing per domain."""

    def __init__(self, home: Path):
        self.home = home
        self.gmail = DirectoryGmail(home)

    def mailbox(self, address: str, account_id: str | None = None) -> str:
        return self.gmail.mailbox(address, account_id)

    def status(self, url: str, submission_id: str | None = None, *, email: str | None = None) -> dict:
        host = _product_host(url)
        state = _load(_credential_path(self.home, email)) if email else None
        key = state.get("key") if state else None
        if email and not key:
            raise DirectoryProviderError("OMA could not confirm the listing without its AZN8 account key.", needs_action=True)
        with _client() as client:
            if submission_id:
                if len(submission_id) > 128 or not _SLUG.fullmatch(submission_id):
                    raise DirectoryProviderError("The AZN8 listing identifier is invalid.")
                code, data = _request(client, "GET", f"{_LISTINGS}/{submission_id}", headers=_bearer(key) if key else {})
                if code == 200 and (result := _listing(data.get("listing", data), host)):
                    return result
                if code != 404:
                    raise DirectoryProviderError("AZN8 did not confirm the requested product listing.")
            return _search_listing(client, host, key)

    def submit(self, url: str, email: str, name: str, description: str, *, tagline: str) -> dict:
        """Register the mailbox or reconnect to the saved account. This step does not publish."""
        _payload(url, name, tagline, description)
        path = _credential_path(self.home, email)
        with skill_file_lock(path.with_suffix(".lock")), _client() as client:
            state = _load(path)
            if state and state.get("key"):
                return {"status": "ready"}
            if state and _reset_pending(state):
                # The person chose a reset: AZN8 mails a link to the pinned inbox, and OMA sets its saved password.
                if not state.get("reset_sent_at"):
                    _send_reset(client, path, state, email)
                return {"status": "awaiting_email"}
            if state and state["registered"]:
                return {"status": "awaiting_email"}
            if state is None:
                state = {"password": token_urlsafe(32), "registered": False, "requested_at": int(time())}
                _save(path, state)
            status, data = _request(client, "POST", "/api/v1/agents/register",
                                    json={"name": name, "email": email, "password": state["password"]})
            if status == 202 and data.get("verification_required") is True:
                state["registered"] = True
                _save(path, state)
                return {"status": "awaiting_email"}
            if status == 201 and isinstance(data.get("api_key"), dict):
                _save_key(path, state, data["api_key"].get("key"))
                return {"status": "ready"}
            if status == 409 and data.get("code") == "account_exists":
                return {"status": "ready" if _establish_key(client, path, state, email) else "awaiting_email"}
            raise DirectoryProviderError("AZN8 did not accept registration for the approved inbox.",
                                         needs_action=status in {400, 401, 403, 422})

    def verify_from_inbox(self, account_id, address, url, started_at, submission_id=None) -> bool:
        path = _credential_path(self.home, address)
        with skill_file_lock(path.with_suffix(".lock")), _client() as client:
            state = _load(path)
            if state is None:
                raise DirectoryProviderError("The Workspace has no saved AZN8 registration for this inbox.")
            if state.get("key"):
                return True
            if _reset_pending(state):
                return self._finish_reset(client, path, state, account_id, address)
            if not state["registered"]:
                # A lost register response is safe to recover only with OMA's own saved password.
                return _establish_key(client, path, state, address)
            link = self.gmail.find_verification_url(account_id, address, state["requested_at"], venue="azn8.com", paths=(_VERIFY,))
            if link:
                token = _verification_token(link, address)
                digest = sha256(token.encode()).hexdigest()
                if state.get("verification_digest") != digest:
                    state["verification_digest"] = digest
                    _save(path, state)
                    # AZN8's Better Auth URL can include a callback. Redeem only its token, with no redirect.
                    status, data = _request(client, "GET", _VERIFY, params={"token": token})
                    if status == 200 and data.get("status") is True:
                        return _establish_key(client, path, state, address)
            # If verification already succeeded outside this run, sign-in recovers it. An unverified sign-in
            # can trigger a fresh email, so keep it infrequent even if the Workspace is restarted.
            if int(time()) - max(state["requested_at"], state.get("last_sign_in_at", 0)) >= _SESSION_RETRY_MINIMUM:
                return _establish_key(client, path, state, address)
            return False

    def _finish_reset(self, client, path: Path, state: dict, account_id: str, address: str) -> bool:
        if not state.get("reset_sent_at"):
            _send_reset(client, path, state, address)
            return False
        tokens = set()
        for message in self.gmail._newest_first(self.gmail._verification_messages(
                account_id, address, state["reset_sent_at"], "azn8.com", subject=False)):
            if not _trusted_verification(message, address, "azn8.com", state["reset_sent_at"], subject=False):
                continue
            tokens = {token for link in re.findall(r"https://[^\s<>\"']+", _message_body(message))
                      if (token := _reset_token(link))}
            if tokens:
                break
        if len(tokens) != 1:
            return False
        status, data = _request(client, "POST", _RESET, json={"newPassword": state["password"], "token": tokens.pop()})
        if status != 200 or data.get("status") is False:
            raise DirectoryProviderError("AZN8 did not accept the password reset. Ask for a new reset in Approvals.",
                                         needs_action=True, next_step="account_password")
        state["reset_done_at"] = int(time())
        _save(path, state)
        # Signing in with the new password finishes, or asks AZN8 to mail, the email verification.
        return _establish_key(client, path, state, address)

    def publish(self, url: str, email: str, name: str, description: str, *, tagline: str) -> dict:
        data = _payload(url, name, tagline, description)
        host = _product_host(url)
        path = _credential_path(self.home, email)
        with skill_file_lock(path.with_suffix(".lock")), _client() as client:
            state = _load(path)
            if not state or not state.get("key"):
                raise DirectoryProviderError("AZN8 email verification is required before publishing.")
            key = state["key"]
            existing = _search_listing(client, host, key)
            if existing["status"] != "missing":
                return {**existing, "status": "existing"}
            status, receipt = _request(client, "POST", _LISTINGS, json=data, headers=_bearer(key))
            if status == 200:
                # AZN8 documents existing listings as 200 and new listings as 201.
                return {"status": "existing"}
            if status != 201:
                raise DirectoryProviderError("AZN8 did not confirm the approved submission.", may_have_written=status >= 500,
                                             needs_action=status in {400, 401, 403, 422})
            row = receipt.get("listing", receipt)
            # The create contract guarantees the public URL and status. Derive the slug from its exact origin.
            parsed = urlsplit(row.get("url", "")) if isinstance(row, dict) else None
            if parsed and parsed.scheme == "https" and parsed.netloc == "azn8.com" and not parsed.query and not parsed.fragment:
                slug = parsed.path.removeprefix("/listing/")
                if parsed.path.startswith("/listing/") and _SLUG.fullmatch(slug):
                    if result := _listing({**row, "slug": slug, "website_url": row.get("website_url", url)}, host):
                        return result
            raise DirectoryProviderError("AZN8 created a listing without a confirmed receipt.", may_have_written=True)
