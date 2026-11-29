"""Workspace listener configuration for native and Compose deployments."""

from pathlib import Path
import unittest

from hermes_cli.oma_workspace.server import workspace_listener


class WorkspaceListenerTests(unittest.TestCase):
    def test_defaults(self):
        self.assertEqual(workspace_listener({}), ("127.0.0.1", 8643, Path("/run/oma-console/workspace.key")))

    def test_explicit_loopback_port_and_key_path(self):
        env = {
            "OMA_WORKSPACE_HOST": "127.0.0.1",
            "OMA_WORKSPACE_PORT": "18643",
            "OMA_WORKSPACE_API_KEY_FILE": "/fixture/workspace.key",
        }
        self.assertEqual(workspace_listener(env), ("127.0.0.1", 18643, Path("/fixture/workspace.key")))

    def test_invalid_ports(self):
        for port in ("0", "1023", "65536", " 8643", "+8643", "8643.0", "８６４３", ""):
            with self.subTest(port=port), self.assertRaises(ValueError):
                workspace_listener({"OMA_WORKSPACE_PORT": port})

    def test_wildcard_requires_explicit_compose_setting(self):
        self.assertEqual(workspace_listener({"OMA_WORKSPACE_HOST": "0.0.0.0"})[0], "0.0.0.0")
        for host in ("", "localhost", "::", "192.0.2.10"):
            with self.subTest(host=host), self.assertRaises(ValueError):
                workspace_listener({"OMA_WORKSPACE_HOST": host})


if __name__ == "__main__":
    unittest.main()
