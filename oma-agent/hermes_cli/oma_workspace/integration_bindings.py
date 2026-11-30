"""Trusted workspace-only inventory access and WordPress connector credentials."""

from collections.abc import Mapping
from dataclasses import dataclass, field
from hashlib import sha256
import http.client
import json
import os
from pathlib import Path
import re
import stat
from urllib.parse import urlsplit

from hermes_cli.oma_campaigns.connection_state import CONNECTORS, DEPLOYMENT, IDENTIFIER, INSTANCE, matches, parse_binding
from utils import atomic_write_text

_MAX_INVENTORY = 1_048_576
_MAX_CREDENTIAL = 4096


@dataclass(frozen=True)
class WordPressCredentials:
    username: str = field(repr=False)
    application_password: str = field(repr=False)


def parse_wordpress_credentials(value: object) -> WordPressCredentials:
    if not isinstance(value, Mapping) or set(value) != {"username", "application_password"}:
        raise ValueError("Enter a WordPress username and dedicated application password.")
    username, password = value["username"], value["application_password"]
    if (not isinstance(username, str) or not 1 <= len(username) <= 128 or not username.isprintable()
            or ":" in username or username != username.strip()
            or not isinstance(password, str) or not 1 <= len(password) <= 256
            or not password.isascii() or not password.isprintable() or not password.strip()):
        raise ValueError("Enter a valid WordPress username and application password.")
    return WordPressCredentials(username, password)


def load_inventory() -> dict:
    """Read the supervisor-selected bridge directly, without redirects or environment proxies."""
    base = os.environ.get("OMA_APP_MANAGER_URL", "")
    key_file = os.environ.get("OMA_APP_MANAGER_INVENTORY_KEY_FILE", "")
    try:
        parts = urlsplit(base)
        if (not key_file or parts.scheme not in ("http", "https") or not parts.hostname
                or parts.username is not None or parts.password is not None or parts.path not in ("", "/")
                or parts.query or parts.fragment):
            raise ValueError
        if parts.scheme == "http" and parts.hostname not in ("127.0.0.1", "::1", "localhost"):
            raise ValueError
        with Path(key_file).open("rb") as stream:
            key = stream.read(257).decode("ascii").strip()
        if not re.fullmatch(r"[a-f0-9]{64}", key):
            raise ValueError
        connect = http.client.HTTPSConnection if parts.scheme == "https" else http.client.HTTPConnection
        client = connect(parts.hostname, parts.port, timeout=4)
        try:
            client.request("GET", "/apps", headers={"Authorization": f"Bearer {key}", "Accept": "application/json"})
            response = client.getresponse()
            if response.status != 200:
                raise ValueError
            payload = response.read(_MAX_INVENTORY + 1)
        finally:
            client.close()
        if len(payload) > _MAX_INVENTORY:
            raise ValueError
        result = json.loads(payload)
        return _validate_inventory(result)
    except (OSError, ValueError, http.client.HTTPException, RecursionError):
        raise ConnectionError("Could not read the host app inventory.") from None


def _validate_inventory(inventory: object) -> dict:
    if not isinstance(inventory, dict) or type(inventory.get("initialized")) is not bool:
        raise ValueError
    if not inventory["initialized"]:
        return {"initialized": False, "instance_id": None, "apps": []}
    if not matches(INSTANCE, inventory.get("instance_id")) or not isinstance(inventory.get("apps"), list):
        raise ValueError
    ids, deployments = set(), set()
    for app in inventory["apps"]:
        if (not isinstance(app, dict) or not matches(IDENTIFIER, app.get("app_id")) or app["app_id"] in ids
                or type(app.get("installable")) is not bool or "deployment" not in app):
            raise ValueError
        ids.add(app["app_id"])
        deployment = app.get("deployment")
        if deployment is not None:
            deployment_id = deployment.get("deployment_id") if isinstance(deployment, dict) else None
            if not matches(DEPLOYMENT, deployment_id) or deployment_id in deployments:
                raise ValueError
            deployments.add(deployment_id)
    return inventory


def _loopback_host(host: str) -> bool:
    return host == "localhost" or host.endswith(".localhost")


