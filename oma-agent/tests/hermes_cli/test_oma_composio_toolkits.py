from hashlib import sha256
import json
from threading import Lock, Thread
from urllib.request import Request, urlopen

import pytest
from hermes_yaml import safe_dump, safe_load

from hermes_cli.oma_campaigns.integrations import integration_catalog
from hermes_cli.oma_workspace import server


@pytest.fixture
def campaign(tmp_path):
    root = tmp_path / "hermes" / "oma"
    path = root / "campaigns" / "test" / "config.yaml"
    path.parent.mkdir(parents=True)
    path.write_text(safe_dump({"id": "test", "name": "Test", "integrations": ["slack"]}))
    return root, path


def revision(path):
    return sha256(path.read_bytes()).hexdigest()


def test_catalog_marks_composio_instant_toolkits():
    catalog = integration_catalog()
    assert catalog["firecrawl"]["instant"] is True and catalog["se-ranking"]["instant"] is True
    assert "instant" not in catalog["slack"]
    assert server.composio_instant(["firecrawl", "slack", "accu_weather"]) == {"firecrawl": True, "accu_weather": True}


def test_catalog_search_ranks_matches_and_filters_instant():
    result = server.campaign_integration_catalog("q=SLACK&limit=5")
    assert result["results"][0] == {"id": "slack", "name": "Slack", "slug": "slack", "instant": False,
                                    "managed": True, "connectable": True,
                                    "logo": "https://logos.composio.dev/api/slack"}
    assert len(result["results"]) <= 5
    instant = server.campaign_integration_catalog("instant=1&limit=100")
    assert instant["total"] == sum(1 for item in integration_catalog().values() if item.get("instant"))
    assert all(row["instant"] for row in instant["results"])
    with pytest.raises(server.WorkspaceError):
        server.campaign_integration_catalog("q=" + "x" * 101)
    # Without a query, the endpoint still returns the full catalog list.
    assert isinstance(server.campaign_integration_catalog(), list)


def test_catalog_search_marks_tools_without_one_click_sign_in():
    rows = {row["id"]: row for row in server.campaign_integration_catalog("q=vercel&limit=10")["results"]}
    assert rows["vercel"]["connectable"] is False and "managed" not in rows["vercel"]
    github = server.campaign_integration_catalog("q=github&limit=1")["results"][0]
    assert github["id"] == "github" and github["connectable"] and github["managed"]


def test_toolkits_that_need_no_developer_app_are_connectable():
    # Toolfound's MCP takes no sign-in and Product Hunt's registers its own OAuth client (DCR):
    # neither needs the operator's credentials, though Composio has no managed app for them.
    catalog = integration_catalog()
    for key in ("toolfound-mcp", "product-hunt-mcp"):
        row = next(item for item in server.campaign_integration_catalog(f"q={key}&limit=20")["results"]
                   if item["id"] == key)
        assert row["connectable"] is True and "managed" not in row and catalog[key]["auth"] in ("none", "dcr")
    assert all(row.get("auth") in (None, "none", "dcr") for row in catalog.values() if isinstance(row, dict))


def test_catalog_search_is_served_over_http(campaign):
    root, _ = campaign
    token = "d" * 64
    with server.WorkspaceHTTPServer(("127.0.0.1", 0), root, token) as http:
        thread = Thread(target=http.serve_forever, daemon=True)
        thread.start()
        try:
            url = f"http://127.0.0.1:{http.server_port}/workspace/campaign-integrations?q=fire&instant=1"
            with urlopen(Request(url, headers={"Authorization": f"Bearer {token}"}), timeout=5) as response:
                body = json.load(response)
        finally:
            http.shutdown()
            thread.join()
    assert body["results"][0]["id"] == "firecrawl" and body["results"][0]["instant"]


