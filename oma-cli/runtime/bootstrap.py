from copy import deepcopy
import hmac
import os
from pathlib import Path
from secrets import token_hex
import sys
from tempfile import TemporaryDirectory

from dotenv import dotenv_values, set_key
from hermes_cli.config import atomic_config_replace, require_readable_config_before_write
from hermes_constants import named_profile_is_live


def managed_path(root, *parts):
    path = root
    for part in parts:
        path = path / part
        if path.is_symlink():
            raise ValueError(f"Refusing symlink in managed agent state: {path}")
    return path


def atomic_write(path, data, mode=0o600):
    with TemporaryDirectory(dir=path.parent) as staging:
        temporary = Path(staging) / path.name
        temporary.write_bytes(data)
        temporary.chmod(mode)
        temporary.replace(path)


def write_env(path, values):
    path.touch(mode=0o600, exist_ok=True)
    path.chmod(0o600)
    current = dotenv_values(path, interpolate=False)
    for name, value in values.items():
        if current.get(name) != value:
            set_key(path, name, value)


def configure_camofox(root, url, key):
    maintenance = managed_path(root, "profiles", "maintenance")
    if not (url and key and named_profile_is_live(maintenance)):
        raise SystemExit("Camofox requires a URL, an API key, and an installed maintenance profile")
    paths = [managed_path(profile, ".env") for profile in (root, maintenance)]
    for path in paths:
        write_env(path, {"CAMOFOX_URL": url, "CAMOFOX_API_KEY": key})


def configure_gateway(path):
    config = require_readable_config_before_write(path)
    previous = deepcopy(config)
    config.setdefault("model", {"provider": "openrouter", "default": "openai/gpt-4.1-mini"})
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


def bootstrap(root):
    seed_dir = managed_path(root, ".oma")
    seed_dir.mkdir(mode=0o700, exist_ok=True)
    seed_path = managed_path(seed_dir, "gateway-seed")
    if not seed_path.exists():
        atomic_write(seed_path, token_hex(32).encode())
    gateway_seed = seed_path.read_text()

    def gateway_key(profile):
        return hmac.digest(gateway_seed.encode(), profile.encode(), "sha256").hex()


    configure_gateway(managed_path(root, "config.yaml"))
    env_path = managed_path(root, ".env")
    legacy_key = managed_path(root, ".oma-stack", "legacy-gateway-key")
    key = dotenv_values(env_path, interpolate=False).get("API_SERVER_KEY")
    if not key and legacy_key.is_file():
        key = legacy_key.read_text().strip()
    key = key or gateway_key("default")
    write_env(env_path, {
        "API_SERVER_ENABLED": "true",
        "API_SERVER_HOST": "0.0.0.0",
        "API_SERVER_PORT": "8642",
        "API_SERVER_KEY": key,
    })
    export = Path("/run/oma-console/gateway.key")
    if not export.is_file() or export.is_symlink() or export.read_text() != key:
        atomic_write(export, key.encode(), mode=0o640)
    dashboard = managed_path(root, ".oma-dashboard-token")
    if not dashboard.exists():
        atomic_write(dashboard, (gateway_key("dashboard") + "\n").encode())


if __name__ == "__main__":
    os.umask(0o077)
    home = Path(os.environ["HERMES_HOME"])
    if sys.argv[1:] == ["--camofox-settings"]:
        import json
        saved = dotenv_values(managed_path(home, ".env"), interpolate=False)
        print(json.dumps([saved.get("CAMOFOX_URL"), saved.get("CAMOFOX_API_KEY")]))
        sys.exit(0)
    if sys.argv[1:] == ["--configure-camofox"]:
        configure_camofox(home, os.environ.get("CAMOFOX_URL"), os.environ.get("CAMOFOX_API_KEY"))
        sys.exit(0)
    bootstrap(home)