def site_url(value: object) -> str | None:
    """Site origins/paths come solely from inventory, never the connection request."""
    if not isinstance(value, str) or len(value) > 2048 or not value.isascii() or re.search(r"[\x00-\x20\\?#]", value):
        return None
    try:
        parsed = urlsplit(value)
        _ = parsed.port
        if (parsed.scheme not in ("http", "https") or not parsed.hostname
                or not re.fullmatch(r"[a-z0-9.:-]+", parsed.hostname)
                or (parsed.scheme == "http" and not _loopback_host(parsed.hostname))
                or parsed.username is not None or parsed.password is not None
                or not re.fullmatch(r"(?:/[A-Za-z0-9._~-]+)*/?", parsed.path)
                or any(part in ("..", ".") for part in parsed.path.split("/"))):
            return None
    except ValueError:
        return None
    return value.rstrip("/")


def wordpress_request_target(url: str, route: str) -> tuple[str, dict, dict]:
    """Return (URL, query, headers); only a pinned loopback socket may carry cleartext auth."""
    checked = site_url(url)
    if not checked or not re.fullmatch(r"/wp/v2/(?:users/me|posts(?:/[1-9][0-9]*)?)", route):
        raise ValueError("WordPress requires an HTTPS site or a loopback development route.")
    parsed = urlsplit(checked)
    if parsed.scheme == "http":
        target = parsed._replace(netloc=f"127.0.0.1:{parsed.port or 80}").geturl()
        headers = {"Host": parsed.netloc}
    else:
        target, headers = checked, {}
    return target + "/", {"rest_route": route}, headers


def deployment_row(instance_id: str, app: Mapping) -> dict | None:
    deployment = app.get("deployment")
    if not isinstance(deployment, Mapping):
        return None
    state = deployment.get("state")
    state = {"healthy": "running", "degraded": "unhealthy", "failed": "unhealthy", "needs_human": "needs-setup"}.get(
        state if isinstance(state, str) else "", state
    )
    if state not in ("running", "stopped", "starting", "unhealthy", "unavailable", "needs-setup"):
        state = "unavailable"
    name = deployment.get("deployment_name")
    if not isinstance(name, str) or not name.isprintable() or not 1 <= len(name) <= 120:
        name = app["app_id"]
    return {"instance_id": instance_id, "app_id": app["app_id"], "deployment_id": deployment["deployment_id"],
            "deployment_name": name, "state": state, "url": site_url(deployment.get("url"))}


def local_status(home, key, catalog, binding, inventory):
    if not catalog.get("local") or key not in CONNECTORS:
        return "unsupported", []
    if inventory is None:
        return "unavailable", []
    if not inventory["initialized"]:
        return "uninitialized", []
    app = next((item for item in inventory["apps"] if item["app_id"] == key), None)
    row = deployment_row(inventory["instance_id"], app) if app else None
    rows = [row] if row else []
    local = binding and binding["source"] == "oma-managed"
    if local and (not row or any(row[field] != binding[field] for field in ("instance_id", "app_id", "deployment_id"))):
        return "replaced", rows
    if not row:
        return ("missing" if app and app.get("installable") is True else "unsupported"), rows
    if row["state"] != "running":
        return row["state"], rows
    if not row["url"]:
        return "unhealthy", rows
    if local:
        try:
            stored_credentials(home, binding, row["url"])
        except ConnectionError:
            return "needs-setup", rows
        return "connected", rows
    return "running", rows


def _wordpress_target(binding: Mapping) -> tuple[dict, dict]:
    checked = parse_binding(binding)
    if not checked or checked["source"] != "oma-managed" or checked["app_id"] != "wordpress":
        raise ValueError("Select an OMA-managed WordPress deployment.")
    inventory = load_inventory()
    if not inventory["initialized"]:
        raise ConnectionError("Set up the host app manager before connecting WordPress.")
    app = next((item for item in inventory["apps"] if item["app_id"] == checked["app_id"]), None)
    row = deployment_row(inventory["instance_id"], app) if app else None
    if not row or any(row[field] != checked[field] for field in ("instance_id", "app_id", "deployment_id")):
        raise ConnectionError("The selected WordPress deployment was removed or replaced. Choose its replacement explicitly.")
    if row["state"] != "running" or not row["url"]:
        raise ConnectionError("The selected WordPress deployment must be running with a reachable site URL.")
    return checked, row


