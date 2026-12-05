"""Support browser delivery to any catalog directory that has no dedicated adapter.

The publisher drives its own browser through the directory's sign-up, sign-in and
submission forms. This module gives it the two things a browser cannot: a
per-directory account kept private in the Workspace, and the confirmation link or
one-time code the directory mailed to the connected Gmail inbox.
"""

from contextlib import contextmanager
import fcntl
import json
import os
from pathlib import Path
import re
import secrets
import stat
import string
from time import time
from urllib.parse import urlsplit

from .directory_catalog import get_directory, load_catalog
from .directory_provider import DirectoryGmail, DirectoryProviderError, _headers, _message_body, _message_time, _public_url
from .directory_routes import DIRECTORY_ROUTES
from .source import _member

_ACCOUNTS = "web-accounts.json"
_MAX_ACCOUNTS_BYTES = 1024 * 1024
_MAX_LOOKBACK = 7 * 24 * 60 * 60
_CODE_CONTEXT = re.compile(
    r"(?:code|otp|one[- ]time|passcode|pin|verification|verify|confirm|security|login|sign[- ]in)"
    r"[^0-9]{0,30}?(?<![0-9A-Za-z])([0-9]{4,8}|[A-Z0-9]{6,8})(?![0-9A-Za-z])",
    re.IGNORECASE,
)
_CODE_BEFORE = re.compile(r"(?<![0-9A-Za-z])([0-9]{4,8})(?![0-9A-Za-z])[^0-9A-Za-z]{0,20}"
                          r"(?:is your|is the)\s+(?:verification|confirmation|login|sign[- ]in|one[- ]time)?\s*code",
                          re.IGNORECASE)
_LINK_STEP = re.compile(r"(?:confirm|verif|activat|magic|login|sign[-_]?in|auth|callback|token|validate)", re.IGNORECASE)
_LINK_SKIP = re.compile(r"(?:unsubscribe|preferences|privacy|terms|/legal|support|help|twitter\.|facebook\.|linkedin\.)",
                        re.IGNORECASE)


def web_directory(platform: str) -> dict | None:
    """The catalog entry for a directory delivered through the browser, or None for adapter routes."""
    if not isinstance(platform, str) or platform in DIRECTORY_ROUTES:
        return None
    if platform in {item.get("id") for item in load_catalog().get("excluded", [])}:
        return None
    return get_directory(platform)


def _registrable(host: str) -> str:
    labels = host.lower().removeprefix("www.").split(".")
    # Keep three labels for common second-level public suffixes such as co.uk or com.au.
    if len(labels) >= 3 and labels[-2] in {"co", "com", "org", "net", "ac", "gov", "edu"} and len(labels[-1]) == 2:
        return ".".join(labels[-3:])
    return ".".join(labels[-2:])


def venue_domains(entry: dict) -> set[str]:
    """Domains the directory may mail from or link to: its website and its submission host."""
    domains = set()
    for key in ("website", "submission_url"):
        host = urlsplit(entry.get(key) or "").hostname
        if host:
            domains.add(_registrable(host))
    return domains


def _on_domain(host: str | None, domains: set[str]) -> bool:
    host = (host or "").lower().rstrip(".")
    return any(host == domain or host.endswith("." + domain) for domain in domains)


# Account storage -------------------------------------------------------------------------------

def _store(home: Path) -> Path:
    directory = _member(_member(home, "oma"), "directory-submissions")
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    mode = directory.stat().st_mode
    if not stat.S_ISDIR(mode) or (os.name == "posix" and mode & 0o077):
        raise OSError("Directory submission storage must be a private directory.")
    return _member(directory, _ACCOUNTS)


@contextmanager
def _locked_accounts(home: Path):
    path = _store(home)
    fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or (os.name == "posix" and info.st_mode & 0o077):
            raise OSError("Directory account storage must be a private file.")
        fcntl.flock(fd, fcntl.LOCK_EX)
        raw = os.pread(fd, _MAX_ACCOUNTS_BYTES + 1, 0)
        if len(raw) > _MAX_ACCOUNTS_BYTES:
            raise OSError("Directory account storage is too large.")
        accounts = json.loads(raw) if raw.strip() else {}
        if not isinstance(accounts, dict):
            raise OSError("Directory account storage is unreadable.")
        yield accounts
        data = json.dumps(accounts, sort_keys=True).encode()
        os.ftruncate(fd, 0)
        os.pwrite(fd, data, 0)
        os.fsync(fd)
    finally:
        os.close(fd)


def _password() -> str:
    # Satisfy common password rules: upper, lower, digit and symbol, 20 characters.
    alphabet = string.ascii_letters + string.digits
    core = [secrets.choice(alphabet) for _ in range(16)]
    extra = [secrets.choice(string.ascii_uppercase), secrets.choice(string.ascii_lowercase),
             secrets.choice(string.digits), secrets.choice("!@#$%*-_")]
    chars = core + extra
    secrets.SystemRandom().shuffle(chars)
    return "".join(chars)