def test_add_and_remove_campaign_tools(campaign):
    root, path = campaign
    added = server.update_campaign_integrations(root, "test", {
        "revision": revision(path), "integration_id": "gmail", "action": "add"}, Lock())
    assert added == {"revision": revision(path)}
    assert safe_load(path.read_text())["integrations"] == ["slack", "gmail"]

    with pytest.raises(server.WorkspaceError) as stale:
        server.update_campaign_integrations(root, "test", {
            "revision": "0" * 64, "integration_id": "notion", "action": "add"}, Lock())
    assert stale.value.status == 409
    with pytest.raises(server.WorkspaceError) as duplicate:
        server.update_campaign_integrations(root, "test", {
            "revision": revision(path), "integration_id": "gmail", "action": "add"}, Lock())
    assert duplicate.value.status == 409
    with pytest.raises(server.WorkspaceError) as unknown:
        server.update_campaign_integrations(root, "test", {
            "revision": revision(path), "integration_id": "not-a-composio-tool", "action": "add"}, Lock())
    assert unknown.value.status == 422
    with pytest.raises(server.WorkspaceError) as composio:
        server.update_campaign_integrations(root, "test", {
            "revision": revision(path), "integration_id": "composio", "action": "add"}, Lock())
    assert composio.value.status == 422

    record = safe_load(path.read_text())
    record["integration_connections"] = {"composio": {"source": "composio", "integrations": ["gmail", "slack"]}}
    path.write_text(safe_dump(record))
    server.update_campaign_integrations(root, "test", {
        "revision": revision(path), "integration_id": "gmail", "action": "remove"}, Lock())
    saved = safe_load(path.read_text())
    assert saved["integrations"] == ["slack"]
    assert saved["integration_connections"] == {"composio": {"source": "composio", "integrations": ["slack"]}}


def test_local_apps_without_a_composio_toolkit_are_searchable_and_addable(campaign):
    root, path = campaign
    local = next(key for key, item in integration_catalog().items() if item.get("local") and not item.get("composio"))
    found = server.campaign_integration_catalog(f"q={local}&limit=100")["results"]
    expected = {"id": local, "slug": None, "logo": None, "local": True}
    assert expected.items() <= next(row for row in found if row["id"] == local).items()

    server.update_campaign_integrations(root, "test", {
        "revision": revision(path), "integration_id": local, "action": "add"}, Lock())
    assert safe_load(path.read_text())["integrations"] == ["slack", local]
    server.update_campaign_integrations(root, "test", {
        "revision": revision(path), "integration_id": local, "action": "remove"}, Lock())
    assert safe_load(path.read_text())["integrations"] == ["slack"]


def test_instant_toolkits_default_to_composio_without_a_connected_account(campaign, monkeypatch):
    root, path = campaign
    path.write_text(safe_dump({"id": "test", "integrations": ["slack", "gmail"]}))
    monkeypatch.setattr(server, "query_campaign_composio", lambda _root, slugs, **_: (True, dict.fromkeys(slugs, False), None))
    monkeypatch.setattr(server, "composio_instant", lambda slugs: {"slack": True} if "slack" in slugs else {})

    result = server.campaign_tool_connections(root, "test", Lock())
    assert result["instant"] == {"slack": True}
    rows = {row["id"]: row for row in result["integrations"]}
    assert rows["slack"]["binding"] == {"source": "composio"}
    assert rows["slack"]["composio_status"] == "instant" and rows["slack"]["composio_instant"]
    assert rows["gmail"]["binding"] is None and not rows["gmail"]["composio_instant"]


def test_instant_toolkit_passes_composio_preflight(campaign, monkeypatch):
    root, path = campaign
    monkeypatch.setattr(server, "query_campaign_composio", lambda _root, slugs, **_: (True, {}, None))
    monkeypatch.setattr(server, "composio_instant", lambda slugs: {"slack": True})
    server.update_campaign_integration_connection(root, "test", {
        "revision": revision(path), "integration_id": "slack", "binding": {"source": "composio"}}, Lock())
    assert safe_load(path.read_text())["integration_connections"]["composio"]["integrations"] == ["slack"]

    monkeypatch.setattr(server, "composio_instant", lambda slugs: {})
    record = safe_load(path.read_text())
    record["integrations"].append("gmail")
    path.write_text(safe_dump(record))
    with pytest.raises(server.WorkspaceError, match="Connect the selected toolkit"):
        server.update_campaign_integration_connection(root, "test", {
            "revision": revision(path), "integration_id": "gmail", "binding": {"source": "composio"}}, Lock())
