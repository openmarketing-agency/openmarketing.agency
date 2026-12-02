"""Check which saved provider suggestions and hints the campaign workspace exposes."""

from hermes_cli.oma_workspace.server import project


def test_optional_tool_suggestions_are_separate_from_selected_integrations(tmp_path):
    source = b"""id: demo
name: Demo
description: Campaign with provider options.
integrations: [instagram, x]
integration_connections:
  instagram:
    source: composio
tool_suggestions: [gmail, instagram, listmonk, x, gmail, unknown-provider]
integration_categories: [email, analytics, ' email ', '', 5]
"""

    campaign = project("campaigns", source, None, home=tmp_path)

    assert campaign["requiredIntegrations"] == [
        {"id": "instagram", "name": "Instagram", "slug": "instagram"},
    ]
    assert campaign["suggestedIntegrations"] == [
        {"id": "gmail", "name": "Gmail", "slug": "gmail"},
        {"id": "listmonk", "name": "Listmonk", "slug": None, "local": True},
    ]
    assert campaign["integrationCategories"] == ["email", "analytics"]
    assert not campaign["integrationConfigInvalid"]


def test_legacy_campaign_without_suggestions_keeps_its_discovery_hints(tmp_path):
    source = b"""id: demo
integration_categories: [web search & research]
"""

    campaign = project("campaigns", source, None, home=tmp_path)

    assert campaign["suggestedIntegrations"] == []
    assert campaign["integrationCategories"] == ["web search & research"]
    assert not campaign["integrationConfigInvalid"]