def directory_account(home: Path, directory_id: str, email: str, *, gmail: DirectoryGmail | None = None) -> dict:
    """Return the directory account for this inbox, creating its password the first time."""
    entry = web_directory(directory_id)
    if entry is None:
        raise ValueError("Choose a catalog directory without a dedicated route. Adapter routes manage their own accounts.")
    email = email.strip().lower()
    (gmail or DirectoryGmail(home)).mailbox(email)
    key = f"{directory_id}:{email}"
    with _locked_accounts(home) as accounts:
        account = accounts.get(key)
        created = account is None
        if created:
            account = {"password": _password(), "created_at": int(time())}
            accounts[key] = account
    return {
        "directory": directory_id, "name": entry["name"], "email": email, "password": account["password"],
        "created": created, "submission_url": entry.get("submission_url") or entry.get("website"),
        "sign_in": entry.get("sign_in", []), "captcha": entry.get("captcha"), "cost": entry.get("cost"),
    }


def record_account(home: Path, directory_id: str, email: str, state: str) -> dict:
    """Remember whether the account was registered or confirmed, so later runs sign in instead."""
    if state not in {"registered", "confirmed"}:
        raise ValueError("Account state must be registered or confirmed.")
    key = f"{directory_id}:{email.strip().lower()}"
    with _locked_accounts(home) as accounts:
        if key not in accounts:
            raise ValueError("Create the directory account first.")
        accounts[key][state + "_at"] = int(time())
        return {"directory": directory_id, "email": email.strip().lower(), "state": state}


# Inbox ------------------------------------------------------------------------------------------

def _trusted(message: dict, address: str, domains: set[str], since: int) -> bool:
    headers = _headers(message)
    auth = headers.get("authentication-results", "").lower()
    from_domain = re.search(r"\bdmarc=pass\b[^;]*\bheader\.from=([a-z0-9.-]+)", auth)
    sender = headers.get("from", "").lower()
    sender_domain = re.search(r"@([a-z0-9.-]+)>?\s*$", sender)
    return bool(auth.startswith("mx.google.com;") and from_domain and _on_domain(from_domain.group(1), domains)
                and sender_domain and _on_domain(sender_domain.group(1), domains)
                and address in headers.get("to", "").lower() and _message_time(message, headers) >= since)


def _code(text: str) -> str | None:
    # Read only visible words: link targets and markup carry tokens that look like codes.
    text = re.sub(r"<[^>]*>", " ", re.sub(r"https?://\S+", " ", text))
    for pattern in (_CODE_BEFORE, _CODE_CONTEXT):
        found = {match.group(1) for match in pattern.finditer(text)}
        # Require at least one digit so words like "CONFIRM" are never taken as codes.
        found = {value for value in found if any(char.isdigit() for char in value)}
        if len(found) == 1:
            return found.pop()
    return None


def _links(body: str, domains: set[str]) -> list[str]:
    links = []
    for raw in re.findall(r"https://[^\s<>\"']+", body):
        parsed = _public_url(raw.rstrip(".,)"))
        if not parsed or not _on_domain(parsed.hostname, domains) or _LINK_SKIP.search(parsed.geturl()):
            continue
        if _LINK_STEP.search(parsed.path) or _LINK_STEP.search(parsed.query):
            url = parsed.geturl()
            if url not in links:
                links.append(url)
    return links


def directory_inbox(home: Path, directory_id: str, email: str, since: int, *, gmail: DirectoryGmail | None = None) -> dict:
    """Read the newest authenticated email from the directory and return its confirmation link or code."""
    entry = web_directory(directory_id)
    if entry is None:
        raise ValueError("Choose a catalog directory without a dedicated route.")
    if type(since) is not int or not time() - _MAX_LOOKBACK <= since <= time() + 60:
        raise ValueError("Pass --since as the Unix time the directory step started, within the last 7 days.")
    email = email.strip().lower()
    gmail = gmail or DirectoryGmail(home)
    account_id = gmail.mailbox(email)
    domains = venue_domains(entry)
    query = " OR ".join(f"from:{domain}" for domain in sorted(domains))
    data = gmail._execute("GMAIL_FETCH_EMAILS", {
        "user_id": email, "query": f'({query}) to:"{email}" after:{since}', "max_results": 10,
        "verbose": True, "include_payload": True,
    }, account=account_id)
    messages = data.get("messages")
    if not isinstance(messages, list):
        raise DirectoryProviderError("Gmail returned an unexpected directory message list.")
    trusted = [message for message in messages if isinstance(message, dict) and _trusted(message, email, domains, since)]
    trusted.sort(key=lambda message: _message_time(message, _headers(message)), reverse=True)
    for message in trusted:
        headers = _headers(message)
        body = _message_body(message)
        links = _links(body, domains)
        code = _code(headers.get("subject", "") + "\n" + body)
        if links or code:
            return {"directory": directory_id, "found": True, "subject": headers.get("subject", "")[:200],
                    "received_at": int(_message_time(message, headers)), "links": links[:3], "code": code}
    return {"directory": directory_id, "found": False, "checked": len(messages),
            "hint": "Nothing yet. Wait 20–60 seconds and check again, or resend the email from the directory."}
