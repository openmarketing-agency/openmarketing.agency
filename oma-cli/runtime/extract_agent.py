"""CLI-private OMA archive reader and native release publisher."""

import hashlib
import json
import os
import re
import shutil
import stat
import sys
import tarfile
import zlib  # Load the gzip implementation's native dependency before chroot.
from pathlib import Path
from tempfile import TemporaryDirectory


BUNDLE_MEMBERS = {"oma-native-stack.json", "images.tar", "agent.tar.gz"}
REGULAR = {tarfile.REGTYPE, tarfile.AREGTYPE}
METADATA_LIMIT = 64 * 1024
RECEIPT = ".oma-agent-sha256"


def regular_member(member):
    return member.type in REGULAR and not member.sparse and member.size >= 0


def copy_member(archive, member, output):
    with archive.extractfile(member) as source, output.open("xb") as target:
        shutil.copyfileobj(source, target, 1024 * 1024)


def unpack_bundle(archive_path, directory):
    # Never pass archive-provided paths to the filesystem, even for known names.
    fixed = {name: directory / name for name in BUNDLE_MEMBERS}
    seen = set()
    with tarfile.open(archive_path, "r|gz") as archive:
        for member in archive:
            if member.name not in fixed or member.name in seen or not regular_member(member):
                raise ValueError("Invalid or duplicate native bundle members")
            if member.name == "oma-native-stack.json" and member.size > METADATA_LIMIT:
                raise ValueError("Native bundle manifest is too large")
            seen.add(member.name)
            copy_member(archive, member, fixed[member.name])
    if seen != BUNDLE_MEMBERS:
        raise ValueError("Missing native bundle members")


def verify_console_manifest(archive_path, manifest_id, config_id):
    digest = re.fullmatch(r"sha256:([a-f0-9]{64})", manifest_id)
    if not digest or not re.fullmatch(r"sha256:[a-f0-9]{64}", config_id):
        raise ValueError("Invalid Console image digest")
    name = f"blobs/sha256/{digest[1]}"
    content = None
    # Docker save writes an uncompressed tar. Read only the digest-addressed
    # manifest; seek past layers and never extract archive paths to disk.
    with tarfile.open(archive_path, "r:") as archive:
        for member in archive:
            if member.name.removeprefix("./") != name:
                continue
            if content is not None or not regular_member(member) or member.size > METADATA_LIMIT:
                raise ValueError("Invalid or duplicate Console image manifest")
            source = archive.extractfile(member)
            if source is None:
                raise ValueError("Missing Console image manifest contents")
            with source:
                content = source.read()
    if content is None or hashlib.sha256(content).hexdigest() != digest[1]:
        raise ValueError("Console image ID is not a verified manifest in the bundle")
    manifest = json.loads(content)
    manifest_types = ("application/vnd.oci.image.manifest.v1+json", "application/vnd.docker.distribution.manifest.v2+json")
    if (manifest.get("schemaVersion") != 2 or manifest.get("mediaType") not in manifest_types
            or not isinstance(manifest.get("layers"), list) or manifest["config"]["digest"] != config_id):
        raise ValueError("Console image manifest does not reference the pinned configuration digest")


def member_path(name):
    if name.startswith("./"):
        name = name[2:]
    if not name or any(part in ("", ".", "..") for part in name.split("/")) or "\x00" in name:
        raise ValueError(f"Invalid native payload path: {name!r}")
    return Path(name)


def check_link_target(path, target):
    # Keep valid relative links from the builder. Reject lexical escapes before
    # creating links and check actual resolution once the whole tree exists.
    if not target or target.startswith("/") or "\x00" in target:
        raise ValueError(f"Native payload link escapes the release: {str(path)!r}")
    depth = len(path.parts) - 1
    for part in target.split("/"):
        if part == "..":
            depth -= 1
            if depth < 0:
                raise ValueError(f"Native payload link escapes the release: {str(path)!r}")
        elif part not in ("", "."):
            depth += 1


def validate_links(directory):
    for root, dirs, files in os.walk(directory):
        for name in (*dirs, *files):
            path = Path(root) / name
            if path.is_symlink() and not path.resolve(strict=True).is_relative_to(directory):
                raise ValueError(f"Native payload link escapes the release: {str(path.relative_to(directory))!r}")


