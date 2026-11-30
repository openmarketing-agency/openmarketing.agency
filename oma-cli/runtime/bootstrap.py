from copy import deepcopy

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
from hermes_cli.config import atomic_config_replace, require_readable_config_before_write
from hermes_cli.oma_workspace.paths import managed_path
from hermes_constants import named_profile_is_live


MAX_ENV_BYTES = 256 * 1024
MAX_TOKEN_BYTES = 4096
HEX_TOKEN = re.compile(r"[0-9a-f]{64}")
VISIBLE_TOKEN = re.compile(r"[\x21-\x7e]+")

CAMOFOX_VALUES = {"CAMOFOX_URL": None, "CAMOFOX_API_KEY": None}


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


def configure_camofox(root, url, key):
    maintenance = managed_path(root, "profiles", "maintenance")
    if not (url and key and named_profile_is_live(maintenance)):
        raise SystemExit("Camofox requires a URL, an API key, and an installed maintenance profile")
    values = {"CAMOFOX_URL": url, "CAMOFOX_API_KEY": key}

    marker, previous = camofox_marker(root)
    envs = [NativeEnv(profile / ".env") for profile in (root, maintenance)]
    managed = [env for env in envs if env.values.get("CAMOFOX_URL") in (None, "", previous)]
    if managed:
        marker.parent.mkdir(mode=0o700, exist_ok=True)
        for env in managed:
            env.update(values)
        if previous != url:
            atomic_write(marker, (url + "\n").encode())


def camofox_marker(root):
    marker = root / ".oma" / "camofox-url"
    try:
        return marker, read_private_text(marker, MAX_TOKEN_BYTES).strip()
    except FileNotFoundError:
        return marker, None


def disable_native_camofox(root):
    marker, previous = camofox_marker(root)
    maintenance = managed_path(root, "profiles", "maintenance")
    for env in [NativeEnv(profile / ".env") for profile in (root, maintenance)]:
        url = env.values.get("CAMOFOX_URL")
        if url and url == previous:
            env.update(CAMOFOX_VALUES)
    marker.unlink(missing_ok=True)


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
            disable_native_camofox(home)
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
