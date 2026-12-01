#!/usr/bin/env python3
"""Publish all supported hosts to R2 before advertising a stable OMA release."""

import argparse
import hashlib
import json
import os
import re
import subprocess
import tempfile
import time
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

PREFIX = {"stack": "versions", "cli": "oma-cli/versions"}
VERSION = re.compile(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)")
CONFLICT = re.compile(r"\((?:PreconditionFailed|ConditionalRequestConflict|OperationAborted|409|412)\)")


def aws(endpoint, operation, *args):
    return subprocess.run(
        ["aws", "s3api", operation, "--endpoint-url", endpoint, "--region", "auto", "--output", "json", *args],
        capture_output=True, text=True, check=False,
        env={**os.environ, "AWS_PAGER": "", "AWS_REQUEST_CHECKSUM_CALCULATION": "when_required"},
    )


def update_index(bucket, endpoint, key, version, *, darwin=False):
    common = ("--bucket", bucket, "--key", key)
    with tempfile.TemporaryDirectory() as work:
        body = Path(work) / "releases.json"
        for attempt in range(6):
            current = aws(endpoint, "get-object", *common, str(body))
            if current.returncode == 0:
                etag = json.loads(current.stdout).get("ETag")
                old = json.loads(body.read_text(encoding="utf-8"))
                versions = old.get("versions") if isinstance(old, dict) else None
                mac = old.get("darwin", []) if isinstance(old, dict) else []
                if not etag or not isinstance(versions, list) or not all(
                    isinstance(v, str) and VERSION.fullmatch(v) for v in versions
                ) or not isinstance(mac, list) or not all(isinstance(v, str) and v in versions for v in mac):
                    raise ValueError(f"Invalid R2 index {key}; refusing to overwrite it.")
                condition = ("--if-match", etag)
            elif "(NoSuchKey)" in current.stderr or "(404)" in current.stderr:
                versions, mac, condition = [], [], ("--if-none-match", "*")
            else:
                raise ValueError(current.stderr.strip() or f"Could not read R2 index {key}.")

            if version in versions and (not darwin or version in mac):
                return
            def ordered(values):
                return sorted(set(values), key=lambda v: tuple(map(int, v.split("."))), reverse=True)

            updated = {"versions": ordered([*versions, version])}
            if mac or darwin:
                updated["darwin"] = ordered([*mac, version] if darwin else mac)
            body.write_text(json.dumps(updated) + "\n", encoding="utf-8")
            written = aws(endpoint, "put-object", *common, "--body", str(body), *condition,
                          "--content-type", "application/json", "--cache-control", "no-cache")
            if written.returncode == 0:
                return
            if not CONFLICT.search(written.stderr):
                raise ValueError(written.stderr.strip() or f"Could not write R2 index {key}.")
            time.sleep(min(2 ** attempt, 8))
    raise ValueError(f"Concurrent writes prevented updating R2 index {key}; rerun publication.")


def upload_asset(bucket, endpoint, key, path):
    with path.open("rb") as source:
        digest = hashlib.file_digest(source, "sha256").hexdigest()
    common = ("--bucket", bucket, "--key", key)
    mime = "application/gzip" if path.name.endswith(".tar.gz") else (
        "application/json" if path.suffix == ".json" else "text/plain")
    result = aws(endpoint, "put-object", *common, "--body", str(path), "--if-none-match", "*",
                 "--content-type", mime, "--metadata", f"sha256={digest}",
                 "--cache-control", "public, max-age=31536000, immutable")
    if result.returncode == 0:
        return
    if not CONFLICT.search(result.stderr):
        raise ValueError(result.stderr.strip() or f"Could not upload R2 object {key}.")
    existing = aws(endpoint, "head-object", *common)
    if existing.returncode != 0:
        raise ValueError(existing.stderr.strip() or f"Could not verify existing R2 object {key}.")
    metadata = json.loads(existing.stdout)
    if metadata.get("Metadata", {}).get("sha256") != digest or metadata.get("ContentLength") != path.stat().st_size:
        raise ValueError(f"R2 object {key} already exists with different contents; use a new version.")


def require_public(base, key, size):
    url = f"{base}/{key}"
    with urlopen(Request(url, method="HEAD", headers={"Cache-Control": "no-cache"}), timeout=30) as response:
        if response.status != 200 or response.geturl() != url or response.headers.get("Content-Length") != str(size):
            raise ValueError(f"R2 public endpoint did not serve the expected object: {key}")


def publish(channel, version, folder, bucket, endpoint, public_base):
    prefix = PREFIX[channel]
    if not VERSION.fullmatch(version):
        raise ValueError("Use a bare X.Y.Z version.")
    project = "oma-agent" if channel == "stack" else "oma-cli"
    names = [f"{project}-v{version}-{system}-{arch}.tar.gz" for system in ("linux", "darwin") for arch in ("amd64", "arm64")]
    names += [f"{name}.sha256" for name in names] + ["oma-native-stack.json"] if channel == "stack" else ["SHA256SUMS"]
    paths = [folder / name for name in names]
    for path in paths:
        if not path.is_file() or path.stat().st_size == 0:
            raise ValueError(f"Missing release asset: {path.name}")
    for path in paths:
        key = f"{prefix}/{version}/{path.name}"
        upload_asset(bucket, endpoint, key, path)
        require_public(public_base, key, path.stat().st_size)
        print(f"Verified public R2 object: {key}", flush=True)
    index = f"{prefix}/releases.json"
    update_index(bucket, endpoint, index, version, darwin=True)
    print(f"Published {version} in {index}", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("channel", choices=PREFIX)
    parser.add_argument("version")
    parser.add_argument("assets", type=Path)
    args = parser.parse_args()
    for name in ("R2_BUCKET", "R2_ACCOUNT_ID", "R2_PUBLIC_URL", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"):
        if not os.environ.get(name):
            parser.error(f"Configure {name}.")
    base = os.environ["R2_PUBLIC_URL"].rstrip("/")
    url = urlsplit(base)
    if url.scheme != "https" or not url.hostname or url.username is not None or any(char in base for char in "?#"):
        parser.error("R2_PUBLIC_URL must be an HTTPS URL without credentials, a query, or a fragment.")
    account = os.environ["R2_ACCOUNT_ID"]
    if not re.fullmatch(r"[0-9a-f]{32}", account):
        parser.error("R2_ACCOUNT_ID is not a Cloudflare account ID.")
    endpoint = f"https://{account}.r2.cloudflarestorage.com"
    try:
        publish(args.channel, args.version, args.assets, os.environ["R2_BUCKET"], endpoint, base)
    except (OSError, ValueError) as exc:
        raise SystemExit(f"OMA R2 release: {exc}") from exc


if __name__ == "__main__":
    main()
