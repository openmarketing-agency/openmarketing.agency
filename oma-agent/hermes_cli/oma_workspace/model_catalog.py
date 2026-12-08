"""Provider and model choices for OMA's agents, from this installation's Hermes.

Rows come from the dashboard's ``/api/model/options`` and ``/api/providers/oauth``, so Console offers
exactly the providers, models and account sign-ins the bundled Hermes supports. Hermes'
``custom_providers:`` rows are offered as OMA custom endpoints: other profiles do not share the
default profile's provider list, so ``provider: custom`` plus the endpoint is what every profile
can resolve."""

from urllib.parse import urlencode

from .dashboard import request_local_dashboard
from .errors import WorkspaceError

PATH = "/workspace/agents/model-catalog"
CUSTOM = "custom"
MODEL_KEY = "HERMES_MODEL_API_KEY"
MAX_MODELS = 500
CUSTOM_ROW = {
    "id": CUSTOM, "name": "Custom OpenAI-compatible endpoint", "provider": CUSTOM, "auth": "api_key",
    "signedIn": False, "canSignIn": False, "models": [], "needsBaseUrl": True, "baseUrl": "",
}


def credential_env(provider) -> str | None:
    """The variable an API-key provider's Hermes runtime reads; None for account or keyless providers."""
    if provider == CUSTOM:
        return MODEL_KEY
    if provider == "openrouter":  # intentionally outside the native auth registry
        return "OPENROUTER_API_KEY"
    from hermes_cli.auth import PROVIDER_REGISTRY

    config = PROVIDER_REGISTRY.get(provider) if isinstance(provider, str) else None
    if config and config.auth_type == "api_key" and config.api_key_env_vars:
        return config.api_key_env_vars[0]
    return None


def account_provider(provider) -> bool:
    """True when Hermes authenticates this provider with an account sign-in rather than a key."""
    from hermes_cli.auth import PROVIDER_REGISTRY

    config = PROVIDER_REGISTRY.get(provider) if isinstance(provider, str) else None
    return bool(config and config.auth_type != "api_key")


# Claude Code setup-tokens (`claude setup-token`); Hermes sends these as subscription OAuth.
CLAUDE_TOKEN_PREFIX = "sk-ant-oat"


def check_claude_token(model, value) -> None:
    """Refuse a Claude subscription token unless the model is Anthropic on its own endpoint.

    Elsewhere Hermes keeps the configured endpoint and hands it the credential (a third-party
    Anthropic-compatible gateway gets it as ``x-api-key``), so the token would leave Anthropic."""
    if not isinstance(value, str) or not value.strip().startswith(CLAUDE_TOKEN_PREFIX):
        return
    from agent.anthropic_credentials import is_native_anthropic_host

    model = model if isinstance(model, dict) else {}
    if model.get("provider") != "anthropic" or not is_native_anthropic_host(model.get("base_url")):
        raise WorkspaceError(422, "A Claude token only works with the Anthropic provider on Anthropic’s "
                                  "own endpoint. Clear the base URL or use an API key.")


def staged_credential(home, provider, *, set_key: bool) -> str | None:
    """The variable a newly entered key is staged under, after checking the provider can use it.

    Account providers take no key and must already be signed in on the default profile, whose
    auth.json the other profiles read as their fallback store."""
    key_env = credential_env(provider)
    if set_key and key_env is None:
        raise WorkspaceError(422, "This provider signs in with an account, not an API key.")
    if account_provider(provider) and not signed_in(home, provider):
        raise WorkspaceError(422, "Sign in to this provider in Settings before choosing it.")
    return key_env if set_key else None


def _rows(home, path, *, timeout) -> list[dict]:
    status, payload = request_local_dashboard(home, path, timeout=timeout)
    rows = payload.get("providers") if isinstance(payload, dict) else None
    if status != 200 or not isinstance(rows, list):
        raise WorkspaceError(502, "The agent dashboard returned an invalid provider list.")
    return [row for row in rows if isinstance(row, dict)]


def _cards(home) -> dict[str, dict]:
    return {card["id"]: card for card in _rows(home, "/api/providers/oauth", timeout=10)
            if isinstance(card.get("id"), str)}


def _logged_in(card) -> bool:
    status = card.get("status") if card else None
    return bool(isinstance(status, dict) and status.get("logged_in"))


def signed_in(home, provider) -> bool:
    return _logged_in(_cards(home).get(provider))


def device_sign_in(home, provider) -> bool:
    card = _cards(home).get(provider)
    return bool(card and card.get("flow") == "device_code")


def _auth(slug: str, row: dict, card: dict | None) -> str:
    # The dashboard hints ``auth_type`` only on unconfigured rows, so a signed-in account provider
    # arrives without one; the registry knows its kind either way.
    if not account_provider(slug) and row.get("auth_type", "api_key") == "api_key":
        return "api_key" if credential_env(slug) else "keyless"
    if card is not None and (card.get("flow") == "device_code" or _logged_in(card)):
        return "account"
    return "unsupported"


def _models(slug: str, row: dict, *, fallback: bool) -> list[str]:
    models = [model for model in row.get("models") or [] if isinstance(model, str) and model]
    if not models and fallback:
        from hermes_cli.models import static_catalog

        models = list(static_catalog(slug))
    return models[:MAX_MODELS]


def _custom_row(slug: str, row: dict) -> dict | None:
    base_url = row.get("api_url")
    if not isinstance(base_url, str) or not base_url.strip():
        return None
    # Plain-HTTP local endpoints stay listed; the save explains the HTTPS requirement.
    return {**CUSTOM_ROW, "id": slug, "name": str(row.get("name") or slug),
            "models": _models(slug, row, fallback=False), "baseUrl": base_url.strip()}


def _named_row(slug: str, row: dict, card: dict | None) -> dict:
    auth = _auth(slug, row, card)
    return {
        "id": slug, "name": str(row.get("name") or slug), "provider": slug, "auth": auth,
        "signedIn": auth == "account" and _logged_in(card),
        "canSignIn": auth == "account" and bool(card) and card.get("flow") == "device_code",
        "models": _models(slug, row, fallback=True), "needsBaseUrl": False, "baseUrl": "",
    }


def catalog(home, *, refresh: bool = False) -> dict:
    """``refresh`` asks the dashboard to rediscover models live (after a sign-in, or on request);
    a normal read serves its cache, which holds only the offline list until the first warm-up."""
    cards = _cards(home)
    query = urlencode({"include_unconfigured": "true", **({"refresh": "true"} if refresh else {})})
    providers, custom = [], []
    for row in _rows(home, "/api/model/options?" + query, timeout=45 if refresh else 20):
        slug = row.get("slug")
        if not isinstance(slug, str) or not slug or slug == CUSTOM:
            continue
        if row.get("is_user_defined"):
            if entry := _custom_row(slug, row):
                custom.append(entry)
        else:
            providers.append(_named_row(slug, row, cards.get(slug)))
    return {"providers": [*providers, *custom, CUSTOM_ROW]}
