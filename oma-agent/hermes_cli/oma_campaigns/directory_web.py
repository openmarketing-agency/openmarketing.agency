"""Support browser delivery to any catalog or added directory that has no dedicated adapter.

The publisher drives its own browser through the directory's sign-up, sign-in and
submission forms. This module gives it the two things a browser cannot: a
per-directory account kept private in the Workspace, and the confirmation link or
one-time code the directory mailed to the listing inbox (Gmail through Composio, or
any IMAP inbox saved with ``directory-imap``).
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

from .directory_catalog import excluded, get_directory, load_catalog  # noqa: F401 (re-exported for callers)
from .directory_imap import ImapMailbox, check_settings
from .directory_provider import (DirectoryGmail, DirectoryProviderError, _headers, _message_body, _message_time,
                                 _public_url, resolve_tracking_link)
from .directory_routes import DIRECTORY_ROUTES
from .launch_catalog import browser_launch, get_launch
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
    """The catalog entry for a directory or launch board delivered through the browser, or None for adapter routes."""
    if not isinstance(platform, str) or platform in DIRECTORY_ROUTES:
        return None
    if (launch := browser_launch(platform)) is not None:
        return launch
    if excluded(platform):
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
        raise ValueError("Choose a catalog or added directory without a dedicated route (add a new one with directory-add <url>). Adapter routes manage their own accounts.")
    email = email.strip().lower()
    if imap_settings(home, email) is None:
        (gmail or DirectoryGmail(home)).mailbox(email)
    key = f"{directory_id}:{email}"
    with _locked_accounts(home) as accounts:
        account = accounts.get(key)
        created = account is None
        if created:
            account = {"password": _password(), "created_at": int(time())}
            accounts[key] = account
    result = {
        "directory": directory_id, "name": entry["name"], "email": email, "password": account["password"],
        "created": created, "submission_url": entry.get("submission_url") or entry.get("website"),
        "sign_in": entry.get("sign_in", []), "captcha": entry.get("captcha"), "cost": entry.get("cost"),
        # OMA made this password for this directory alone, so the vault's rule against typing passwords does not
        # cover it. The person sees it in Approvals.
        "use": f"Type this email and password yourself into {entry['name']}'s own sign-up, sign-in or reset form "
               "only. It is OMA's account for this directory, not a saved login: do not use browser_vault for it.",
    }
    if account.get("reset_requested_at") and not account.get("reset_at"):
        # The person chose a reset: use the directory's "Forgot password" link with the inbox command, set exactly
        # this password, then run directory-account again with --mark reset.
        result["reset_password"] = True
    return result


def record_account(home: Path, directory_id: str, email: str, state: str) -> dict:
    """Remember whether the account was registered or confirmed, so later runs sign in instead."""
    if state not in {"registered", "confirmed", "reset"}:
        raise ValueError("Account state must be registered, confirmed or reset.")
    key = f"{directory_id}:{email.strip().lower()}"
    with _locked_accounts(home) as accounts:
        if key not in accounts:
            raise ValueError("Create the directory account first.")
        accounts[key][state + "_at"] = int(time())
        return {"directory": directory_id, "email": email.strip().lower(), "state": state}


# Inbox ------------------------------------------------------------------------------------------

# Form builders and sending services that mail on a directory's behalf from their own domain.
# Their mail is trusted only when it passes DMARC for that service and names the directory.
SENDING_SERVICES = {
    "google.com", "typeform.com", "tally.so", "jotform.com", "paperform.co", "airtable.com", "notion.so",
    "formspree.io", "getform.io", "fillout.com", "sendgrid.net", "mailgun.org", "amazonses.com", "resend.dev",
    "postmarkapp.com", "mandrillapp.com", "mailchimpapp.net", "sparkpostmail.com", "brevo.com", "sendinblue.com",
    "customeriomail.com", "mailerlite.com", "convertkit.com", "beehiiv.com", "substack.com", "loops.so",
    "supabase.io",
}
_IMAGE_LIMIT = 5


def save_imap(home: Path, email: str, settings: dict) -> dict:
    """Keep IMAP access for a listing inbox that is not on Gmail, private to the Workspace."""
    email = email.strip().lower()
    if not re.fullmatch(r"[^\s@]+@[^\s@]+\.[a-z]{2,63}", email):
        raise ValueError("Enter the listing email address.")
    settings = check_settings(settings)
    ImapMailbox(settings).fetch(int(time()) - 3600, limit=1)
    with _locked_accounts(home) as accounts:
        accounts["imap:" + email] = settings
    return {"email": email, "imap": settings["host"], "configured": True}


def imap_settings(home: Path, email: str) -> dict | None:
    with _locked_accounts(home) as accounts:
        value = accounts.get("imap:" + email.strip().lower())
    return dict(value) if isinstance(value, dict) else None


def _auth_domains(message: dict) -> tuple[set[str], str]:
    """Domains that passed DMARC (or aligned DKIM) for this message, from the receiving server's own header."""
    headers = _headers(message)
    auth = headers.get("authentication-results", "").lower()
    if not message.get("_imap") and not auth.startswith("mx.google.com;"):
        return set(), ""
    passed = set(re.findall(r"\bdmarc=pass\b[^;]*?\bheader\.from=([a-z0-9.-]+)", auth))
    sender = re.search(r"@([a-z0-9.-]+)>?\s*$", headers.get("from", "").lower())
    return passed, sender.group(1) if sender else ""


