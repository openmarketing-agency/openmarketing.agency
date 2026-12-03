import hashlib
import importlib.util
import io
import json
import subprocess
import tarfile
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[2] / "oma/publish-release.py"
spec = importlib.util.spec_from_file_location("publish_release", SCRIPT)
assert spec is not None and spec.loader is not None
publisher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(publisher)


def result(stdout="", stderr="", code=0):
    return subprocess.CompletedProcess([], code, stdout, stderr)


STACK_VERSION = "1.10.0"
STACK_INDEX = "versions/releases.json"
PUBLIC_BASE = "https://r2.example.test"


def stack_assets(folder):
    archives = [folder / f"oma-v{STACK_VERSION}-{os}-{arch}.tar.gz" for os in ("linux", "darwin")
                for arch in ("amd64", "arm64")]
    sidecars = [archive.with_suffix(".gz.sha256") for archive in archives]
    for archive, sidecar in zip(archives, sidecars):
        payload = archive.name.encode("ascii")
        member = tarfile.TarInfo("fixture")
        member.size = len(payload)
        with tarfile.open(archive, "w:gz") as bundle:
            bundle.addfile(member, io.BytesIO(payload))
        digest = hashlib.sha256(archive.read_bytes()).hexdigest()
        sidecar.write_bytes(f"{digest}  {archive.name}\n".encode("ascii"))
    return archives + sidecars


