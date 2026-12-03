"""Exercise approved External MCP discovery and shared Composio connection checks."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
import unittest

import httpx2
from hermes_cli.oma_workspace import server as workspace
from hermes_cli.oma_workspace.custom_mcp import MCPCheckError, check_tools, toolkit_connections
from tools.mcp_approved_http import ApprovedEndpoint

ENDPOINT = ApprovedEndpoint("Fixture", "https://tools.example.test/mcp", "93.184.215.14")
COMPOSIO_URL = "https://connect.composio.dev/mcp"


def rpc(body, result):
    return {"jsonrpc": "2.0", "id": body["id"], "result": result}


def initialized(body):
    return {"protocolVersion": body["params"]["protocolVersion"],
            "serverInfo": {"name": "fixture", "version": "1"}, "capabilities": {"tools": {}}}


class ExternalMCPTest(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(TemporaryDirectory())
        registry = Path(directory) / "endpoints.json"
        registry.write_text(json.dumps({"fixture": {"name": ENDPOINT.name, "url": ENDPOINT.url, "ip": ENDPOINT.ip}}))
        self.enterContext(patch.dict("os.environ", {"OMA_EXTERNAL_MCP_ENDPOINTS_FILE": str(registry)}))

    def discover(self, *, tools=True, sse=False):
        methods = []

        def respond(request):
            self.assertEqual(request.headers["host"], "tools.example.test")
            self.assertEqual(request.url.host, ENDPOINT.ip)
            if request.method == "GET":
                return httpx2.Response(405)
            body = json.loads(request.content)
            method = body["method"]
            methods.append(method)
            if method == "notifications/initialized":
                return httpx2.Response(202)
            if method == "initialize":
                result = initialized(body)
            else:
                self.assertEqual(method, "tools/list")
                result = {"tools": [{"name": "read_story", "inputSchema": {"type": "object"}}] if tools else []}
            envelope = rpc(body, result)
            if sse:
                return httpx2.Response(200, headers={"Content-Type": "text/event-stream"},
                                       text=f"event: message\ndata: {json.dumps(envelope)}\n\n")
            return httpx2.Response(200, json=envelope)

        count = check_tools(ENDPOINT.url, endpoint_id="fixture", endpoint=ENDPOINT, transport=httpx2.MockTransport(respond))
        self.assertEqual(methods, ["initialize", "notifications/initialized", "tools/list"])
        return count

    def test_lists_tools_without_executing_them(self):
        self.assertEqual(self.discover(), 1)
        self.assertEqual(self.discover(sse=True), 1)
        with self.assertRaisesRegex(MCPCheckError, "didn’t expose any tools"):
            self.discover(tools=False)

    def test_http_success_alone_and_redirects_fail(self):
        for response in (httpx2.Response(200, text="OK"),
                         httpx2.Response(307, headers={"Location": "https://other.example.test/mcp"})):
            with self.assertRaisesRegex(MCPCheckError, "health check failed"):
                check_tools(ENDPOINT.url, endpoint_id="fixture", endpoint=ENDPOINT,
                            transport=httpx2.MockTransport(lambda _request: response))


class ComposioConnectionsTest(unittest.TestCase):
    def search(self, toolkits, payload, *, error=False):
        self.calls = []
        self.queries = []

        def respond(request):
            self.assertEqual(str(request.url), COMPOSIO_URL)
            self.calls.append(request.headers.get("x-consumer-api-key"))
            body = json.loads(request.content)
            method = body["method"]
            if method == "notifications/initialized":
                return httpx2.Response(202)
            if method == "initialize":
                result = initialized(body)
            elif method == "tools/list":
                result = {"tools": [{"name": "COMPOSIO_MANAGE_CONNECTIONS", "inputSchema": {"type": "object"}}]}
            else:
                self.assertEqual((method, body["params"]["name"]), ("tools/call", "COMPOSIO_MANAGE_CONNECTIONS"))
                self.queries = body["params"]["arguments"]["toolkits"]
                result = {"content": [{"type": "text", "text": json.dumps(payload)}], "isError": error}
            return httpx2.Response(200, json=rpc(body, result))

        return toolkit_connections(COMPOSIO_URL, {"x-consumer-api-key": "ck_fixture"}, toolkits,
                                   transport=httpx2.MockTransport(respond))

    def test_reads_active_connections_by_exact_slug(self):
        payload = {"successful": True, "data": {"results": {
            "github": {"toolkit": "github", "status": "active", "accounts": [{"id": "a", "status": "active"}]},
            "slack": {"toolkit": "slack", "status": "initiated", "accounts": []},
            "gmail": {"toolkit": "gmail", "status": "active", "accounts": [{"id": "b", "status": "EXPIRED"}]},
            "notion": {"toolkit": "notion", "status": "active", "accounts": [{"id": "c", "status": "active"}]},
        }}}
        self.assertEqual(self.search(["slack", "github", "gmail"], payload), {"github": True, "slack": False, "gmail": False})
        self.assertEqual(set(self.calls), {"ck_fixture"})
        # Only the side-effect-free "list" action, one entry per requested slug.
        self.assertEqual(self.queries, [{"name": name, "action": "list"} for name in ("github", "gmail", "slack")])
        self.assertEqual(toolkit_connections(COMPOSIO_URL, {}, []), {})

    def test_failures_do_not_reflect_the_response(self):
        for payload, error in (({"successful": False, "error": "secret-detail"}, False), ({"data": {}}, True)):
            with self.assertRaisesRegex(MCPCheckError, "Couldn’t check Composio connections") as caught:
                self.search(["github"], payload, error=error)
            self.assertNotIn("secret-detail", str(caught.exception))

    def test_malformed_account_lists_do_not_count_as_active(self):
        payload = {"data": {"results": {"github": {"accounts": 1}}}}
        self.assertEqual(self.search(["github"], payload), {"github": False})

    def test_endpoint_uses_the_default_agent_router_and_profile_key(self):
        with TemporaryDirectory() as temporary:
            home = Path(temporary)
            root = home / "oma"
            campaign = root / "campaigns" / "launch" / "config.yaml"
            campaign.parent.mkdir(parents=True)
            campaign.write_text(
                "id: launch\nname: Launch\nintegrations: [github, hacker-news]\n"
                "integration_connections: {composio: {source: composio, integrations: [github]}}\n",
                encoding="utf-8",
            )
            agent = root / "agents" / "default" / "config.yaml"
            agent.parent.mkdir(parents=True)
            agent.write_text(json.dumps({"id": "default", "name": "Default", "integration_connections": {
                "composio": {"source": "composio", "url": COMPOSIO_URL, "headers": {"x-api-key": "${COMPOSIO_API_KEY}"}},
            }}), encoding="utf-8")
            self.assertFalse(workspace.campaign_tool_connections(root, "launch")["configured"])
            (home / ".env").write_text("COMPOSIO_API_KEY=ak_fixture\n", encoding="utf-8")
            with patch.object(workspace, "toolkit_connections", return_value={"github": True}) as check:
                result = workspace.campaign_tool_connections(root, "launch")
            self.assertEqual([row["id"] for row in result["integrations"]], ["github", "hacker-news"])
            self.assertTrue(result["configured"])
            self.assertEqual(result["connections"], {"github": True})
            check.assert_called_once_with(COMPOSIO_URL, {"x-api-key": "ak_fixture"}, ["github"])


if __name__ == "__main__":
    unittest.main()
