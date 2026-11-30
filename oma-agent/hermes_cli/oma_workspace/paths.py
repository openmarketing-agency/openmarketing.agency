"""Path checks and bounded reads for managed agent state."""

from contextlib import contextmanager
import os
from pathlib import Path
import stat

from .errors import WorkspaceError


MAX_FILE_SIZE = 256 * 1024


def managed_path(root: Path, *parts: str) -> Path:
    path = root
    for part in parts:
        path = path / part
        if path.is_symlink():
            raise ValueError(f"Refusing symlink in managed agent state: {path}")
    return path


@contextmanager
def open_directory(path, parent=None):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
    try:
        yield fd
    finally:
        os.close(fd)


def read_file(directory, name="config.yaml", *, max_size=MAX_FILE_SIZE):
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    fd = os.open(name, flags, dir_fd=directory)
    with os.fdopen(fd, "rb") as file:
        info = os.fstat(file.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > max_size or (name != "config.yaml" and info.st_nlink != 1):
            raise WorkspaceError(422, "This workspace file is unsupported.")
        source = file.read(max_size + 1)
        if len(source) > max_size:
            raise WorkspaceError(422, "This workspace file is too large.")
        return source, stat.S_IMODE(info.st_mode)