def _private_path(home: Path, binding: Mapping) -> Path:
    configured = os.environ.get("OMA_CONNECTOR_PRIVATE_DIR", "")
    try:
        directory = Path(configured)
        if not configured or not directory.is_absolute() or directory.is_symlink():
            raise ValueError
        resolved = directory.resolve(strict=True)
        info = resolved.stat()
        if (resolved.is_relative_to(home.resolve()) or not stat.S_ISDIR(info.st_mode)
                or info.st_uid != os.geteuid() or info.st_mode & 0o077):
            raise ValueError
    except (OSError, ValueError, RuntimeError):
        raise ConnectionError("The trusted workspace has no protected WordPress credential directory.") from None
    identity = [binding[key] for key in ("instance_id", "app_id", "deployment_id")]
    return resolved / (sha256(json.dumps(identity).encode()).hexdigest() + ".json")


def _read_private(path: Path) -> str | None:
    try:
        with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_mode & 0o077 or info.st_uid != os.geteuid():
                raise ValueError
            data = stream.read(_MAX_CREDENTIAL + 1)
            if len(data) > _MAX_CREDENTIAL:
                raise ValueError
            return data.decode("utf-8")
    except FileNotFoundError:
        return None
    except (OSError, ValueError):
        raise ConnectionError("The WordPress credential store is not readable by the trusted workspace.") from None


def stored_credentials(home: Path, binding: Mapping, url: str) -> WordPressCredentials:
    try:
        raw = _read_private(_private_path(home, binding))
        data = json.loads(raw) if raw is not None else None
        if not isinstance(data, dict) or data.pop("url", None) != url:
            raise ValueError
        return parse_wordpress_credentials(data)
    except ValueError:
        raise ConnectionError("Reconnect WordPress with its dedicated application password for this site URL.") from None


def probe_wordpress(url: str, username: str, application_password: str) -> None:
    """Verify authentication and publish capability without creating a post."""
    import httpx

    try:
        target, query, headers = wordpress_request_target(url, "/wp/v2/users/me")
        with httpx.Client(timeout=5, trust_env=False, follow_redirects=False) as client:
            with client.stream("GET", target, params={**query, "context": "edit", "_fields": "capabilities"},
                               auth=(username, application_password), headers={**headers, "Accept-Encoding": "identity"}) as result:
                if result.status_code != 200 or result.headers.get("Content-Encoding", "identity") != "identity":
                    raise ValueError
                payload = bytearray()
                for chunk in result.iter_raw():
                    payload.extend(chunk)
                    if len(payload) > 32_768:
                        raise ValueError
        caps = json.loads(payload).get("capabilities")
        if not isinstance(caps, dict) or caps.get("edit_posts") is not True or caps.get("publish_posts") is not True:
            raise ValueError
    except (httpx.HTTPError, ValueError, AttributeError, RecursionError):
        raise ConnectionError("WordPress did not verify the application password and publishing capability.") from None


def preflight_wordpress(home: Path, binding: Mapping, credentials: WordPressCredentials | None) -> str:
    checked, target = _wordpress_target(binding)
    _private_path(home, checked)
    url = target["url"]
    credentials = credentials or stored_credentials(home, checked, url)
    probe_wordpress(url, credentials.username, credentials.application_password)
    return url


def save_credentials(home: Path, binding: Mapping, url: str, credentials: WordPressCredentials):
    """Atomically replace one deployment credential; return rollback for a failed record write."""
    path = _private_path(home, binding)
    previous = _read_private(path)
    atomic_write_text(path, json.dumps({"url": url, "username": credentials.username,
                                      "application_password": credentials.application_password}), create_mode=0o600)

    def rollback():
        if previous is None:
            path.unlink(missing_ok=True)
        else:
            atomic_write_text(path, previous, create_mode=0o600)

    return rollback


def resolve_wordpress(home: Path, binding: Mapping) -> dict:
    """Resolve a previously pinned binding inside workspace, never from an agent CLI or HTTP response."""
    checked, target = _wordpress_target(binding)
    credentials = stored_credentials(home, checked, target["url"])
    return {"deployment_name": target["deployment_name"], "url": target["url"],
            "username": credentials.username, "application_password": credentials.application_password}
