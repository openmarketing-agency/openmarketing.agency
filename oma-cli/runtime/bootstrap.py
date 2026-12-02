from copy import deepcopy
from dataclasses import dataclass

from io import StringIO
import json
import os
from pathlib import Path
import re
from secrets import token_hex
import socket
import stat
import sys
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit


from dotenv.parser import parse_stream
from agent.skill_utils import parse_config_string_list
from hermes_cli.config import atomic_config_replace, require_readable_config_before_write
from hermes_cli.oma_workspace.paths import managed_path
from hermes_constants import PROFILE_ID_RE, named_profile_is_live


MAX_ENV_BYTES = 256 * 1024
MAX_TOKEN_BYTES = 4096
HEX_TOKEN = re.compile(r"[0-9a-f]{64}")
VISIBLE_TOKEN = re.compile(r"[\x21-\x7e]+")

CAMOFOX_VALUES = {"CAMOFOX_URL": None, "CAMOFOX_API_KEY": None}
CAMOFOX = "camofox"


class NativeCredentialError(Exception):
    """Exit status identifies an original without disclosing its contents or path."""

    def __init__(self, status):
        self.status = status


def atomic_write(path, data, mode=0o600):
    with TemporaryDirectory(dir=path.parent) as staging:
        temporary = Path(staging) / path.name
        temporary.write_bytes(data)
        temporary.chmod(mode)
        temporary.replace(path)


def read_private_text(path, limit):
    """Open every component without following links and never block on a FIFO."""
    if not path.is_absolute() or ".." in path.parts or not path.name:
        raise ValueError("Expected an absolute credential path")
    # Install parents can grant the agent traversal, but not directory listing.
    directory_flags = getattr(os, "O_PATH", os.O_RDONLY) | os.O_DIRECTORY | os.O_NOFOLLOW
    directory = os.open(path.anchor, directory_flags)
    try:
        for component in path.parts[1:-1]:
            child = os.open(component, directory_flags, dir_fd=directory)
            os.close(directory)
            directory = child
        fd = os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > limit:
                raise ValueError("Invalid credential file")
            data = stream.read(limit + 1)
    finally:
        os.close(directory)
    if len(data) > limit:
        raise ValueError("Credential file is too large")
    return data.decode("utf-8")


class NativeEnv:
    def __init__(self, path):
        self.path = path
        try:
            self.text = read_private_text(path, MAX_ENV_BYTES)
        except FileNotFoundError:
            self.text = ""
        self.bindings = list(parse_stream(StringIO(self.text)))
        if any(binding.error for binding in self.bindings) or "\0" in self.text:
            raise ValueError("Invalid environment file")
        self.values = {binding.key: binding.value for binding in self.bindings if binding.key is not None}

    def update(self, values):
        changed = {name: value for name, value in values.items()
                   if (name in self.values if value is None else self.values.get(name) != value)}
        if not changed:
            return
        text = "".join(binding.original.string for binding in self.bindings if binding.key not in changed)
        for name, value in changed.items():
            if value is not None:
                if text and not text.endswith("\n"):
                    text += "\n"
                escaped = value.replace("\\", "\\\\").replace("'", "\\'")
                text += f"{name}='{escaped}'\n"
        atomic_write(self.path, text.encode())


def camofox_profiles(root):
    profiles = managed_path(root, "profiles")
    yield "default", root
    maintenance = managed_path(profiles, "maintenance")
    if named_profile_is_live(maintenance):
        yield "maintenance", maintenance
    records = managed_path(root, "oma", "agents")
    if records.is_dir():
        for record in sorted(records.iterdir()):
            agent_id = record.name
            if "__" in agent_id and PROFILE_ID_RE.fullmatch(agent_id) and not record.is_symlink():
                profile = profiles / agent_id
                if not profile.is_symlink() and named_profile_is_live(profile):
                    if managed_path(record, "config.yaml").is_file():
                        yield agent_id, profile


def camofox_list(node, field, enabled, *, default=(), names=(CAMOFOX,)):
    current = node.get(field)
    if current is not None and not isinstance(current, list):
        raise ValueError("Invalid Camofox selection list")
    if enabled:
        selected = current if current is not None else list(default)
        if CAMOFOX not in selected:
            selected = [*selected, CAMOFOX]
        if selected != current:
            node[field] = selected
    elif current is not None and any(name in names for name in current):
        node[field] = [name for name in current if name not in names]


def camofox_configuration(config, enabled, *, fallback=None, plugin_names=(CAMOFOX,)):
    updated = deepcopy(config)
    agent = updated.setdefault("agent", {}) if enabled else updated.get("agent", {})
    if enabled and fallback is None:
        fallback = config.get("platform_toolsets", {}).get("api_server", ["hermes-api-server"])
    camofox_list(agent, "enabled_toolsets", enabled, default=fallback or ())
    plugins = updated.setdefault("plugins", {})
    camofox_list(plugins, "enabled", enabled, names=plugin_names)
    camofox_list(plugins, "disabled", not enabled, names=plugin_names)
    return updated


