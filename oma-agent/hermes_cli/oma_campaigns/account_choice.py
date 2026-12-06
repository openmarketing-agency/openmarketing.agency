"""Validate an explicitly selected publication destination without choosing it."""

from hermes_cli.oma_campaigns.schema import validate_record


def resolve(draft: dict) -> dict:
    """Keep a single explicit account, or leave the destination unset for a draft."""
    draft = {key: value for key, value in draft.items() if key != "account_choice"}
    if "account_options" not in draft:
        return draft

    base = {key: value for key, value in draft.items() if key not in ("account", "account_options")}
    options = draft["account_options"]
    # The stored schema also validates account lists used by older review records.
    validate_record("publication", {**base, "account_options": options, "account_choice": "choose"}, "Draft")
    if "account" not in draft:
        return base
    selected = draft["account"]
    validate_record("publication", {**base, "account": selected}, "Draft")
    account = next((option for option in options if option["id"] == selected["id"]), None)
    if account is None:
        raise ValueError("The requested account is not in the campaign's connected account options.")
    return {**base, "account": account}