def _trusted(message: dict, address: str, entry: dict, domains: set[str], since: int) -> bool:
    headers = _headers(message)
    if address not in headers.get("to", "").lower() or _message_time(message, headers) < since:
        return False
    passed, sender = _auth_domains(message)
    if any(_on_domain(domain, domains) for domain in passed) and _on_domain(sender, domains):
        return True
    # A sending service: DMARC passes for the service itself and the message names the directory.
    if any(_on_domain(domain, SENDING_SERVICES) for domain in passed) and _on_domain(sender, SENDING_SERVICES):
        body = (headers.get("subject", "") + "\n" + _message_body(message)).lower()
        names = {entry["name"].lower()} | domains
        return any(name and name in body for name in names)
    return False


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


_ANCHOR = re.compile(r"<a\b[^>]*\bhref=[\"'](https://[^\"']+)[\"'][^>]*>(.*?)</a>", re.IGNORECASE | re.DOTALL)
_ANCHOR_STEP = re.compile(r"confirm|verif|activat|sign ?in|log ?in|get started|continue|complete|publish|approve",
                          re.IGNORECASE)


def _links(body: str, domains: set[str], *, resolve=resolve_tracking_link) -> list[str]:
    candidates = [(url, "") for url in re.findall(r"https://[^\s<>\"']+", body)]
    candidates += [(url, re.sub(r"<[^>]*>", " ", text)) for url, text in _ANCHOR.findall(body)]
    links, resolved = [], 0
    for raw, label in candidates:
        parsed = _public_url(raw.replace("&amp;", "&").rstrip(".,)"))
        if not parsed or _LINK_SKIP.search(parsed.geturl()):
            continue
        url = parsed.geturl()
        if not _on_domain(parsed.hostname, domains):
            # Click-tracking links hide the destination; follow labelled ones to the directory.
            if not _ANCHOR_STEP.search(label) or resolved >= 6:
                continue
            resolved += 1
            url = resolve(url, domains)
            parsed = _public_url(url) if url else None
            if not parsed:
                continue
        if (_LINK_STEP.search(parsed.path) or _LINK_STEP.search(parsed.query) or _ANCHOR_STEP.search(label)) \
                and url not in links:
            links.append(url)
    return links


def _image_dir(home: Path) -> Path:
    directory = _member(_member(_member(home, "oma"), "directory-submissions"), "inbox-images")
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    return directory


def _save_image(home: Path, data: bytes, kind: str) -> str:
    suffix = {"image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp"}.get(kind, ".img")
    path = _image_dir(home) / (secrets.token_hex(8) + suffix)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "wb") as stream:
        stream.write(data)
    return str(path)