class StackPublishTests(unittest.TestCase):
    def test_agent_archive_cannot_substitute_for_missing_platform_bundle(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            missing = stack_assets(folder)[3]
            missing.rename(folder / missing.name.replace("oma-v", "oma-agent-v"))
            with patch.object(publisher, "aws") as aws, patch.object(publisher, "urlopen") as public:
                with self.assertRaisesRegex(ValueError, "Missing release asset: oma-v.*darwin-arm64"):
                    publisher.publish("stack", STACK_VERSION, folder, "test-bucket", "test-endpoint", PUBLIC_BASE)
            aws.assert_not_called()
            public.assert_not_called()

    def test_oversize_bundle_is_rejected_before_hashing_or_upload(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            oversized = stack_assets(folder)[3]
            original_stat = Path.stat

            def stat(path, *args, **kwargs):
                actual = original_stat(path, *args, **kwargs)
                if path == oversized:
                    return SimpleNamespace(st_mode=actual.st_mode, st_size=5 * 1024**3 - 5 * 1024**2 + 1)
                return actual

            with patch.object(Path, "stat", stat), patch.object(publisher, "aws") as aws, \
                    patch.object(publisher.hashlib, "file_digest", side_effect=AssertionError("unexpected hash")):
                with self.assertRaisesRegex(ValueError, "darwin-arm64.*R2 single-upload limit"):
                    publisher.publish("stack", STACK_VERSION, folder, "test-bucket", "test-endpoint", PUBLIC_BASE)
            aws.assert_not_called()

    def test_last_bundle_checksum_mismatch_never_reaches_transport(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            last_sidecar = stack_assets(folder)[-1]
            last_sidecar.write_bytes(b"0" * 64 + last_sidecar.read_bytes()[64:])
            with patch.object(publisher, "aws", side_effect=AssertionError("unexpected R2 request")) as aws, \
                    patch.object(publisher, "urlopen", side_effect=AssertionError("unexpected public request")) as public:
                with self.assertRaisesRegex(ValueError, "SHA-256 mismatch.*darwin-arm64"):
                    publisher.publish("stack", STACK_VERSION, folder, "test-bucket", "test-endpoint", PUBLIC_BASE)
            aws.assert_not_called()
            public.assert_not_called()

    def test_noncanonical_sidecar_never_reaches_transport(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            last_sidecar = stack_assets(folder)[-1]
            canonical = last_sidecar.read_bytes()
            for invalid in (canonical.replace(b"darwin", b"linux"), canonical.replace(b"  ", b" *"),
                            canonical.replace(b"\n", b"\r\n"), canonical + canonical):
                with self.subTest(sidecar=invalid):
                    last_sidecar.write_bytes(invalid)
                    with patch.object(publisher, "aws", side_effect=AssertionError("unexpected R2 request")) as aws, \
                            patch.object(publisher, "urlopen", side_effect=AssertionError("unexpected public request")) as public:
                        with self.assertRaisesRegex(ValueError, "Invalid SHA-256 sidecar.*darwin-arm64"):
                            publisher.publish("stack", STACK_VERSION, folder, "test-bucket", "test-endpoint", PUBLIC_BASE)
                    aws.assert_not_called()
                    public.assert_not_called()

    def test_complete_bundle_release_updates_only_bundle_discovery(self):
        old = {"versions": ["1.1.0", "1.9.0", "1.1.0"], "darwin": ["1.9.0"],
               "bundles": ["1.9.0", "1.11.0"], "future": {"enabled": True}}
        events = []
        uploaded = {}

        def aws(_endpoint, op, *args):
            key = args[args.index("--key") + 1]
            events.append((op, key))
            if op == "get-object":
                self.assertEqual(key, STACK_INDEX)
                Path(args[-1]).write_text(json.dumps(old))
                return result('{"ETag":"rev"}')
            self.assertEqual(op, "put-object")
            body = Path(args[args.index("--body") + 1]).read_bytes()
            if key == STACK_INDEX:
                self.assertEqual(args[args.index("--if-match") + 1], "rev")
                self.assertIn("no-cache", args)
                self.assertEqual(json.loads(body), {**old, "bundles": ["1.11.0", STACK_VERSION, "1.9.0"]})
            else:
                self.assertEqual(args[args.index("--if-none-match") + 1], "*")
                self.assertIn("public, max-age=31536000, immutable", args)
                self.assertIn(f"sha256={hashlib.sha256(body).hexdigest()}", args)
                uploaded[key] = body
            return result()

        def public(request, *, timeout):
            self.assertEqual(request.get_method(), "HEAD")
            self.assertEqual(request.headers["Cache-control"], "no-cache")
            self.assertEqual(timeout, 30)
            key = request.full_url.removeprefix(PUBLIC_BASE + "/")
            events.append(("public", key))
            return PublicObject(request.full_url, len(uploaded[key]))

        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            assets = stack_assets(folder)
            (folder / "oma-native-stack.json").write_text("{}")
            (folder / f"oma-agent-v{STACK_VERSION}-linux-arm64.tar.gz").write_bytes(b"not a bundle")
            with patch.object(publisher, "aws", side_effect=aws), patch.object(publisher, "urlopen", side_effect=public):
                publisher.publish("stack", STACK_VERSION, folder, "test-bucket", "test-endpoint", PUBLIC_BASE)
            expected = {f"versions/{STACK_VERSION}/{path.name}": path.read_bytes() for path in assets}
        self.assertEqual(uploaded, expected)
        self.assertEqual(events[-2:], [("get-object", STACK_INDEX), ("put-object", STACK_INDEX)])
        self.assertCountEqual(events[:-2], [(op, key) for key in expected for op in ("put-object", "public")])

    def test_platform_restricted_release_uploads_and_advertises_only_the_selected_bundle(self):
        old = {"versions": ["1.8.0"], "darwin": ["1.8.0"], "bundles": ["1.9.0"],
               "bundlesByPlatform": {"linux/arm64": ["1.9.1"]}}
        events = []

        def aws(_endpoint, op, *args):
            key = args[args.index("--key") + 1]
            events.append((op, key))
            if op == "get-object":
                Path(args[-1]).write_text(json.dumps(old))
                return result('{"ETag":"rev"}')
            if key == STACK_INDEX:
                self.assertIn("--if-match", args)
                body = Path(args[args.index("--body") + 1])
                self.assertEqual(json.loads(body.read_text()), {**old, "bundlesByPlatform": {
                    **old["bundlesByPlatform"], "linux/amd64": [STACK_VERSION]}})
            return result()

        def public(_base, key, _size):
            events.append(("public", key))

        with tempfile.TemporaryDirectory() as tmp:
            # Other archives may be in a shared staging directory, but are not selected.
            folder = Path(tmp)
            archive = stack_assets(folder)[0]
            sidecar = archive.with_suffix(".gz.sha256")
            with patch.object(publisher, "aws", side_effect=aws), patch.object(publisher, "require_public", side_effect=public):
                publisher.publish("stack", STACK_VERSION, folder, "bucket", "endpoint", PUBLIC_BASE, platform="linux/amd64")
            assets = [f"versions/{STACK_VERSION}/{path.name}" for path in (archive, sidecar)]
        self.assertEqual(events, [(op, key) for key in assets for op in ("put-object", "public")]
                         + [("get-object", STACK_INDEX), ("put-object", STACK_INDEX)])

    def test_missing_restricted_checksum_cannot_upload_or_advertise(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(publisher, "aws") as aws:
            folder = Path(tmp)
            stack_assets(folder)[0].with_suffix(".gz.sha256").unlink()
            with self.assertRaisesRegex(ValueError, "Missing release asset: .*linux-amd64.tar.gz.sha256"):
                publisher.publish("stack", STACK_VERSION, folder, "bucket", "endpoint", PUBLIC_BASE, platform="linux/amd64")
            aws.assert_not_called()

    def test_index_creation_conflict_refetches_and_keeps_concurrent_changes(self):
        concurrent = {"versions": ["1.9.0"], "bundles": ["1.11.0"], "future": ["keep"]}
        writes = []

        def aws(_endpoint, op, *args):
            self.assertEqual(args[args.index("--key") + 1], STACK_INDEX)
            if op == "get-object":
                if not writes:
                    return result(stderr="(NoSuchKey)", code=1)
                Path(args[-1]).write_text(json.dumps(concurrent))
                return result('{"ETag":"concurrent"}')
            self.assertEqual(op, "put-object")
            condition = "--if-match" if writes else "--if-none-match"
            self.assertEqual(args[args.index(condition) + 1], "concurrent" if writes else "*")
            writes.append(json.loads(Path(args[args.index("--body") + 1]).read_text()))
            return result(stderr="(PreconditionFailed)", code=1) if len(writes) == 1 else result()

        with patch.object(publisher, "aws", side_effect=aws), patch.object(publisher.time, "sleep") as sleep:
            publisher.update_index("bucket", "endpoint", STACK_INDEX, STACK_VERSION, bundles=True)
        self.assertEqual(writes, [{"versions": [], "bundles": [STACK_VERSION]},
                                  {**concurrent, "bundles": ["1.11.0", STACK_VERSION]}])
        sleep.assert_called_once()

    def test_invalid_bundle_index_is_not_overwritten(self):
        def aws(_endpoint, op, *args):
            self.assertEqual(op, "get-object")
            Path(args[-1]).write_text('{"versions":[],"bundles":["v1.0.0"]}')
            return result('{"ETag":"rev"}')

        with patch.object(publisher, "aws", side_effect=aws):
            with self.assertRaisesRegex(ValueError, "Invalid R2 bundle index"):
                publisher.update_index("bucket", "endpoint", STACK_INDEX, STACK_VERSION, bundles=True)

    def test_wrong_public_size_on_last_asset_prevents_index_advertising(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            assets = {path.name: path.stat().st_size for path in stack_assets(folder)}
            last_sidecar = next(reversed(assets))

            def public(request, *, timeout):
                name = request.full_url.rsplit("/", 1)[1]
                return PublicObject(request.full_url, assets[name] + (name == last_sidecar))

            with patch.object(publisher, "aws", return_value=result()) as aws, \
                    patch.object(publisher, "urlopen", side_effect=public):
                with self.assertRaisesRegex(ValueError, "public endpoint.*darwin-arm64.tar.gz.sha256"):
                    publisher.publish("stack", STACK_VERSION, folder, "test-bucket", "test-endpoint", PUBLIC_BASE)
            self.assertEqual(len(aws.call_args_list), len(assets))
            for call in aws.call_args_list:
                self.assertEqual(call.args[1], "put-object")
                self.assertNotIn(STACK_INDEX, call.args)


class PublicObject:
    status = 200

    def __init__(self, url, size):
        self.url = url
        self.headers = {"Content-Length": str(size)}

    def geturl(self):
        return self.url

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        pass


class R2PublishTests(unittest.TestCase):
    def test_incomplete_release_never_uploads_or_indexes(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(publisher, "aws") as aws:
            Path(tmp, "oma-cli-v1.0.0-linux-amd64.tar.gz").write_bytes(b"fixture")
            with self.assertRaisesRegex(ValueError, "Missing release asset"):
                publisher.publish("cli", "1.0.0", Path(tmp), "test-bucket", "test-endpoint", "https://r2.example.test")
            aws.assert_not_called()

    def test_cli_assets_are_immutable_and_visible_before_index_is_created(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            names = tuple(f"oma-cli-v1.0.0-{os}-{arch}.tar.gz" for os in ("linux", "darwin")
                          for arch in ("amd64", "arm64")) + ("SHA256SUMS",)
            for name in names:
                (folder / name).write_bytes(b"fixture")
            events = []

            def aws(endpoint, op, *args):
                self.assertEqual(endpoint, "test-endpoint")
                self.assertEqual(args[args.index("--bucket") + 1], "test-bucket")
                key = args[args.index("--key") + 1]
                events.append((op, key))
                if op == "get-object":
                    return result(stderr="(NoSuchKey)", code=1)
                self.assertEqual(args[args.index("--if-none-match") + 1], "*")
                if key.endswith("releases.json"):
                    self.assertEqual(json.loads(Path(args[args.index("--body") + 1]).read_text()),
                                     {"versions": ["1.0.0"], "darwin": ["1.0.0"]})
                    self.assertIn("no-cache", args)
                return result()

            def public(base, key, size):
                self.assertEqual(base, "https://r2.example.test")
                self.assertEqual(size, len(b"fixture"))
                events.append(("public", key))

            with patch.object(publisher, "aws", side_effect=aws), patch.object(publisher, "require_public", side_effect=public):
                publisher.publish("cli", "1.0.0", folder, "test-bucket", "test-endpoint", "https://r2.example.test")
            keys = [f"oma-cli/versions/1.0.0/{name}" for name in names]
            self.assertEqual(events, [(op, key) for key in keys for op in ("put-object", "public")] + [
                ("get-object", "oma-cli/versions/releases.json"), ("put-object", "oma-cli/versions/releases.json")])

    def test_restricted_cli_release_keeps_history_and_advertises_only_the_selected_platform(self):
        index = "oma-cli/versions/releases.json"
        archive = "oma-cli-v1.1.0-linux-amd64.tar.gz"
        old = {"versions": ["1.0.0"], "darwin": ["1.0.0"]}
        events = []

        def aws(_endpoint, op, *args):
            key = args[args.index("--key") + 1]
            events.append((op, key))
            if op == "get-object":
                Path(args[-1]).write_text(json.dumps(old))
                return result('{"ETag":"rev"}')
            if key == index:
                self.assertIn("--if-match", args)
                body = Path(args[args.index("--body") + 1])
                self.assertEqual(json.loads(body.read_text()), {**old, "versionsByPlatform": {"linux/amd64": ["1.1.0"]}})
            return result()

        def public(_base, key, _size):
            events.append(("public", key))

        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            (folder / archive).write_bytes(b"cli fixture")
            (folder / "oma-cli-v1.1.0-linux-arm64.tar.gz").write_bytes(b"unselected")
            digest = hashlib.sha256(b"cli fixture").hexdigest()
            with patch.object(publisher, "aws", side_effect=aws), patch.object(publisher, "require_public", side_effect=public):
                (folder / "SHA256SUMS").write_text(f"{digest}  {archive}\n{digest}  unselected.tar.gz\n")
                with self.assertRaisesRegex(ValueError, "Invalid SHA-256 sidecar"):
                    publisher.publish("cli", "1.1.0", folder, "bucket", "endpoint", PUBLIC_BASE, platform="linux/amd64")
                self.assertEqual(events, [])
                (folder / "SHA256SUMS").write_text(f"{digest}  {archive}\n")
                publisher.publish("cli", "1.1.0", folder, "bucket", "endpoint", PUBLIC_BASE, platform="linux/amd64")
        keys = [f"oma-cli/versions/1.1.0/{name}" for name in (archive, "SHA256SUMS")]
        self.assertEqual(events, [(op, key) for key in keys for op in ("put-object", "public")]
                         + [("get-object", index), ("put-object", index)])

    def test_index_retries_a_conflict_against_latest_etag(self):
        writes = []

        def aws(_endpoint, op, *args):
            self.assertEqual(args[args.index("--key") + 1], "versions/releases.json")
            if op == "get-object":
                versions = ["1.9.0"] + (["1.11.0"] if writes else [])
                Path(args[-1]).write_text(json.dumps({"versions": versions}))
                return result(json.dumps({"ETag": f'"rev{len(writes)}"'}))
            self.assertEqual(args[args.index("--if-match") + 1], f'"rev{len(writes)}"')
            writes.append(json.loads(Path(args[args.index("--body") + 1]).read_text())["versions"])
            return result(stderr="(PreconditionFailed)", code=1) if len(writes) == 1 else result()

        with patch.object(publisher, "aws", side_effect=aws), patch.object(publisher.time, "sleep"):
            publisher.update_index("bucket", "endpoint", "versions/releases.json", "1.10.0")
        self.assertEqual(writes, [["1.10.0", "1.9.0"], ["1.11.0", "1.10.0", "1.9.0"]])

    def test_conflicting_asset_does_not_get_overwritten(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp, "file")
            path.write_bytes(b"fixture")
            with patch.object(publisher, "aws", side_effect=[result(stderr="(PreconditionFailed)", code=1),
                                                             result('{"Metadata": {}, "ContentLength": 7}')]) as aws:
                with self.assertRaisesRegex(ValueError, "different contents"):
                    publisher.upload_asset("bucket", "endpoint", "versions/1.0.0/file", path)
            self.assertEqual([call.args[1] for call in aws.call_args_list], ["put-object", "head-object"])

    def test_darwin_index_addition_preserves_the_existing_linux_history(self):
        writes = []

        def aws(_endpoint, op, *args):
            if op == "get-object":
                Path(args[-1]).write_text('{"versions":["1.1.0","1.0.0"],"darwin":["1.1.0"]}')
                return result('{"ETag":"rev"}')
            self.assertIn("--if-match", args)
            writes.append(json.loads(Path(args[args.index("--body") + 1]).read_text()))
            return result()

        with patch.object(publisher, "aws", side_effect=aws):
            publisher.update_index("bucket", "endpoint", "versions/releases.json", "1.2.0", darwin=True)
        self.assertEqual(writes, [{"versions": ["1.2.0", "1.1.0", "1.0.0"], "darwin": ["1.2.0", "1.1.0"]}])
