"""Validate authored records against the shared OMA JSON Schemas."""

from functools import lru_cache
from importlib.resources import files
import json
from pathlib import Path

from jsonschema import Draft202012Validator  # type: ignore[import-untyped]
from referencing import Registry, Resource

KINDS = ("brand", "playbook", "campaign", "agent", "publication")
# A plan flow saved before the overview format carried a scope, notes, step text, hand-offs and a goal with measures.
_RETIRED_FLOW_KEYS = frozenset({"scope", "notes"})
_RETIRED_STEP_KEYS = frozenset({"text", "handoff", "repeat", "milestone", "chips"})


def retired_flow_field(flow: object) -> str | None:
    """Where a saved plan flow is in the format before the overview, such as ``flow.phases.0.steps.0``."""
    if not isinstance(flow, dict):
        return None
    if _RETIRED_FLOW_KEYS & flow.keys() or isinstance(flow.get("goal"), dict):
        return "flow"
    phases = flow.get("phases") if isinstance(flow.get("phases"), list) else []
    for phase_index, phase in enumerate(phases):
        steps = phase.get("steps") if isinstance(phase, dict) and isinstance(phase.get("steps"), list) else []
        for step_index, step in enumerate(steps):
            if isinstance(step, dict) and _RETIRED_STEP_KEYS & step.keys():
                return f"flow.phases.{phase_index}.steps.{step_index}"
    return None


def retired_flow(flow: object) -> bool:
    """Whether a saved plan flow is in the format before the overview; the team lead is asked for a new one."""
    return retired_flow_field(flow) is not None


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
    if kind == "campaign" and retired_flow(record.get("flow")):
        # A campaign saved before the overview format still loads: the Console no longer reads that flow, and the
        # team lead is asked for one in the current format. A new flow is checked by plan-save, never let through.
        record = {key: value for key, value in record.items() if key != "flow"}
    if kind in ("agent", "campaign") and "mcp_servers" in record:
        raise ValueError(f"{context}: use integration_connections instead of mcp_servers in an OMA {kind} record")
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
