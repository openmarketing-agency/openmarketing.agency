"""Validate authored records against the shared OMA JSON Schemas."""

from functools import lru_cache
from importlib.resources import files
import json
from pathlib import Path

from jsonschema import Draft202012Validator  # type: ignore[import-untyped]
from referencing import Registry, Resource

KINDS = ("brand", "playbook", "campaign", "agent", "publication")
MAX_FLOW_STEPS = 12


def _flow_steps(flow: object) -> int:
    phases = flow.get("phases") if isinstance(flow, dict) else None
    if not isinstance(phases, list):
        return 0
    return sum(len(steps) for phase in phases if isinstance(phase, dict) and isinstance(steps := phase.get("steps"), list))


@lru_cache(maxsize=len(KINDS))
def _validator(kind: str) -> Draft202012Validator:
    if kind not in KINDS:
        raise ValueError(f"Expected one of: {', '.join(KINDS)}")
    schemas = files("hermes_cli.oma_campaigns").joinpath("schemas")
    schema = json.loads(schemas.joinpath(f"{kind}.schema.json").read_text(encoding="utf-8-sig"))
    if kind != "agent":
        return Draft202012Validator(schema)
    campaign = json.loads(schemas.joinpath("campaign.schema.json").read_text(encoding="utf-8-sig"))
    return Draft202012Validator(schema, registry=Registry().with_resource("urn:oma:campaign", Resource.from_contents(campaign)))


def validate_record(kind: str, record: dict, context: str | Path) -> None:
    if kind == "campaign" and "tool_suggestions" in record:
        # Older saved campaigns may contain this retired field. It no longer affects validation or routing.
        record = {key: value for key, value in record.items() if key != "tool_suggestions"}
    if kind == "campaign" and record.get("installation_state") == "installed" and "analytics_datasets" in record:
        # Keep installed PR #55 records usable without reading or rewriting the retired setting.
        record = {key: value for key, value in record.items() if key != "analytics_datasets"}
    if kind in ("agent", "campaign") and "mcp_servers" in record:
        raise ValueError(f"{context}: use integration_connections instead of mcp_servers in an OMA {kind} record")
    if kind == "campaign" and _flow_steps(record.get("flow")) > MAX_FLOW_STEPS:
        # JSON Schema can't count across phases; the Console draws at most this many cards.
        raise ValueError(f"{context}: invalid OMA campaign flow.phases (more than {MAX_FLOW_STEPS} steps in all)")
    if kind == "agent" and "effective" in record:
        raise ValueError(f"{context}: invalid OMA agent effective; remove this retired generated section")
    error = next(_validator(kind).iter_errors(record), None)
    if error is not None:
        # Validator messages can include entire sections, including credential values.
        field = ".".join(map(str, error.absolute_path)) or "record"
        if error.validator == "required":
            missing = ", ".join(key for key in error.validator_value if key not in error.instance)
            raise ValueError(f"{context}: invalid OMA {kind} {field} (missing: {missing})")
        raise ValueError(f"{context}: invalid OMA {kind} {field} ({error.validator})")
