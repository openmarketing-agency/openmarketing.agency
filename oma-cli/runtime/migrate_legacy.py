"""Import stopped sibling-stack data into OMA's volume without modifying the source."""
from base64 import urlsafe_b64decode
from pathlib import Path
from shutil import copytree
from stat import S_ISDIR, S_ISREG
from tempfile import TemporaryDirectory
import os

from dotenv import dotenv_values


def checked(path, predicate):
    if not predicate(path.lstat().st_mode):
        raise ValueError(f"Invalid migration path: {path.name}")
    return path


def regular_tree(source):
    checked(source, S_ISDIR)
    for path in source.iterdir():
        if S_ISDIR(path.lstat().st_mode):
            regular_tree(path)
        else:
            checked(path, S_ISREG)


def read_key(path):
    if not path.exists() and not path.is_symlink():
        return None
    value = checked(path, S_ISREG).read_text().strip()
    if not value or any(ord(char) < 32 for char in value):
        raise ValueError(f"Invalid legacy key file: {path.name}")
    return value


def migrate(home, console, gateway):
    target = home / ".oma-stack"
    if target.exists() or target.is_symlink():
        raise ValueError("The destination already has OMA console state; refusing to overwrite it.")
    regular_tree(console)
    checked(gateway, S_ISDIR)
    legacy_key = read_key(gateway / "gateway.key")
    old_key = read_key(console / ".signing-key")
    if old_key is not None and len(old_key) < 32:
        raise ValueError("Legacy signing key is too short for production.")
    integration_key = read_key(console / ".integration-key")
    if integration_key is not None:
        try:
            valid = len(urlsafe_b64decode(integration_key)) == 32
        except (ValueError, TypeError):
            valid = False
        if not valid:
            raise ValueError("Invalid legacy integration key.")
    env = home / ".env"
    existing = dotenv_values(checked(env, S_ISREG), interpolate=False).get("API_SERVER_KEY") if env.exists() or env.is_symlink() else None
    if legacy_key and existing and legacy_key != existing:
        raise ValueError("The retained Hermes gateway key conflicts with the console gateway key.")
    # Stage and publish on the same filesystem. Preserve SQLite and its WAL/SHM
    # byte-for-byte; opening SQLite here could checkpoint or change the backup.
    with TemporaryDirectory(dir=home, prefix=".oma-import-") as scratch:
        staged = Path(scratch) / "state"
        staged.mkdir(mode=0o750)
        os.chown(staged, 0, 10000)
        copied = copytree(console, staged / "console")
        for path in [copied, *copied.rglob("*")]:
            path.chmod(0o700 if path.is_dir() else 0o600)
            os.chown(path, 1000, 1000)
        if legacy_key:
            imported = staged / "legacy-gateway-key"
            imported.write_text(legacy_key + "\n")
            imported.chmod(0o600)
            os.chown(imported, 10000, 10000)
        # Ensure a failed host cannot leave a published but undurable import.
        os.sync()
        if target.exists() or target.is_symlink():
            raise ValueError("OMA console state appeared during import; no state was replaced.")
        staged.rename(target)
        os.sync()


if __name__ == "__main__":
    os.umask(0o077)
    try:
        migrate(Path("/opt/data"), Path("/legacy/console"), Path("/legacy/gateway"))
    except (OSError, ValueError) as error:
        raise SystemExit(f"Legacy import refused: {error}") from None
    print("Imported legacy OMA console data and saved keys. The legacy stores were not modified.")
