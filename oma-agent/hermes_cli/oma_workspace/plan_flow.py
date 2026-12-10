"""A campaign plan's short flow, as the workspace serves and edits it.

The team lead writes the flow next to the plan (format: the oma-campaigns skill's `references/plan-flow.md`, checked
by the campaign schema); the Console draws it on the Plan tab.
"""


def projection(data: dict) -> dict:
    """The saved flow for the Console, when the campaign has one."""
    flow = data.get("flow")
    return {"flow": flow} if isinstance(flow, dict) else {}


def drop_if_outgrown(document, plan: dict) -> None:
    """Drop the flow once a person rewrites the goals or plans it summarises; the team lead writes a new one."""
    if any(document.get(key) != plan[key] for key in ("goals", "plans")):
        document.pop("flow", None)
