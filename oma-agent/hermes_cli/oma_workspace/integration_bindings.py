"""Trusted workspace-only inventory access and managed connector credentials."""

from collections.abc import Callable, Mapping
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
_IDENTITY = ("instance_id", "app_id", "deployment_id")
_BRIDGE_LOOPBACK = {"127.0.0.1", "::1", "localhost"}
# The trusted host issues every Listmonk 6.2.0 permission. Earlier releases issued only campaigns:get_all.
LISTMONK_SCOPES = frozenset({
    "lists:get_all", "lists:manage_all",
    "subscribers:get", "subscribers:get_all", "subscribers:manage", "subscribers:import", "subscribers:sql_query", "tx:send",
    "campaigns:get", "campaigns:get_all", "campaigns:get_analytics", "campaigns:manage", "campaigns:manage_all", "campaigns:send",
    "bounces:get", "bounces:manage", "webhooks:post_bounce",
    "media:get", "media:manage",
    "templates:get", "templates:manage",
    "users:get", "users:manage", "roles:get", "roles:manage",
    "settings:get", "settings:manage", "settings:maintain",
})
_LISTMONK_LEGACY_SCOPES = frozenset({"campaigns:get_all"})


@dataclass(frozen=True)
class WordPressCredentials:
    username: str = field(repr=False)
    application_password: str = field(repr=False)


@dataclass(frozen=True)
class ListmonkCredentials:
    username: str = field(repr=False)
    api_token: str = field(repr=False)


@dataclass(frozen=True)
class GhostCredentials:
    admin_api_key: str = field(repr=False)


@dataclass(frozen=True)
class ShlinkCredentials:
    api_key: str = field(repr=False)


ManagedCredentials = WordPressCredentials | ListmonkCredentials | GhostCredentials | ShlinkCredentials


class AppSetupRequired(ConnectionError):
    """The installed app requires an owner action before issuing credentials."""


class WordPressCredentialRejected(ConnectionError):
    """WordPress explicitly rejected the supplied authentication, not the request transport."""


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


def _parse_listmonk_credentials(value: dict) -> ListmonkCredentials:
    if (value.keys() != {"username", "api_token"} or not isinstance(value["username"], str)
            or not isinstance(value["api_token"], str)
            or not re.fullmatch(r"oma_connect_[a-f0-9]{32}", value["username"])
            or not re.fullmatch(r"[A-Za-z0-9]{48}", value["api_token"])):
        raise ValueError("The managed Listmonk credential was invalid.")
    return ListmonkCredentials(value["username"], value["api_token"])


def valid_ghost_admin_key(value: object) -> bool:
    return isinstance(value, str) and bool(re.fullmatch(r"[a-f0-9]{24}:[a-f0-9]{64}", value))


def _parse_ghost_credentials(value: dict) -> GhostCredentials:
    if value.keys() != {"admin_api_key"} or not valid_ghost_admin_key(value["admin_api_key"]):
        raise ValueError("The managed Ghost credential was invalid.")
    return GhostCredentials(value["admin_api_key"])


def _parse_shlink_credentials(value: dict) -> ShlinkCredentials:
    if value.keys() != {"api_key"} or not isinstance(value["api_key"], str) or not re.fullmatch(r"[A-Za-z0-9_-]{64}", value["api_key"]):
        raise ValueError("The managed Shlink credential was invalid.")
    return ShlinkCredentials(value["api_key"])


