"""The pinned External MCP client admits OAuth origins only when asked, and never sends them secrets."""

import anyio
import httpx2
import pytest

from tools.mcp_approved_http import ApprovedEndpoint, approved_http_client

ENDPOINT = ApprovedEndpoint("Fixture", "https://mcp.example.test/mcp", "8.8.4.4")


def _client(seen, **kwargs):
    def upstream(request):
        seen.append((request.headers["host"], str(request.url), request.headers.get("x-secret")))
        return httpx2.Response(200, json={})

    return approved_http_client(httpx2, "e", ENDPOINT, transport=httpx2.MockTransport(upstream),
                                still_approved=lambda: True, secret_headers={"x-secret": "s"}, **kwargs)


def test_other_origins_are_refused_by_default():
    seen = []

    async def go():
        async with _client(seen) as client:
            with pytest.raises(httpx2.RequestError):
                await client.get("https://auth.example.test/.well-known/oauth-authorization-server")

    anyio.run(go)
    assert seen == []


def test_oauth_origins_are_pinned_and_carry_no_secrets():
    seen = []

    def resolve(url):
        if "blocked" in url:
            raise ValueError("private address")
        return "8.8.8.8"

    async def go():
        async with _client(seen, resolve_other=resolve) as client:
            await client.post(ENDPOINT.url)
            await client.get("https://auth.example.test/.well-known/oauth-authorization-server")
            for refused in ("http://auth.example.test/token", "https://auth.example.test:8443/token",
                            "https://blocked.example.test/token"):
                with pytest.raises(httpx2.RequestError):
                    await client.get(refused)

    anyio.run(go)
    assert seen == [("mcp.example.test", "https://8.8.4.4/mcp", "s"),
                    ("auth.example.test", "https://8.8.8.8/.well-known/oauth-authorization-server", None)]
