"""Path checks shared by agent bootstrap and workspace management."""

from pathlib import Path


def managed_path(root: Path, *parts: str) -> Path:
    path = root
    for part in parts:
        path = path / part
        if path.is_symlink():
            raise ValueError(f"Refusing symlink in managed agent state: {path}")
    return path