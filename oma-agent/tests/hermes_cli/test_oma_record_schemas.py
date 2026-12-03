"""The shared OMA schemas accept YAML records and reject malformed metadata."""

import json
from importlib.resources import files
from pathlib import Path

import hermes_yaml as yaml
import pytest
from jsonschema import Draft202012Validator
from hermes_cli.oma_campaigns.schema import _validator, validate_record


def validator(kind):
    resource = files("hermes_cli.oma_campaigns").joinpath("schemas", f"{kind}.schema.json")
    schema = json.loads(resource.read_text(encoding="utf-8-sig"))
    Draft202012Validator.check_schema(schema)
    return _validator(kind)


@pytest.mark.parametrize("kind", ["brand", "playbook", "campaign", "agent"])
def test_oma_record_fixture(kind):
    fixture = Path(__file__).with_name("fixtures") / "oma_records" / f"{kind}.yaml"
    record = yaml.safe_load(fixture.read_text(encoding="utf-8-sig"))
    validator(kind).validate(record)


@pytest.mark.parametrize(("kind", "fields"), [
    ("brand", {"knowledge_base_file": "../notes.md"}),
    ("brand", {"knowledge_base_file": "docs/../notes.md"}),
    ("brand", {"website": {"status": "verified"}}),
    ("brand", {"website": {"status": "not_found", "url": "https://example.invalid"}}),
    ("brand", {"screenshots": [{"file": "screenshots/home.png"}]}),
    ("brand", {"screenshots": [{"file": "screenshots/../home.png", "source_url": "https://example.invalid"}]}),
    ("brand", {"screenshots": [{"file": "images/home.png", "source_url": "https://example.invalid"}]}),
    ("brand", {"screenshots": [{"file": "screenshots/home.html", "source_url": "https://example.invalid"}]}),
    ("brand", {"integrations": {"google_analytics": {"status": "connected"}}}),
    ("brand", {"integrations": {"google_analytics": {"status": "observed"}}}),
    ("brand", {"documentation": {"public": {"status": "verified", "url": "javascript:alert(1)"}}}),
    ("playbook", {"strategy": ["not inline"]}),
    ("campaign", {"agents": ["demo__worker"]}),
    ("campaign", {"agents": ["demo__orchestrator", "other__orchestrator"]}),
    ("campaign", {"goals": "not a list"}),
    ("campaign", {"integrations": ["google_analytics"]}),
    ("campaign", {"integrations": ["x", "x"]}),
    ("campaign", {"integration_categories": "analytics"}),
    ("campaign", {"integration_categories": ["analytics", "analytics"]}),
    ("campaign", {"integration_categories": [" "]}),
    ("campaign", {"integration_categories": [1]}),
    ("campaign", {"lifecycle_state": "running"}),
    ("campaign", {"model": 1}),
    ("agent", {"jobs": [{"id": "review", "schedule": "1d"}]}),
    ("campaign", {"mcp_servers": {"docs": {"url": "https://docs.example.invalid/mcp"}}}),
    ("agent", {"mcp_servers": {"docs": {"url": "https://docs.example.invalid/mcp"}}}),
    ("agent", {"integration_connections": {"docs": {"source": "external-mcp", "url": "https://docs.example.invalid/mcp",
                                                    "headers": {"authorization": "Bearer literal"}}}}),
    ("agent", {"available-keys": ["not a variable name"]}),
    ("agent", {"effective": {"model": "legacy-model"}}),
])
def test_schema_rejects_invalid_fields(kind, fields):
    record: dict[str, object] = {"id": "demo", "name": "Demo", "description": "Example"}
    if kind == "playbook":
        record["strategy"] = ""
    if kind == "campaign":
        record.update(orchestrator="demo__orchestrator", agents=["demo__orchestrator"])
    if kind == "agent":
        record["campaign_id"] = None
    assert not validator(kind).is_valid({**record, **fields})


def test_composio_router_connection_is_default_only_and_rejects_literal_keys():
    router = {"source": "composio", "url": "https://connect.composio.dev/mcp",
              "headers": {"x-api-key": "${COMPOSIO_API_KEY}"}}
    record = {"id": "default", "name": "Demo", "description": "Example", "campaign_id": None,
              "integration_connections": {"composio": router}}
    assert validator("agent").is_valid(record)
    assert not validator("agent").is_valid({**record, "id": "maintenance"})
    assert not validator("agent").is_valid({**record, "id": "demo__orchestrator", "campaign_id": "demo"})
    assert not validator("agent").is_valid({**record, "integration_connections": {
        "composio": {**router, "headers": {"x-api-key": "literal-key"}},
    }})


def test_legacy_fields_still_validate():
    identity = {"id": "demo", "name": "Demo", "description": "Example"}
    validator("brand").validate({**identity, "knowledge_base": "Original inline brand notes."})
    validator("playbook").validate({**identity, "strategy": "", "brand_id": "old-brand"})
    validator("campaign").validate({**identity, "version": "0.1.0", "playbook": "old-playbook",
                                    "orchestrator": "demo__orchestrator", "agents": ["demo__orchestrator"]})
    validator("agent").validate({**identity, "campaign_id": None, "version": "0.1.0",
                                 "future_hermes_section": {"new_option": True}})


def test_legacy_tool_suggestions_are_ignored_by_runtime_but_not_in_authored_schema():
    record = {"id": "demo", "name": "Demo", "description": "Example",
              "orchestrator": "demo__orchestrator", "agents": ["demo__orchestrator"],
              "integrations": ["gmail"], "integration_connections": {"gmail": {"source": "composio"}}}
    assert not validator("campaign").is_valid({**record, "tool_suggestions": ["slack"]})
    validate_record("campaign", {**record, "tool_suggestions": {"outdated": True}}, "demo")
