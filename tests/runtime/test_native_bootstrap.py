"""Exercise the CLI-owned helper exactly as an embedded script, with disposable state."""

import json
import os
from pathlib import Path
import socket
import stat
import subprocess
import sys
from tempfile import TemporaryDirectory
from typing import BinaryIO
import unittest

import bootstrap
from dotenv import dotenv_values
from hermes_yaml import safe_load


BOOTSTRAP = Path(bootstrap.__file__).read_bytes()
AGENT = Path(__file__).resolve().parents[2] / "oma-agent"


class NativeBootstrapTests(unittest.TestCase):
    def setUp(self):
        scratch = TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.home = Path(scratch.name).resolve()
        self.env = self.home / ".env"
        self.workspace = self.home / ".oma" / "workspace.key"
        self.dashboard = self.home / ".oma-dashboard-token"

    def run_helper(self, *args, stdout: int | BinaryIO = subprocess.PIPE, **env):
        return subprocess.run(
            [sys.executable, "-B", "-", *args], input=BOOTSTRAP, stdout=stdout,
            stderr=subprocess.PIPE, timeout=10,
            env={**os.environ, "PYTHONPATH": str(AGENT), "HOME": str(self.home),
                 "HERMES_HOME": str(self.home), "OMA_GATEWAY_PORT": "18642", **env},
        )

    def assert_silent_success(self, result):
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b"", b""))

    def assert_silent_failure(self, result, code):
        self.assertEqual(result.returncode, code)
        self.assertEqual(result.stdout, b"")
        self.assertEqual(result.stderr, b"")

    def test_explicit_install_provisions_private_keys_and_bootstrap_is_idempotent(self):
        self.env.write_text("# Preserve this comment\nOPENROUTER_API_KEY='fixture-provider'\n")
        self.assert_silent_success(self.run_helper("--native", "--provision-missing"))
        values = dotenv_values(self.env, interpolate=False)
        self.assertEqual(values["OPENROUTER_API_KEY"], "fixture-provider")
        self.assertIn("# Preserve this comment", self.env.read_text())
        self.assertEqual(values["API_SERVER_ENABLED"], "true")
        self.assertEqual(values["API_SERVER_HOST"], "127.0.0.1")
        self.assertEqual(values["API_SERVER_PORT"], "18642")
        self.assertRegex(values["API_SERVER_KEY"] or "", r"^[0-9a-f]{64}$")
        self.assertRegex(self.workspace.read_text(), r"^[0-9a-f]{64}$")
        self.assertRegex(self.dashboard.read_text().strip(), r"^[0-9a-f]{64}$")
        self.assertEqual(len({values["API_SERVER_KEY"], self.workspace.read_text(), self.dashboard.read_text().strip()}), 3)
        paths = (self.env, self.workspace, self.dashboard, self.home / "config.yaml")
        self.assertEqual(safe_load(paths[-1].read_text())["model"], {
            "provider": "openrouter",
            "default": "deepseek/deepseek-v4.1-flash",
        })
        for path in paths[:3]:
            self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
        before = [(path.stat().st_ino, path.read_bytes()) for path in paths]
        self.assert_silent_success(self.run_helper("--native"))
        self.assertEqual([(path.stat().st_ino, path.read_bytes()) for path in paths], before)

    def test_install_preserves_preimported_credentials_and_model(self):
        self.env.write_text("API_SERVER_KEY='fixture-existing_gateway'\n")
        self.workspace.parent.mkdir()
        self.workspace.write_text("a" * 64 + "\n")
        self.dashboard.write_text("b" * 64 + "\n")
        config = self.home / "config.yaml"
        config.write_text("model: {provider: openrouter, default: openai/gpt-4.1-mini}\n")
        self.assert_silent_success(self.run_helper("--native", "--provision-missing"))
        self.assertEqual(dotenv_values(self.env)["API_SERVER_KEY"], "fixture-existing_gateway")
        self.assertEqual(self.workspace.read_text(), "a" * 64 + "\n")
        self.assertEqual(self.dashboard.read_text(), "b" * 64 + "\n")
        self.assertEqual(safe_load(config.read_text())["model"], {
            "provider": "openrouter",
            "default": "openai/gpt-4.1-mini",
        })

    def test_non_install_never_replaces_missing_originals(self):
        for index, missing in enumerate((self.env, self.workspace, self.dashboard)):
            with self.subTest(credential=index):
                self.assert_silent_success(self.run_helper("--native", "--provision-missing"))
                missing.unlink()
                keep = {p: p.read_bytes() for p in (self.env, self.workspace, self.dashboard) if p.exists()}
                self.assert_silent_failure(self.run_helper("--native", OMA_GATEWAY_PORT="18643"), 10 + index * 2)
                self.assertFalse(missing.exists())
                self.assertEqual({p: p.read_bytes() for p in keep}, keep)

    def test_explicit_install_never_replaces_invalid_originals(self):
        self.workspace.parent.mkdir()
        self.workspace.write_text("invalid\n")
        self.assert_silent_failure(self.run_helper("--native", "--provision-missing"), 13)
        self.assertEqual(self.workspace.read_text(), "invalid\n")
        self.assertFalse(self.env.exists())
        self.assertFalse(self.dashboard.exists())

    def test_invalid_port_is_silent_and_does_not_provision(self):
        self.assert_silent_failure(self.run_helper("--native", "--provision-missing", OMA_GATEWAY_PORT="65536"), 2)
        self.assertEqual(list(self.home.iterdir()), [])

    def test_native_uses_no_docker_export_path(self):
        self.assert_silent_success(self.run_helper("--native", "--provision-missing"))
        self.assertTrue(self.workspace.is_file())
        self.assertFalse((self.home / ".oma" / "gateway-seed").exists())

    def test_embedded_read_returns_only_two_keys_without_writing(self):
        self.assert_silent_success(self.run_helper("--native", "--provision-missing"))
        before = {p: (p.stat().st_ino, p.read_bytes()) for p in (self.env, self.workspace, self.dashboard)}
        result = self.run_helper("--read-native-credentials")
        self.assertEqual((result.returncode, result.stderr), (0, b""))
        self.assertEqual(json.loads(result.stdout), {
            "gateway": dotenv_values(self.env, interpolate=False)["API_SERVER_KEY"],
            "workspace": self.workspace.read_text(),
        })
        self.assertEqual({p: (p.stat().st_ino, p.read_bytes()) for p in before}, before)

    def test_credential_read_refuses_a_non_pipe(self):
        self.assert_silent_success(self.run_helper("--native", "--provision-missing"))
        with (self.home / "redirect").open("wb+") as output:
            result = self.run_helper("--read-native-credentials", stdout=output)
            self.assertEqual(result.returncode, 2)
            self.assertEqual(result.stderr, b"")
            self.assertEqual(output.tell(), 0)

    def test_credential_read_supports_private_unix_socketpair_used_by_bun(self):
        self.assert_silent_success(self.run_helper("--native", "--provision-missing"))
        receive, send = socket.socketpair()
        with receive, send, send.makefile("wb") as output:
            result = self.run_helper("--read-native-credentials", stdout=output)
            self.assertEqual((result.returncode, result.stderr), (0, b""))
            receive.settimeout(2)
            self.assertEqual(json.loads(receive.recv(16_384))["workspace"], self.workspace.read_text())

    def test_credential_read_refuses_unsafe_originals_without_partial_output(self):
        self.assert_silent_success(self.run_helper("--native", "--provision-missing"))
        original = self.workspace.read_bytes()
        for kind in ("symlink", "hardlink", "fifo", "oversized", "blank"):
            with self.subTest(kind=kind):
                self.workspace.unlink()
                if kind in ("symlink", "hardlink"):
                    target = self.home / f"{kind}.key"
                    target.write_bytes(original)
                    if kind == "symlink":
                        self.workspace.symlink_to(target)
                    else:
                        os.link(target, self.workspace)
                elif kind == "fifo":
                    os.mkfifo(self.workspace)
                else:
                    self.workspace.write_bytes(b"a" * (1024 * 1024) if kind == "oversized" else b"")
                self.assert_silent_failure(self.run_helper("--read-native-credentials"), 13)

    def test_credential_read_refuses_symlinked_parent_and_malformed_dotenv(self):
        self.assert_silent_success(self.run_helper("--native", "--provision-missing"))
        directory = self.workspace.parent
        moved = directory.rename(self.home / "moved")
        directory.symlink_to(moved, target_is_directory=True)
        self.assert_silent_failure(self.run_helper("--read-native-credentials"), 13)
        directory.unlink()
        moved.rename(directory)
        self.env.write_text("API_SERVER_KEY='malformed-fixture\n")
        self.assert_silent_failure(self.run_helper("--read-native-credentials"), 11)

    def camofox_profile(self):
        maintenance = self.home / "profiles" / "maintenance"
        maintenance.mkdir(parents=True)
        (maintenance / "config.yaml").write_text("{}\n")
        return maintenance / ".env"

    def test_native_camofox_enable_disable_only_manages_browser_entries(self):
        maintenance = self.camofox_profile()
        maintenance.write_text("PROVIDER_API_KEY='fixture-provider'\n")
        key_file = self.home / "staged-browser-key"
        key_file.write_text("fixture-browser-key\n")
        url = "http://127.0.0.1:19377"
        self.assert_silent_success(self.run_helper(
            "--configure-native-camofox", CAMOFOX_URL=url, OMA_CAMOFOX_KEY_FILE=str(key_file),
            CAMOFOX_API_KEY="untrusted-env-value",
        ))
        marker = self.home / ".oma" / "camofox-url"
        self.assertEqual(marker.read_text().strip(), url)
        for path in (self.env, maintenance):
            values = dotenv_values(path, interpolate=False)
            self.assertEqual(values["CAMOFOX_URL"], url)
            self.assertEqual(values["CAMOFOX_API_KEY"], "fixture-browser-key")
        self.assert_silent_success(self.run_helper("--disable-native-camofox"))
        self.assertFalse(marker.exists())
        self.assertEqual(dotenv_values(self.env), {})
        self.assertEqual(dotenv_values(maintenance), {"PROVIDER_API_KEY": "fixture-provider"})
        self.assert_silent_success(self.run_helper("--disable-native-camofox"))

    def test_native_camofox_preserves_manual_url_in_default_profile(self):
        maintenance = self.camofox_profile()
        self.env.write_text("CAMOFOX_URL='https://manual.example'\nCAMOFOX_API_KEY='manual-fixture'\n")
        manual = self.env.read_bytes()

        self.assert_silent_success(self.run_helper("--disable-native-camofox"))
        self.assertEqual(self.env.read_bytes(), manual)
        self.assertFalse(maintenance.exists())
        key_file = self.home / "staged-browser-key"
        key_file.write_text("fixture-browser-key")
        self.assert_silent_success(self.run_helper(
            "--configure-native-camofox", CAMOFOX_URL="http://127.0.0.1:19377", OMA_CAMOFOX_KEY_FILE=str(key_file),
        ))
        self.assertEqual(self.env.read_bytes(), manual)
        self.assertIn("CAMOFOX_API_KEY", dotenv_values(maintenance))

    def test_native_camofox_refuses_unsafe_key_file_without_writing(self):
        maintenance = self.camofox_profile()
        secret = self.home / "other-key"
        secret.write_text("fixture-browser-key")
        key_file = self.home / "staged-browser-key"
        key_file.symlink_to(secret)
        self.assert_silent_failure(self.run_helper(
            "--configure-native-camofox", CAMOFOX_URL="http://127.0.0.1:19377", OMA_CAMOFOX_KEY_FILE=str(key_file),
        ), 17)
        self.assertFalse(self.env.exists())
        self.assertFalse(maintenance.exists())

    def test_retired_helper_invocations_do_not_write_state(self):
        for args in ((), ("--configure-camofox",), ("--disable-managed-camofox",)):
            self.assert_silent_failure(self.run_helper(*args), 2)
        self.assertFalse(self.env.exists())


if __name__ == "__main__":
    unittest.main()