def camofox_install(profile):
    # Use the released Hermes catalog's own install, dependency and recall checks.
    from agent.runtime_scope import bind_profile_scope
    from hermes_cli.default_plugins import fetch_allowed
    from hermes_cli.plugin_catalog import load_catalog
    from hermes_cli.plugins_cmd_catalog import install_catalog_entry

    if not fetch_allowed(profile):
        raise ValueError("Camofox plugin installation is not allowed for this profile")
    entry = next(entry for entry in load_catalog() if entry.name == CAMOFOX and entry.tier == "official")
    with bind_profile_scope(profile, hydrate_secrets=False):
        install_catalog_entry(entry, force=False, assume_deps_consent=True)


@dataclass
class CamofoxProfile:
    profile: Path
    env: NativeEnv
    enabled: bool
    installed: bool
    configs: tuple


def plan_camofox_profile(root, agent_id, profile, url, previous):
    from hermes_cli.plugin_identity import installed_trees, plugin_identity
    from hermes_cli.plugins_cmd_catalog import refuse_if_installed_removed

    env = NativeEnv(profile / ".env")
    # A different endpoint belongs to the operator, not this stack's sidecar.
    if env.values.get("CAMOFOX_URL") not in (None, "", previous, url):
        return None
    path = managed_path(profile, "config.yaml")
    config = require_readable_config_before_write(path)
    saved_path = managed_path(root, "oma", "agents", agent_id, "config.yaml")
    saved = require_readable_config_before_write(saved_path) if saved_path.is_file() else None
    enabled = bool(url) and not any(CAMOFOX in parse_config_string_list(item.get("agent", {}).get("disabled_toolsets"))
                                    for item in (config, saved or {}))
    names = set(plugin_identity(CAMOFOX))
    installed = False
    for tree, identity in installed_trees(managed_path(profile, "plugins")).items():
        if names.intersection(identity):
            if enabled:
                refuse_if_installed_removed(CAMOFOX, tree)
            installed = True
            names.update(identity)
    next_config = camofox_configuration(config, enabled, plugin_names=names)
    configs = [(path, config, next_config)]
    if saved is not None:
        fallback = next_config.get("agent", {}).get("enabled_toolsets")
        configs.append((saved_path, saved, camofox_configuration(saved, enabled, fallback=fallback, plugin_names=names)))
    return CamofoxProfile(profile, env, enabled, installed, tuple(configs))


def configure_camofox(root, url=None, key=None):
    marker, previous = camofox_marker(root)
    profiles = list(camofox_profiles(root))
    if url and (not key or not any(agent_id == "maintenance" for agent_id, _ in profiles)):
        raise ValueError("Camofox requires an API key and an installed maintenance profile")
    def plan_profiles():
        return [plan for agent_id, profile in profiles
                if (plan := plan_camofox_profile(root, agent_id, profile, url, previous)) is not None]

    plans = plan_profiles()
    # Do not publish credentials or selections if a required plugin cannot be installed.
    missing = [plan.profile for plan in plans if plan.enabled and not plan.installed]
    if missing:
        for profile in missing:
            camofox_install(profile)
        # Downloads can take time; preserve edits to the profile or record made meanwhile.
        plans = plan_profiles()
        if any(plan.enabled and not plan.installed for plan in plans):
            raise ValueError("Some OMA agents are still missing the Camofox plugin")
    if url and previous != url:
        marker.parent.mkdir(mode=0o700, exist_ok=True)
        atomic_write(marker, (url + "\n").encode())
    for plan in plans:
        plan.env.update({"CAMOFOX_URL": url, "CAMOFOX_API_KEY": key} if plan.enabled else CAMOFOX_VALUES)
        for path, before, after in plan.configs:
            if before != after:
                atomic_config_replace(path, after)
    if not url:
        marker.unlink(missing_ok=True)


def camofox_marker(root):
    marker = managed_path(root, ".oma", "camofox-url")
    try:
        return marker, read_private_text(marker, MAX_TOKEN_BYTES).strip()
    except FileNotFoundError:
        return marker, None



