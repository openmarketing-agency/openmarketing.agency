import importlib.util
import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[2] / "oma/publish-release.py"
spec = importlib.util.spec_from_file_location("publish_release", SCRIPT)
assert spec is not None and spec.loader is not None
publisher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(publisher)


def result(stdout="", stderr="", code=0):
    return subprocess.CompletedProcess([], code, stdout, stderr)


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
