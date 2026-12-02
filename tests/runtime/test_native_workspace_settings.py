"""Workspace listener configuration for native and Compose deployments."""

import os
from pathlib import Path
import unittest
from unittest.mock import patch

from hermes_cli.oma_workspace.managed_mcp import campaign_routes
from hermes_cli.oma_workspace.server import workspace_listener


class WorkspaceListenerTests(unittest.TestCase):
    def test_defaults(self):
        self.assertEqual(workspace_listener({}), ("127.0.0.1", 18643, Path("/run/oma-console/workspace.key")))

    def test_generated_mcp_routes_follow_the_listener_port(self):
        for settings in ({}, {"OMA_WORKSPACE_PORT": "8643"}):
            with self.subTest(settings=settings), patch.dict(os.environ, settings, clear=True):
                host, port, _ = workspace_listener(os.environ)
                routes = campaign_routes("blog", {"wordpress": {}})
                self.assertEqual(routes["oma-wordpress"]["url"], f"http://{host}:{port}/mcp/managed/blog/wordpress")

    def test_explicit_loopback_port_and_key_path(self):
        env = {
            "OMA_WORKSPACE_HOST": "127.0.0.1",
            "OMA_WORKSPACE_PORT": "8643",
            "OMA_WORKSPACE_API_KEY_FILE": "/fixture/workspace.key",
        }
        self.assertEqual(workspace_listener(env), ("127.0.0.1", 8643, Path("/fixture/workspace.key")))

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
