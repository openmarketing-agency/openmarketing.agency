#!/usr/bin/env bash
# Smoke-test an already built, trusted artifact without using a checkout or its toolchain.
set -euo pipefail
[[ $# == 1 ]] || { printf '%s\n' 'Usage: tests/runtime/native-artifact.sh ARCHIVE.tar.gz' >&2; exit 2; }

exec python3 -I -B - "$1" <<'PY'
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import platform
import re
import subprocess
import sys
import tarfile
import tempfile


def require(condition, message):
    if not condition:
        raise ValueError(message)


def safe_member(member, destination):
    path = PurePosixPath(member.name)
    require(not path.is_absolute() and ".." not in path.parts, f"unsafe archive path: {member.name}")
    require("oma-cli" not in path.parts and path.as_posix() not in {
        "bin/oma", "install.sh", "bootstrap.py", "setup/install.sh", "runtime/bootstrap.py",
    }, f"OMA CLI install/bootstrap file in agent archive: {member.name}")
    # data_filter also handles previously encountered links when checking the
    # extraction destination. Reject absolute links even if they point inside it.
    if member.issym() or member.islnk():
        require(not PurePosixPath(member.linkname).is_absolute(), f"absolute link: {member.name}")
    return tarfile.data_filter(member, destination)


def relative_path(root, value):
    path = Path(value)
    require(not path.is_absolute() and path.parts and ".." not in path.parts,
            f"manifest path isn't payload-relative: {value}")
    resolved = (root / path).resolve(strict=True)
    require(resolved.is_relative_to(root), f"path escapes payload: {value}")
    return resolved


def validate_tools(repo, tools, python, target):
    lock = json.loads((repo / "pm/lock.json").read_text())["packages"]
    facts = json.loads((tools / "facts.json").read_text())["packages"]
    for name in ("python", "uv"):
        require(facts.get(name, {}).get("entry"), f"missing pinned runtime tool: {name}")
    for name, fact in facts.items():
        if "entry" not in fact:
            continue  # venv state, not a pinned tool
        entry = relative_path(tools, fact["entry"])
        pin = lock[name]
        row = pin["artifacts"].get(target, pin["artifacts"].get("any"))
        artifacts = row if isinstance(row, list) else [row] if row else []
        require(entry.is_dir() and fact["version"] == pin["version"] and fact["target"] == target
                and artifacts and fact["artifacts"] == [a["sha256"] for a in artifacts],
                f"runtime tool does not match its target pin: {name}")
    require(python.is_relative_to(relative_path(tools, facts["python"]["entry"])),
            "runtime interpreter is not the pinned Python")


def validate_payload(root, target, local):
    for path in root.rglob("*"):
        if path.is_symlink():
            require(path.resolve(strict=True).is_relative_to(root), f"link escapes payload: {path}")
    manifest = json.loads((root / "manifest.json").read_text())
    require(manifest["target"] == target, f"expected {target}, got {manifest['target']}")
    runtime = manifest["runtime"]
    require(manifest["repo"] == runtime["repoDir"] == "oma-agent" and not (root / "hermes-agent").exists(),
            "expected the OMA source tree at oma-agent/")
    require(runtime["commands"].get("hermes") == "bin/hermes", "unexpected Hermes launcher")
    provenance = (root / "oma-source-revision").read_text().strip()
    sha = r"[0-9a-f]{40}"
    if local:
        require(re.fullmatch(rf"local-candidate \(base {sha}\)", provenance)
                and manifest.get("ref") == "local-candidate", "invalid candidate provenance")
    else:
        require(re.fullmatch(sha, provenance) and manifest.get("ref") == provenance,
                "missing or mismatched committed source revision")
    repo = relative_path(root, runtime["repoDir"])
    license_text = (root / "notices/HERMES-LICENSE").read_bytes()
    require(license_text and license_text == (repo / "LICENSE").read_bytes(), "missing or mismatched Hermes license")
    validate_tools(repo, relative_path(root, runtime["toolsDir"]),
                   relative_path(root, runtime["storePython"]), target)
    return runtime


PROBE = """
import site, sqlite3, sys
from pathlib import Path
site_dir, repo, mode = sys.argv[1:]
site.addsitedir(site_dir)
sys.path.insert(0, repo)
from hermes_cli.oma_workspace import server
expected = Path(repo, "hermes_cli/oma_workspace/server.py").resolve(strict=True)
if Path(server.__file__).resolve() != expected:
    raise SystemExit("workspace server was not imported from the payload")
if mode == "release" and not callable(getattr(server, "workspace_listener", None)):
    raise SystemExit("release lacks the configurable workspace listener")
with sqlite3.connect(":memory:") as db:
    db.execute("CREATE VIRTUAL TABLE smoke USING fts5(body, tokenize='trigram')")
    db.execute("INSERT INTO smoke VALUES ('hermes')")
    if db.execute("SELECT body FROM smoke WHERE smoke MATCH 'erm'").fetchone() != ("hermes",):
        raise SystemExit("SQLite FTS5 trigram query failed")
"""


def smoke(root, scratch, runtime, local):
    scratch.mkdir(mode=0o700)
    env = {
        "PATH": "/usr/bin:/bin", "HOME": str(scratch), "HERMES_HOME": str(scratch / "home"),
        "HERMES_INSTALL_ROOT": str(root / runtime["repoDir"]),
        "HERMES_RUNTIME_DIR": str(root / runtime["toolsDir"]),
        "XDG_CACHE_HOME": str(scratch / "cache"), "UV_OFFLINE": "1", "PYTHONDONTWRITEBYTECODE": "1",
    }
    launcher = relative_path(root, runtime["commands"]["hermes"])
    python = relative_path(root, runtime["storePython"])
    subprocess.run([launcher, "--version"], cwd=scratch, env=env, check=True, timeout=60)
    subprocess.run([python, "-I", "-B", "-c", PROBE, str(root / runtime["sitePackages"]),
                    str(root / runtime["repoDir"]), "local" if local else "release"],
                   cwd=scratch, env=env, check=True, timeout=60)


def main():
    require(sys.version_info >= (3, 12), "gate needs Python 3.12 or newer")
    host = {"x86_64": ("amd64", "x64"), "aarch64": ("arm64", "arm64"), "arm64": ("arm64", "arm64")}.get(platform.machine())
    require(sys.platform in {"darwin", "linux"} and host, "run on native Linux or macOS amd64 or arm64")
    require(os.geteuid() != 0, "run the artifact gate as a non-root user")
    arch, machine = host
    target = f"{sys.platform}-{machine}"
    named = Path(sys.argv[1])
    asset = re.fullmatch(rf"oma-agent-v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)-{sys.platform}-{arch}(-local)?\.tar\.gz", named.name)
    require(asset, f"expected an OMA Agent archive for {sys.platform}-{arch}")
    local = bool(asset[4])
    sidecar = named.with_name(named.name + ".sha256").read_text(encoding="ascii").strip()
    with named.open("rb") as stream, tempfile.TemporaryDirectory(prefix="oma-artifact-") as temp:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
        require(sidecar == f"{digest}  {named.name}", "native artifact checksum mismatch")
        stream.seek(0)
        scratch = Path(temp).resolve()
        first = scratch / "first"
        first.mkdir(mode=0o700)
        with tarfile.open(fileobj=stream, mode="r:gz") as archive:
            archive.extractall(first, filter=safe_member)
        runtime = validate_payload(first, target, local)
        smoke(first, scratch / "first home", runtime, local)
        # Move the extraction, rather than leaving an old path a broken
        # launcher could silently use. Use a fresh home so no cache masks it.
        second = scratch / "relocated payload"
        first.rename(second)
        smoke(second, scratch / "relocated home", runtime, local)
    print(f"OMA native artifact relocation passed ({target}{', local candidate' if local else ''})")


try:
    main()
except (OSError, ValueError, KeyError, TypeError, RuntimeError, tarfile.TarError, subprocess.SubprocessError) as exc:
    sys.exit(f"native artifact: {exc}")
PY
