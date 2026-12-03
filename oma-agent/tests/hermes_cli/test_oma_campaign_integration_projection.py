"""Check the campaign projection for declared sources and older records."""

from hermes_cli.oma_workspace.server import project


def test_campaign_projection_ignores_legacy_tool_suggestions(tmp_path):
    source = b"""id: demo
name: Demo
description: Campaign with provider options.
integrations: [instagram, x, listmonk, special-external]
integration_connections:
  instagram:
    source: composio
  special-external:
    source: external-mcp
    endpoint_id: fixture
tool_suggestions: [gmail, instagram, wordpress-com, openscreen, x, gmail, unknown-provider]
tool_plan:
  tasks:
    - task: Research relevant audiences
      connectors: [gmail, listmonk, special-external, openscreen, unknown-provider, wordpress]
integration_categories: [email, analytics, ' email ', '', 5]
"""

    campaign = project("campaigns", source, None, home=tmp_path)

    assert campaign["requiredIntegrations"] == [
        {"id": "instagram", "name": "Instagram", "slug": "instagram"},
    ]
    assert "suggestedIntegrations" not in campaign
    assert campaign["toolPlan"]["tasks"] == [{"task": "Research relevant audiences",
                                               "connectors": ["gmail", "listmonk", "special-external", "wordpress"]}]
    assert campaign["integrationCategories"] == ["email", "analytics"]
    assert not campaign["integrationConfigInvalid"]


def test_campaign_keeps_its_catalog_hints(tmp_path):
    source = b"""id: demo
integration_categories: [web search & research]
"""

    campaign = project("campaigns", source, None, home=tmp_path)
    assert campaign["integrationCategories"] == ["web search & research"]
    assert not campaign["integrationConfigInvalid"]