def read_manifest(directory, expected_target):
    file = directory / "manifest.json"
    if file.is_symlink() or not file.is_file() or file.stat().st_nlink != 1 or file.stat().st_size > METADATA_LIMIT:
        raise ValueError("Missing or invalid native payload manifest.json")
    data = json.loads(file.read_text(encoding="utf-8"))
    if data.get("schema") != 1 or data.get("target") != expected_target:
        raise ValueError(f"Native agent payload target must be {expected_target}")

    def validate(value, executable=False):
        if not isinstance(value, str) or value.startswith("./") or re.search(r"[%\\\x00-\x1f\x7f-\x9f]", value):
            raise ValueError("Invalid native payload runtime path")
        path = directory / member_path(value)
        resolved = path.resolve(strict=True)
        if resolved == directory or not resolved.is_relative_to(directory):
            raise ValueError("Native payload runtime path escapes the release")
        if executable:
            if not path.is_file() or not path.stat().st_mode & 0o111:
                raise ValueError(f"Native payload launcher is not executable: {value!r}")
        elif not path.is_dir():
            raise ValueError(f"Native payload runtime directory is missing: {value!r}")

    runtime = data["runtime"]
    commands = runtime["commands"]
    if commands.get("hermes") != "bin/hermes":
        raise ValueError("Native payload must provide bin/hermes")
    for launcher in commands.values():
        validate(launcher, executable=True)
    validate(runtime["storePython"], executable=True)
    validate(runtime["repoDir"])
    validate(runtime["sitePackages"])
    validate(runtime.get("toolsDir", "tools"))


def require_empty(directory):
    if directory.is_symlink() or not directory.is_dir() or any(directory.iterdir()):
        raise ValueError("Agent extraction needs an empty real directory")


def unpack_agent(source, directory, expected_target):
    if os.geteuid() == 0:
        raise ValueError("Refusing to extract a native agent payload as root")
    require_empty(directory)
    seen = set()
    regular = set()
    links = []
    with tarfile.open(fileobj=source, mode="r|gz") as archive:
        for member in archive:
            if member.name in (".", "./") and member.isdir():
                path = Path(".")
            else:
                path = member_path(member.name)
            if path in seen or path == Path(RECEIPT):
                raise ValueError(f"Duplicate or reserved native payload path: {str(path)!r}")
            seen.add(path)
            output = directory / path
            if member.isdir():
                output.mkdir(parents=True, exist_ok=True)
            elif regular_member(member):
                output.parent.mkdir(parents=True, exist_ok=True)
                copy_member(archive, member, output)
                output.chmod(0o700 if member.mode & 0o111 else 0o600)
                regular.add(path)
            elif member.issym() or member.islnk():
                links.append((path, member))
            else:
                raise ValueError(f"Unsupported native payload member: {str(path)!r}")

    # Create real directories before any links exist. A deferred link cannot
    # replace a member or a parent directory created for another member.
    for path, _ in links:
        (directory / path).parent.mkdir(parents=True, exist_ok=True)
    for path, member in links:
        output = directory / path
        if output.exists() or output.is_symlink():
            raise ValueError(f"Native payload link collides with another path: {str(path)!r}")
        if member.issym():
            check_link_target(path, member.linkname)
            output.symlink_to(member.linkname)
        else:
            target = member_path(member.linkname)
            if target not in regular:
                raise ValueError(f"Invalid native payload hard link: {str(path)!r}")
            os.link(directory / target, output)
    validate_links(directory)
    read_manifest(directory, expected_target)


def seal(path, root_owned):
    mode = path.lstat().st_mode
    if stat.S_ISDIR(mode):
        for child in path.iterdir():
            seal(child, root_owned)
    if root_owned:
        os.lchown(path, 0, 0)
    if not stat.S_ISLNK(mode):
        path.chmod(0o555 if mode & 0o111 or stat.S_ISDIR(mode) else 0o444)


def unpack_confined(source, stage, target, uid, gid):
    os.chown(stage, uid, gid)
    pid = os.fork()
    if pid == 0:
        try:
            # No access to installation state, home, sockets, or host files.
            # The read-only archive descriptor is the only input across chroot.
            os.chroot(stage)
            os.chdir("/")
            os.setgroups([])
            os.setgid(gid)
            os.setuid(uid)
            unpack_agent(source, Path("/"), target)
        except Exception as exc:
            print(f"Invalid OMA native release: {exc}", file=sys.stderr, flush=True)
            os._exit(1)
        os._exit(0)
    _, status = os.waitpid(pid, 0)
    if not os.WIFEXITED(status) or os.WEXITSTATUS(status) != 0:
        sys.exit(1)
    # Reject links which resolve outside the release without the chroot's root clamp.
    validate_links(stage)


