"""Publish a native Agent archive with its checksum as the completion marker."""

import fcntl
import os
import stat
import sys
from pathlib import Path


def publish(source: Path, destination: Path, filename: str) -> None:
    archive = destination / filename
    checksum = destination / f"{filename}.sha256"
    staged_archive = source / filename
    staged_checksum = source / checksum.name
    if not staged_archive.is_file() or not staged_checksum.is_file():
        raise FileNotFoundError("Native Agent publication requires an archive and checksum")
    lock = destination / f".{filename}.publish.lock"
    fd = os.open(lock, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        entry = os.fstat(fd)
        if not stat.S_ISREG(entry.st_mode) or entry.st_uid != os.geteuid() or entry.st_nlink != 1:
            raise ValueError(f"Unsafe native Agent publication lock: {lock}")
        fcntl.flock(fd, fcntl.LOCK_EX)
        # Invalidate the old publication before introducing bytes from another build. A killed
        # publisher leaves either a complete pair or an archive without a completion marker.
        checksum.unlink(missing_ok=True)
        os.replace(staged_archive, archive)
        os.replace(staged_checksum, checksum)
    finally:
        os.close(fd)


if __name__ == "__main__":
    publish(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3])