def _bridge_json(method: str, route: str, key_env: str, *, limit: int, timeout: int, body: bytes | None = None,
                 provision: bool = False, accept: tuple[int, ...] = (200,)) -> object:
    """Call the supervisor-selected bridge directly, without redirects or environment proxies."""
    parts = urlsplit(os.environ.get("OMA_APP_MANAGER_URL", ""))
    key_file = os.environ.get(key_env, "")
    if (not key_file or parts.scheme not in ("http", "https") or not parts.hostname
            or parts.username is not None or parts.password is not None or parts.path not in ("", "/")
            or parts.query or parts.fragment):
        raise ValueError
    if (provision or parts.scheme == "http") and parts.hostname not in _BRIDGE_LOOPBACK:
        raise ValueError
    if provision:
        key_path = Path(key_file)
        if not key_path.is_absolute():
            raise ValueError
        key = (_read_private(key_path, provision_input=key_file == "/proc/self/fd/0") or "").strip()
    else:
        with Path(key_file).open("rb") as stream:
            key = stream.read(257).decode("ascii").strip()
    if not re.fullmatch(r"[a-f0-9]{64}", key):
        raise ValueError
    connect = http.client.HTTPSConnection if parts.scheme == "https" else http.client.HTTPConnection
    host = "127.0.0.1" if provision and parts.hostname == "localhost" and parts.scheme == "http" else parts.hostname
    client = connect(host, parts.port, timeout=timeout)
    headers = {"Authorization": f"Bearer {key}", "Accept": "application/json"}
    if body is not None:
        headers["Content-Type"] = "application/json"
    try:
        client.request(method, route, body=body, headers=headers)
        response = client.getresponse()
        if provision and response.status == 422 and 422 not in accept:
            raise AppSetupRequired("Open the app and complete owner setup before retrying Connect.")
        if response.status not in accept:
            raise ValueError
        payload = response.read(limit + 1)
    finally:
        client.close()
    if len(payload) > limit:
        raise ValueError
    return json.loads(payload)


def load_inventory() -> dict:
    try:
        result = _bridge_json("GET", "/apps", "OMA_APP_MANAGER_INVENTORY_KEY_FILE", limit=_MAX_INVENTORY, timeout=4)
        return _validate_inventory(result)
    except (OSError, ValueError, http.client.HTTPException, RecursionError):
        raise ConnectionError("Could not read the host app inventory.") from None


def _provision_app_credentials(binding: Mapping) -> dict:
    result = _bridge_json("POST", "/apps/credentials", "OMA_APP_MANAGER_PROVISION_KEY_FILE",
                          limit=_MAX_CREDENTIAL, timeout=70 if binding["app_id"] == "listmonk" else 30, provision=True,
                          body=json.dumps({key: binding[key] for key in _IDENTITY}).encode())
    if not isinstance(result, dict):
        raise ValueError
    return result


def app_config(binding: Mapping, agent: str, values: Mapping | None = None) -> dict:
    """Read, or change for a campaign agent, the operator settings of the binding's pinned deployment.

    The host's configure hook applies and verifies a change; password values never come back.
    A host refusal returns {"error": message}.
    """
    checked, _ = _managed_target(binding, binding.get("app_id", ""), binding.get("app_id", "app"))
    route = f"/apps/{checked['app_id']}/config"
    accept = (200, 400, 404, 409, 422, 429)
    if values is None:
        result = _bridge_json("GET", route, "OMA_APP_MANAGER_PROVISION_KEY_FILE", limit=64 * 1024, timeout=10,
                              provision=True, accept=accept)
    else:
        body = json.dumps({"deployment_id": checked["deployment_id"], "values": dict(values), "by": f"agent:{agent}"})
        result = _bridge_json("POST", route, "OMA_APP_MANAGER_PROVISION_KEY_FILE", limit=64 * 1024, timeout=160,
                              provision=True, accept=accept, body=body.encode())
    if not isinstance(result, dict):
        raise ValueError
    if "error" not in result and result.get("deployment_id") != checked["deployment_id"]:
        return {"error": "The app deployment changed. Reconnect it in Campaign → Tools."}
    return result


def _provision_wordpress(binding: Mapping) -> WordPressCredentials:
    try:
        result = _provision_app_credentials(binding)
        result.pop("credential_id", None)
        return parse_wordpress_credentials(result)
    except (OSError, ValueError, http.client.HTTPException, RecursionError):
        raise ConnectionError("The trusted host could not provision a WordPress credential. Check the app and retry Connect.") from None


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


# Apps served on a private route: Traefik's loopback entrypoint, addressed as http://127.0.0.1:<port>/<app>.
PRIVATE_ROUTE_APPS = frozenset({"openscreen"})