def publish(archive, stage, destination, target, uid, gid, digest):
    owner = os.geteuid()
    if sys.platform not in {"linux", "darwin"} or min(uid, gid) <= 0:
        raise ValueError("Native publication requires Linux or macOS and a non-root runtime identity")
    if owner != 0 and (uid, gid) != (owner, os.getegid()):
        raise ValueError("Unprivileged native publication requires the calling UID/GID")
    if not re.fullmatch("[a-f0-9]{64}", digest):
        raise ValueError("Invalid verified release digest")
    if destination.exists() or destination.is_symlink():
        receipt = destination / RECEIPT
        if (destination.is_symlink() or not destination.is_dir() or destination.stat().st_uid != owner
                or destination.stat().st_mode & 0o222 or receipt.is_symlink() or not receipt.is_file()
                or receipt.stat().st_uid != owner or receipt.stat().st_mode & 0o222
                or receipt.stat().st_size != 65 or receipt.read_text() != digest + "\n"):
            raise ValueError("Existing native release does not match the verified agent artifact")
        return
    def finish(candidate):
        with (candidate / RECEIPT).open("x", encoding="ascii") as receipt:
            receipt.write(digest + "\n")
        # The CLI holds the operation lock and doesn't activate the release
        # until this returns. Some filesystems deny a non-root directory rename
        # if the directory itself is read-only, even within the same parent.
        if owner == 0:
            seal(candidate, root_owned=True)
            candidate.rename(destination)
        else:
            for child in candidate.iterdir():
                seal(child, root_owned=False)
            candidate.rename(destination)
            try:
                destination.chmod(0o555)
            except OSError:
                destination.rename(candidate)
                raise

    with archive.open("rb") as source:
        if owner == 0:
            stage.mkdir(mode=0o700)
            unpack_confined(source, stage, target, uid, gid)
            finish(stage)
        else:
            # Stage privately on the destination filesystem. TemporaryDirectory
            # also cleans up read-only children if publication fails.
            with TemporaryDirectory(prefix=".release-", dir=destination.parent) as temporary:
                candidate = Path(temporary)
                unpack_agent(source, candidate, target)
                finish(candidate)


def require_python():
    # The bundled parser uses no third-party code, tar extraction filters, or
    # Agent packages. On macOS use Apple's trusted CLT Python, not a Homebrew
    # interpreter (which can be writable by an unprivileged Homebrew owner).
    minimum = (3, 9) if sys.platform == "darwin" else (3, 12)
    if sys.version_info < minimum:
        found = ".".join(map(str, sys.version_info[:3]))
        sys.exit(f"OMA native release extraction requires host Python {minimum[0]}.{minimum[1]} or newer; "
                 f"{sys.executable or 'python3'} is Python {found}.")


def main():
    require_python()
    os.umask(0o077)
    action, *args = sys.argv[1:]
    if action == "check":
        # Lets the CLI fail before downloading a release this interpreter can't unpack.
        if args:
            raise ValueError("Invalid native release extraction operation")
    elif action == "bundle":
        archive, directory = map(Path, args)
        unpack_bundle(archive, directory)
    elif action == "console-manifest":
        verify_console_manifest(*args)
    elif action == "unpack":
        archive, directory, target = args
        directory = Path(directory)
        require_empty(directory)
        with Path(archive).open("rb") as source:
            unpack_agent(source, directory.resolve(strict=True), target)
    elif action == "publish":
        archive, stage, destination, target, uid, gid, digest = args
        publish(Path(archive), Path(stage), Path(destination), target, int(uid), int(gid), digest)
    else:
        raise ValueError("Invalid native release extraction operation")


if __name__ == "__main__":
    try:
        main()
    except (AttributeError, KeyError, OSError, RuntimeError, TypeError, ValueError, EOFError, tarfile.TarError, zlib.error) as exc:
        sys.exit(f"Invalid OMA native release: {exc}")