def _images(home: Path, message: dict, gmail, account_id: str | None) -> list[str]:
    """Images that may carry a code: remote images in the body and image attachments saved privately."""
    from base64 import urlsafe_b64decode

    found = []
    body = _message_body(message)
    for tag in re.findall(r"<img\b[^>]*>", body, re.IGNORECASE):
        if re.search(r"\b(?:width|height)=[\"']?1[\"'\s>]", tag):
            continue  # tracking pixel
        src = re.search(r"\bsrc=[\"'](https://[^\"']+)[\"']", tag)
        if src and _public_url(src.group(1)):
            found.append(src.group(1))
    for image in message.get("_images", []):
        found.append(_save_image(home, image["data"], image["mimeType"]))
    parts = [message.get("payload")]
    while parts and len(found) < _IMAGE_LIMIT:
        part = parts.pop()
        if not isinstance(part, dict):
            continue
        parts.extend(part.get("parts") or [])
        kind, data = part.get("mimeType", ""), part.get("body") or {}
        if not kind.startswith("image/"):
            continue
        try:
            if isinstance(data.get("data"), str):
                found.append(_save_image(home, urlsafe_b64decode(data["data"] + "=" * (-len(data["data"]) % 4)), kind))
            elif isinstance(data.get("attachmentId"), str) and gmail is not None and message.get("messageId"):
                result = gmail._execute("GMAIL_GET_ATTACHMENT", {
                    "user_id": "me", "message_id": message["messageId"], "attachment_id": data["attachmentId"],
                    "file_name": part.get("filename") or "image"}, account=account_id)
                file = result.get("file") if isinstance(result.get("file"), dict) else result
                url = file.get("s3url") or file.get("url")
                if isinstance(file.get("data"), str):
                    found.append(_save_image(home, urlsafe_b64decode(file["data"] + "=" * (-len(file["data"]) % 4)), kind))
                elif isinstance(url, str) and _public_url(url):
                    found.append(url)
        except (ValueError, DirectoryProviderError, OSError):
            continue
    return found[:_IMAGE_LIMIT]


def directory_inbox(home: Path, directory_id: str, email: str, since: int, *, gmail: DirectoryGmail | None = None,
                    imap: ImapMailbox | None = None, resolve=resolve_tracking_link) -> dict:
    """Read the newest trusted email from the directory and return its confirmation link, code, or code images."""
    # A launch board with an API may still need a browser sign-in once, such as SaaS Page's key page.
    entry = web_directory(directory_id) or get_launch(directory_id)
    if entry is None:
        raise ValueError("Choose a catalog or added directory without a dedicated route, or a launch board.")
    return read_venue_mail(home, directory_id, entry, email, since, gmail=gmail, imap=imap, resolve=resolve)


def read_venue_mail(home: Path, directory_id: str, entry: dict, email: str, since: int, *,
                    gmail: DirectoryGmail | None = None, imap: ImapMailbox | None = None,
                    resolve=resolve_tracking_link) -> dict:
    """Read the newest trusted email from a venue (``entry`` names it and its website) for its link or code."""
    if type(since) is not int or not time() - _MAX_LOOKBACK <= since <= time() + 60:
        raise ValueError("Pass --since as the Unix time the directory step started, within the last 7 days.")
    email = email.strip().lower()
    domains = venue_domains(entry)
    account_id = None
    settings = imap_settings(home, email) if imap is None and gmail is None else None
    if imap is not None or settings is not None:
        imap = imap or ImapMailbox(settings)
        messages = imap.fetch(since)
        gmail = None
    else:
        gmail = gmail or DirectoryGmail(home)
        account_id = gmail.mailbox(email)
        senders = sorted(domains | SENDING_SERVICES)
        query = "{" + " ".join(f"from:{domain}" for domain in senders) + "}"
        messages = gmail.fetch_messages(account_id, email, f'{query} to:"{email}" after:{since}')
    trusted = [message for message in messages if isinstance(message, dict) and _trusted(message, email, entry, domains, since)]
    trusted.sort(key=lambda message: _message_time(message, _headers(message)), reverse=True)
    for message in trusted:
        headers = _headers(message)
        body = _message_body(message)
        links = _links(body, domains, resolve=resolve)
        code = _code(headers.get("subject", "") + "\n" + body)
        if links or code:
            return {"directory": directory_id, "found": True, "subject": headers.get("subject", "")[:200],
                    "received_at": int(_message_time(message, headers)), "links": links[:3], "code": code}
    for message in trusted:
        images = _images(home, message, gmail, account_id)
        if images:
            headers = _headers(message)
            return {"directory": directory_id, "found": True, "subject": headers.get("subject", "")[:200],
                    "received_at": int(_message_time(message, headers)), "links": [], "code": None, "images": images,
                    "hint": "The email shows its code only as an image. Read it with vision_analyze, then type it."}
    return {"directory": directory_id, "found": False, "checked": len(messages),
            "hint": "Nothing yet. Wait 20–60 seconds and check again, or resend the email from the directory."}