def site_url(value: object, *, private_route: bool = False) -> str | None:
    """Site origins/paths come solely from inventory, never the connection request.

    Only a private-route app's own URL may be cleartext to the literal 127.0.0.1; every other app
    keeps the localhost-name rule its credentials were pinned to.
    """
    if not isinstance(value, str) or len(value) > 2048 or not value.isascii() or re.search(r"[\x00-\x20\\?#]", value):
        return None
    try:
        parsed = urlsplit(value)
        _ = parsed.port
        if (parsed.scheme not in ("http", "https") or not parsed.hostname
                or not re.fullmatch(r"[a-z0-9.:-]+", parsed.hostname)
                or (parsed.scheme == "http" and not _loopback_host(parsed.hostname)
                    and not (private_route and parsed.hostname == "127.0.0.1"))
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
    return {"instance_id": instance_id, "app_id": app["app_id"], "deployment_id": deployment["deployment_id"],
            "state": state, "url": site_url(deployment.get("url"), private_route=app["app_id"] in PRIVATE_ROUTE_APPS)}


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
    if local and (not row or any(row[field] != binding[field] for field in _IDENTITY)):
        return "replaced", rows
    if not row:
        return ("missing" if app and app.get("installable") is True else "unsupported"), rows
    if row["state"] != "running":
        return row["state"], rows
    if not row["url"]:
        return "unhealthy", rows
    if local:
        try:
            if key in {"umami", "openscreen"}:
                from .managed_mcp import upstream

                ready = upstream(home, binding)
            else:
                ready = _read_credential_for_app(home, binding, row["url"])
            if ready is None:
                return "needs-setup", rows
        except ConnectionError:
            return "needs-setup", rows
        return "connected", rows
    return "running", rows


def _managed_target(binding: Mapping, app_id: str, app_name: str) -> tuple[dict, dict]:
    checked = parse_binding(binding)
    if not checked or checked["source"] != "oma-managed" or checked["app_id"] != app_id:
        raise ValueError(f"Select the OMA-managed {app_name} app.")
    inventory = load_inventory()
    if not inventory["initialized"]:
        raise ConnectionError(f"Set up the host app manager before connecting {app_name}.")
    app = next((item for item in inventory["apps"] if item["app_id"] == checked["app_id"]), None)
    row = deployment_row(inventory["instance_id"], app) if app else None
    if not row or any(row[field] != checked[field] for field in _IDENTITY):
        raise ConnectionError(f"The selected {app_name} deployment was removed or replaced. Choose its replacement explicitly.")
    if row["state"] != "running" or not row["url"]:
        raise ConnectionError(f"The selected {app_name} deployment must be running with a reachable site URL.")
    return checked, row


def _wordpress_target(binding: Mapping) -> tuple[dict, dict]:
    return _managed_target(binding, "wordpress", "WordPress")


def private_directory(home: Path) -> Path:
    directory = Path(os.environ.get("OMA_CONNECTOR_PRIVATE_DIR", ""))
    try:
        if not directory.is_absolute() or directory.is_symlink():
            raise ValueError
        directory = directory.resolve(strict=True)
        info = directory.stat()
        if (directory.is_relative_to(home.resolve()) or not stat.S_ISDIR(info.st_mode)
                or info.st_uid != os.geteuid() or info.st_mode & 0o077):
            raise ValueError
    except (OSError, ValueError, RuntimeError):
        raise ConnectionError("The workspace has no protected publication directory.") from None
    return directory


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
        raise ConnectionError("The trusted workspace has no protected app credential directory.") from None
    identity = [binding[key] for key in _IDENTITY]
    return resolved / (sha256(json.dumps(identity).encode()).hexdigest() + ".json")


def _read_private(path: Path, *, provision_input: bool = False, limit: int = _MAX_CREDENTIAL) -> str | None:
    try:
        # A native Workspace inherits the masked key as stdin. Read the descriptor itself,
        # without following a procfs link or changing the offset across requests.
        fd = os.dup(0) if provision_input else os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_mode & 0o077 or info.st_uid != os.geteuid():
                raise ValueError
            data = os.pread(fd, limit + 1, 0) if provision_input else stream.read(limit + 1)
            if len(data) > limit:
                raise ValueError
            return data.decode("utf-8")
    except FileNotFoundError:
        return None
    except (OSError, ValueError):
        raise ConnectionError("The app credential store is not readable by the trusted workspace.") from None


def _stored_payload(path: Path, url: str) -> dict | None:
    raw = _read_private(path)
    if raw is None:
        return None
    try:
        data = json.loads(raw)
        if not isinstance(data, dict) or data.pop("url", None) != url:
            raise ValueError
        return data
    except (ValueError, RecursionError):
        raise ConnectionError("The saved app credential is invalid or belongs to a different site URL.") from None


def _stored_credentials(path: Path, url: str) -> WordPressCredentials | None:
    payload = _stored_payload(path, url)
    try:
        return parse_wordpress_credentials(payload) if payload is not None else None
    except ValueError:
        raise ConnectionError("The saved WordPress credential is invalid.") from None


def _read_credential_for_app(home: Path, binding: Mapping, url: str) -> ManagedCredentials | None:
    path = _private_path(home, binding)
    if binding["app_id"] == "wordpress":
        return _stored_credentials(path, url)
    payload = _stored_payload(path, url)
    if binding["app_id"] == "ghost":
        return _stored_ghost_credentials(payload)
    if binding["app_id"] == "shlink":
        try:
            return _parse_shlink_credentials(payload) if payload is not None else None
        except ValueError:
            raise ConnectionError("The saved Shlink credential is invalid.") from None
    try:
        return _parse_listmonk_credentials(payload) if payload is not None else None
    except ValueError:
        raise ConnectionError("The saved Listmonk credential is invalid.") from None


def _stored_ghost_credentials(payload: dict | None) -> GhostCredentials | None:
    try:
        return _parse_ghost_credentials(payload) if payload is not None else None
    except ValueError:
        raise ConnectionError("The saved Ghost credential is invalid.") from None


def stored_credentials(home: Path, binding: Mapping, url: str) -> WordPressCredentials:
    credentials = _stored_credentials(_private_path(home, binding), url)
    if credentials is None:
        raise ConnectionError("Connect WordPress in Campaign Tools before publishing.")
    return credentials


def probe_wordpress(url: str, username: str, application_password: str) -> None:
    """Verify authentication and publish capability without creating a post."""
    import httpx

    try:
        target, query, headers = wordpress_request_target(url, "/wp/v2/users/me")
        with httpx.Client(timeout=5, trust_env=False, follow_redirects=False) as client:
            with client.stream("GET", target, params={**query, "context": "edit", "_fields": "capabilities"},
                               auth=(username, application_password), headers={**headers, "Accept-Encoding": "identity"}) as result:
                status = result.status_code
                if status not in (200, 401) or result.headers.get("Content-Encoding", "identity") != "identity":
                    raise ValueError
                payload = bytearray()
                for chunk in result.iter_raw():
                    payload.extend(chunk)
                    if len(payload) > 32_768:
                        raise ValueError
        data = json.loads(payload)
        if status == 401 and data.get("code") in ("incorrect_password", "invalid_username", "invalid_email"):
            raise WordPressCredentialRejected("WordPress rejected the saved application credential.")
        caps = data.get("capabilities") if status == 200 else None
        if not isinstance(caps, dict) or caps.get("edit_posts") is not True or caps.get("publish_posts") is not True:
            raise ValueError
    except (httpx.HTTPError, ValueError, AttributeError, RecursionError):
        raise ConnectionError("WordPress did not verify the application password and publishing capability.") from None


def _recheck_wordpress_target(binding: Mapping, url: str) -> None:
    _, target = _wordpress_target(binding)
    if target["url"] != url:
        raise ConnectionError("The WordPress site URL changed during Connect. Reload its tools and retry.")


def preflight_wordpress(home: Path, binding: Mapping, check_current: Callable[[], None]) -> tuple[str, WordPressCredentials | None]:
    """Only explicit Workspace Connect calls this path; read-only resolution never issues credentials."""
    checked, target = _wordpress_target(binding)
    path = _private_path(home, checked)
    url = target["url"]
    credentials = _stored_credentials(path, url)
    if credentials is not None:
        try:
            probe_wordpress(url, credentials.username, credentials.application_password)
        except WordPressCredentialRejected:
            _recheck_wordpress_target(checked, url)
        else:
            _recheck_wordpress_target(checked, url)
            return url, None  # Legacy credentials remain byte-for-byte unchanged.
    check_current()
    credentials = _provision_wordpress(checked)
    _recheck_wordpress_target(checked, url)
    probe_wordpress(url, credentials.username, credentials.application_password)
    _recheck_wordpress_target(checked, url)
    return url, credentials


def preflight_ghost(home: Path, binding: Mapping, check_current: Callable[[], None]) -> tuple[str, GhostCredentials | None]:
    from .ghost_connector import GhostCredentialRejected, GhostPosts

    checked, target = _managed_target(binding, "ghost", "Ghost")
    url = target["url"]

    def recheck():
        if _managed_target(checked, "ghost", "Ghost")[1]["url"] != url:
            raise ConnectionError("The Ghost site URL changed during Connect. Reload its tools and retry.")

    credentials = _read_credential_for_app(home, checked, url)
    if credentials is not None:
        try:
            with GhostPosts(url, credentials.admin_api_key) as posts:
                posts.probe()
        except GhostCredentialRejected:
            recheck()
        else:
            recheck()
            return url, None
    check_current()
    try:
        credentials = _parse_ghost_credentials(_provision_app_credentials(checked))
    except AppSetupRequired:
        raise ConnectionError("Open Ghost Admin and complete owner setup before retrying Connect.") from None
    except (OSError, ValueError, http.client.HTTPException, RecursionError):
        raise ConnectionError("The trusted host could not provision a Ghost credential. Check the app and retry Connect.") from None
    recheck()
    with GhostPosts(url, credentials.admin_api_key) as posts:
        posts.probe()
    recheck()
    return url, credentials


def _probe_listmonk(url: str, credential: ListmonkCredentials) -> bool:
    """Verify the dedicated API role without sending or editing; False asks the host to reissue or upgrade it."""
    import httpx

    parsed = urlsplit(url)
    headers = {"Accept-Encoding": "identity"}
    if parsed.scheme == "http":
        headers["Host"] = parsed.netloc
        url = parsed._replace(netloc=f"127.0.0.1:{parsed.port or 80}").geturl()

    def fetch(client, route):
        with client.stream("GET", url + route) as response:
            if response.status_code not in (200, 403) or response.headers.get("Content-Encoding", "identity") != "identity":
                raise ValueError
            payload = bytearray()
            for chunk in response.iter_raw():
                payload.extend(chunk)
                if len(payload) > 32_768:
                    raise ValueError
            return response.status_code, json.loads(payload)

    try:
        with httpx.Client(timeout=5, trust_env=False, follow_redirects=False, headers=headers,
                          auth=(credential.username, credential.api_token)) as client:
            status, body = fetch(client, "/api/profile")
            if status == 403 and body.get("message") == "invalid API credentials":
                return False
            user = body.get("data") if status == 200 else None
            permissions = (user.get("user_role") or {}).get("permissions") if isinstance(user, dict) else None
            if (not isinstance(user, dict) or user.get("username") != credential.username or user.get("type") != "api"
                    or user.get("status") != "enabled" or user.get("list_role") is not None
                    or not isinstance(permissions, list) or not all(isinstance(item, str) for item in permissions)
                    or len(permissions) != len(set(permissions))):
                raise ValueError
            if set(permissions) == _LISTMONK_LEGACY_SCOPES:
                return False  # The host upgrades this exact read-only role in place.
            if set(permissions) != LISTMONK_SCOPES:
                raise ValueError
            status, body = fetch(client, "/api/campaigns?per_page=1&no_body=true")
            rows = (body.get("data") or {}).get("results") if status == 200 else None
            if not isinstance(rows, list) or len(rows) > 1 or any(not isinstance(row, dict) or row.get("body") for row in rows):
                raise ValueError
    except (httpx.HTTPError, ValueError, AttributeError, RecursionError):
        raise ConnectionError("Listmonk did not verify the OMA newsletter role. Open Listmonk and check its connection.") from None
    return True


def preflight_listmonk(home: Path, binding: Mapping, check_current: Callable[[], None]) -> tuple[str, ListmonkCredentials | None]:
    checked, target = _managed_target(binding, "listmonk", "Listmonk")
    url = target["url"]
    previous = _read_credential_for_app(home, checked, url)
    if isinstance(previous, ListmonkCredentials) and _probe_listmonk(url, previous):
        fresh = None
    else:
        check_current()
        try:
            fresh = _parse_listmonk_credentials(_provision_app_credentials(checked))
        except AppSetupRequired:
            raise ConnectionError("Open Listmonk Admin and complete owner setup, then retry Connect.") from None
        except (OSError, ValueError, http.client.HTTPException, RecursionError):
            raise ConnectionError("The trusted host could not provision Listmonk access. Check the app and retry Connect.") from None
        if _managed_target(checked, "listmonk", "Listmonk")[1]["url"] != url or not _probe_listmonk(url, fresh):
            raise ConnectionError("Listmonk or its credential changed during Connect. Refresh and retry.")
    if _managed_target(checked, "listmonk", "Listmonk")[1]["url"] != url:
        raise ConnectionError("The Listmonk site URL changed during Connect. Refresh and retry.")
    return url, fresh


def _probe_shlink(url: str, credentials: ShlinkCredentials) -> bool:
    """Read one short URL page with the key: True when Shlink accepts it, False when it refuses the key."""
    import httpx

    from .app_api import _target

    target, params, headers = _target("shlink", url, "/rest/v3/short-urls", {"itemsPerPage": 1})
    try:
        with httpx.Client(timeout=15, trust_env=False, follow_redirects=False) as client:
            response = client.get(target, params=params, headers={**headers, "X-Api-Key": credentials.api_key,
                                                                    "Accept": "application/json"})
    except httpx.HTTPError:
        raise ConnectionError("Shlink did not respond. Check the app and retry Connect.") from None
    if response.status_code in (401, 403):
        return False
    if response.status_code != 200:
        raise ConnectionError(f"Shlink answered {response.status_code} while checking its API key. Check the app and retry Connect.")
    return True


def preflight_shlink(home: Path, binding: Mapping, check_current: Callable[[], None]) -> tuple[str, ShlinkCredentials | None]:
    checked, target = _managed_target(binding, "shlink", "Shlink")
    url = target["url"]

    def recheck():
        if _managed_target(checked, "shlink", "Shlink")[1]["url"] != url:
            raise ConnectionError("The Shlink URL changed during Connect. Reload its tools and retry.")

    previous = _read_credential_for_app(home, checked, url)
    if isinstance(previous, ShlinkCredentials) and _probe_shlink(url, previous):
        recheck()
        return url, None
    check_current()
    try:
        fresh = _parse_shlink_credentials(_provision_app_credentials(checked))
    except (OSError, ValueError, http.client.HTTPException, RecursionError):
        raise ConnectionError("The trusted host could not provide the Shlink API key. Check the app and retry Connect.") from None
    recheck()
    if not _probe_shlink(url, fresh):
        raise ConnectionError("Shlink refused its generated API key. If it was rotated, update SHLINK_API_KEY on the host.")
    recheck()
    return url, fresh


def resolve_shlink(home: Path, binding: Mapping) -> dict:
    checked, target = _managed_target(binding, "shlink", "Shlink")
    credentials = _read_credential_for_app(home, checked, target["url"])
    if not isinstance(credentials, ShlinkCredentials):
        raise ConnectionError("Connect Shlink in Campaign Tools before creating short links.")
    return {"url": target["url"], "api_key": credentials.api_key}


_OPENSCREEN_AUTH = re.compile(r"Bearer [A-Za-z0-9_-]{64}")


def preflight_openscreen(home: Path, binding: Mapping, check_current: Callable[[], None]) -> tuple[str, None]:
    """Register the OMA-owned OpenScreen deployment's private MCP endpoint, then prove it lists tools.

    The trusted host issues the endpoint and bearer for exactly this deployment; nothing comes from
    the request. The endpoint must be the deployment's own private route on loopback.
    """
    from .managed_mcp import configured, register_upstream
    from .managed_mcp_protocol import probe

    checked, target = _managed_target(binding, "openscreen", "OpenScreen")
    if not configured(home):
        raise ConnectionError("The trusted workspace has no protected directory for managed MCP endpoints.")
    url = target["url"]
    if urlsplit(url).hostname != "127.0.0.1":
        raise ConnectionError("OpenScreen must be served on its private loopback route. Update the app and retry.")
    check_current()
    try:
        issued = _provision_app_credentials(checked)
        if (issued.keys() != {"url", "authorization"} or issued["url"] != url + "/mcp"
                or not isinstance(issued["authorization"], str) or not _OPENSCREEN_AUTH.fullmatch(issued["authorization"])):
            raise ValueError
    except (OSError, ValueError, http.client.HTTPException, RecursionError):
        raise ConnectionError("The trusted host could not provide OpenScreen access. Check that the app is healthy and retry Connect.") from None
    endpoint = register_upstream(home, dict(checked), issued["url"], issued["authorization"])
    probe(endpoint)
    if _managed_target(checked, "openscreen", "OpenScreen")[1]["url"] != url:
        raise ConnectionError("OpenScreen changed during Connect. Refresh and retry.")
    return url, None


def save_credentials(home: Path, binding: Mapping, url: str, credentials: ManagedCredentials):
    """Atomically replace one deployment credential; return rollback for a failed record write."""
    path = _private_path(home, binding)
    previous = _read_private(path)
    if isinstance(credentials, GhostCredentials):
        payload = {"admin_api_key": credentials.admin_api_key}
    elif isinstance(credentials, ShlinkCredentials):
        payload = {"api_key": credentials.api_key}
    elif isinstance(credentials, WordPressCredentials):
        payload = {"username": credentials.username, "application_password": credentials.application_password}
    else:
        payload = {"username": credentials.username, "api_token": credentials.api_token}
    atomic_write_text(path, json.dumps({"url": url, **payload}), mode=0o600)

    def rollback():
        if previous is None:
            path.unlink(missing_ok=True)
        else:
            atomic_write_text(path, previous, mode=0o600)

    return rollback


def resolve_wordpress(home: Path, binding: Mapping) -> dict:
    """Resolve a previously pinned binding inside workspace, never from an agent CLI or HTTP response."""
    checked, target = _wordpress_target(binding)
    credentials = stored_credentials(home, checked, target["url"])
    return {"url": target["url"],
            "username": credentials.username, "application_password": credentials.application_password}


def resolve_listmonk(home: Path, binding: Mapping) -> dict:
    checked, target = _managed_target(binding, "listmonk", "Listmonk")
    try:
        payload = _stored_payload(_private_path(home, checked), target["url"])
        credentials = _parse_listmonk_credentials(payload) if payload is not None else None
    except ValueError:
        raise ConnectionError("The saved Listmonk credential is invalid.") from None
    if credentials is None:
        raise ConnectionError("Connect Listmonk in Campaign Tools before sending newsletters.")
    return {"url": target["url"], "username": credentials.username, "api_token": credentials.api_token}


def resolve_ghost(home: Path, binding: Mapping) -> dict:
    checked, target = _managed_target(binding, "ghost", "Ghost")
    credentials = _stored_ghost_credentials(_stored_payload(_private_path(home, checked), target["url"]))
    if credentials is None:
        raise ConnectionError("Connect Ghost in Campaign Tools before publishing.")
    return {"url": target["url"], "admin_api_key": credentials.admin_api_key}