def configure_native_camofox(root):
    url = os.environ.get("CAMOFOX_URL", "")
    if len(url) >= MAX_TOKEN_BYTES or not VISIBLE_TOKEN.fullmatch(url):
        return 2
    parsed = urlsplit(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.username is not None:
        return 2
    path = Path(os.environ.get("OMA_CAMOFOX_KEY_FILE", ""))
    key = native_file_token(path, VISIBLE_TOKEN, 16)
    configure_camofox(root, url, key)
    return 0


def configure_gateway(path):
    config = require_readable_config_before_write(path)
    previous = deepcopy(config)
    config.setdefault("model", {"provider": "openrouter", "default": "deepseek/deepseek-v4.1-flash"})
    config.setdefault("gateway", {})["multiplex_profiles"] = True
    selected = config.get("agent", {}).get("enabled_toolsets")
    if selected is None:
        selected = config.setdefault("platform_toolsets", {}).setdefault("api_server", ["hermes-api-server"])
    eager = config.get("tools", {}).get("tool_search", {}).get("eager_toolsets")
    for toolsets in (selected, eager):
        if isinstance(toolsets, list) and "clarify" not in toolsets:
            toolsets.append("clarify")
    if config != previous:
        atomic_config_replace(path, config)
    return config


def gateway_settings(host, port, key):
    return {
        "API_SERVER_ENABLED": "true",
        "API_SERVER_HOST": host,
        "API_SERVER_PORT": str(port),
        "API_SERVER_KEY": key,
    }


def absent_credential(status, provision_missing):
    """Require existing service credentials except during initial install."""
    if not provision_missing:
        raise NativeCredentialError(status)


def native_file_token(path, pattern, missing_status, provision_missing=False):
    try:
        value = read_private_text(path, MAX_TOKEN_BYTES).strip()
        if not pattern.fullmatch(value):
            raise ValueError("Invalid service token")
    except FileNotFoundError:
        absent_credential(missing_status, provision_missing)
        return None
    except (OSError, ValueError) as exc:
        raise NativeCredentialError(missing_status + 1) from exc
    return value


def native_originals(root, provision_missing=False):
    try:
        env = NativeEnv(root / ".env")
        key = env.values.get("API_SERVER_KEY")
        if "API_SERVER_KEY" in env.values and (
            not key or len(key) > MAX_TOKEN_BYTES or not VISIBLE_TOKEN.fullmatch(key)
        ):
            raise ValueError("Invalid gateway token")
    except (OSError, ValueError) as exc:
        raise NativeCredentialError(11) from exc
    if key is None:
        absent_credential(10, provision_missing)
    workspace = native_file_token(root / ".oma" / "workspace.key", HEX_TOKEN, 12, provision_missing)
    if workspace is not None and workspace == key:
        raise NativeCredentialError(13)
    dashboard = native_file_token(root / ".oma-dashboard-token", HEX_TOKEN, 14, provision_missing)
    return env, key, workspace, dashboard


def bootstrap_native(root, host, port, provision_missing):
    env, key, workspace, dashboard = native_originals(root, provision_missing)
    configure_gateway(managed_path(root, "config.yaml"))
    seed_dir = managed_path(root, ".oma")
    seed_dir.mkdir(mode=0o700, exist_ok=True)
    env.update(gateway_settings(host, port, key if key is not None else token_hex(32)))
    if workspace is None:
        atomic_write(seed_dir / "workspace.key", token_hex(32).encode())
    if dashboard is None:
        atomic_write(root / ".oma-dashboard-token", (token_hex(32) + "\n").encode())
    # Clients can outlive a gateway shutdown. Only the OMA supervisor may start its successor.
    marker = managed_path(seed_dir, "supervised-gateway")
    if not marker.is_file():
        atomic_write(marker, b"1\n")


def private_parent_pipe(fd):
    mode = os.fstat(fd).st_mode
    if stat.S_ISFIFO(mode):
        return True
    # Bun's node:child_process pipe transport may be an unnamed Unix socketpair.
    if not stat.S_ISSOCK(mode):
        return False
    with socket.socket(fileno=os.dup(fd)) as endpoint:
        return (endpoint.family == socket.AF_UNIX and endpoint.type == socket.SOCK_STREAM
                and not endpoint.getsockname() and not endpoint.getpeername())


def native_main(args):
    # Only the credential command may write to a parent pipe. In particular,
    # library diagnostics from dotenv/YAML must not quote private input.
    output = None
    try:
        if args == ["--read-native-credentials"]:
            if not private_parent_pipe(1):
                return 2
            output = os.dup(1)
        with open(os.devnull, "wb") as sink:
            os.dup2(sink.fileno(), 1)
            os.dup2(sink.fileno(), 2)
        home = Path(os.environ.get("HERMES_HOME", ""))
        if os.geteuid() == 0 or not home.is_absolute() or home.is_symlink() or not home.is_dir():
            return 2
        if output is not None:
            _, gateway, workspace, _ = native_originals(home)
            payload = (json.dumps({"gateway": gateway, "workspace": workspace}) + "\n").encode()
            with os.fdopen(os.dup(output), "wb") as pipe:
                pipe.write(payload)
            return 0
        if args == ["--configure-native-camofox"]:
            return configure_native_camofox(home)
        if args == ["--disable-native-camofox"]:
            configure_camofox(home)
            return 0
        if args not in (["--native"], ["--native", "--provision-missing"]):
            return 2
        raw_port = os.environ.get("OMA_GATEWAY_PORT", "")
        if not re.fullmatch(r"[0-9]{4,5}", raw_port) or not 1024 <= int(raw_port) <= 65535:
            return 2
        bootstrap_native(home, "127.0.0.1", int(raw_port), provision_missing=len(args) == 2)
        return 0
    except NativeCredentialError as exc:
        return exc.status
    except (Exception, SystemExit):
        return 1
    finally:
        if output is not None:
            os.close(output)


def main():
    os.umask(0o077)
    return native_main(sys.argv[1:])


if __name__ == "__main__":
    sys.exit(main())
