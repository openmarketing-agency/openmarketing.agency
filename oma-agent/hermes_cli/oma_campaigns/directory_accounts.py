"""The directory accounts behind listings: show the person the sign-in OMA uses, and take theirs.

OMA creates a directory account with a password it generates. The person can always see that password in
Approvals and save it. When a directory already has an account OMA did not create, the person either enters its
password or lets OMA reset it through the listing inbox; OMA then uses, and shows, the new password.
"""

from __future__ import annotations

from pathlib import Path
from time import time

from . import directory_azn8, directory_web

# Directories whose route signs in with a username and password that OMA keeps.
_ROUTED_ACCOUNTS = {"azn8"}
_MAX_PASSWORD = 256


def supports_account(platform: str) -> bool:
    return platform in _ROUTED_ACCOUNTS or directory_web.web_directory(platform) is not None


def _web_key(platform: str, email: str) -> str:
    return f"{platform}:{email.strip().lower()}"


def account(home: Path, platform: str, email: str) -> dict | None:
    """The sign-in OMA keeps for this directory and inbox, with its password, or None when there is none yet."""
    email = email.strip().lower()
    if platform in _ROUTED_ACCOUNTS:
        state = directory_azn8._load(directory_azn8._credential_path(home, email))
        if state is None:
            return None
        return {"email": email, "password": state["password"], "origin": state.get("origin", "oma"),
                "created_at": state["requested_at"], "signed_in": bool(state.get("key")),
                "reset_pending": directory_azn8._reset_pending(state)}
    if directory_web.web_directory(platform) is None:
        return None
    with directory_web._locked_accounts(home) as accounts:
        saved = accounts.get(_web_key(platform, email))
        saved = dict(saved) if isinstance(saved, dict) else None
    if saved is None:
        return None
    return {"email": email, "password": saved["password"], "origin": saved.get("origin", "oma"),
            "created_at": saved.get("created_at"), "signed_in": bool(saved.get("confirmed_at") or saved.get("registered_at")),
            "reset_pending": bool(saved.get("reset_requested_at")) and not saved.get("reset_at")}


def save_password(home: Path, platform: str, email: str, password: str | None, *, reset: bool = False) -> dict:
    """Keep the person's password for the directory, or a new one OMA sets through a reset."""
    if reset == (password is not None):
        raise ValueError("Enter the password, or choose a reset.")
    if password is not None and (not isinstance(password, str) or not 0 < len(password) <= _MAX_PASSWORD
                                 or password != password.strip() or not password.isprintable()):
        raise ValueError("Enter the account password as it is, up to 256 characters.")
    email = email.strip().lower()
    now = int(time())
    if platform in _ROUTED_ACCOUNTS:
        path = directory_azn8._credential_path(home, email)
        state = {"password": password or directory_web._password(), "registered": True, "requested_at": now,
                 "origin": "you" if password else "oma-reset"}
        if reset:
            state["reset_requested_at"] = now
        directory_azn8._save(path, state)
    elif directory_web.web_directory(platform) is not None:
        with directory_web._locked_accounts(home) as accounts:
            previous = accounts.get(_web_key(platform, email)) or {}
            saved = {"password": password or directory_web._password(), "created_at": previous.get("created_at", now),
                     "origin": "you" if password else "oma-reset", "registered_at": now}
            if reset:
                saved["reset_requested_at"] = now
            accounts[_web_key(platform, email)] = saved
    else:
        raise ValueError("This directory does not use an account OMA keeps.")
    return account(home, platform, email)
