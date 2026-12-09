"""Canonical OMA integrations and candidates from saved brand evidence."""

from functools import lru_cache
from importlib.resources import files
import json
from pathlib import Path

from hermes_cli.oma_campaigns.schema import validate_record
from hermes_cli.oma_campaigns.source import _member, read_mapping


@lru_cache(maxsize=1)
def integration_catalog() -> dict:
    resource = files("hermes_cli.oma_campaigns").joinpath("schemas", "integrations.json")
    return json.loads(resource.read_text(encoding="utf-8-sig"))


def composio_integration_ids(catalog: dict) -> set[str]:
    """Return canonical campaign IDs that have a toolkit in the Composio catalog."""
    return {key for key, row in catalog.items() if key != "composio" and row.get("composio")}


def connectable(row: dict) -> bool:
    """Whether the operator can connect a catalog tool without bringing their own credentials.

    True for an OMA local app, a Composio Instant toolkit (runs on the Composio balance), a
    toolkit with Composio-managed sign-in (``managed``, from ``managedAuth`` in Composio's public
    toolkit list), and a toolkit whose own sign-in needs no developer app (``auth``: ``none`` for
    Composio's NO_AUTH, ``dcr`` for DCR_OAUTH, where Composio registers its own OAuth client). Other
    Composio toolkits need an auth config with the operator's own credentials.
    """
    return bool(row.get("local") or row.get("instant") or row.get("managed") or row.get("auth") in ("none", "dcr"))


@lru_cache(maxsize=1)
def _integration_aliases() -> dict[str, str]:
    return {alias: key for key, row in integration_catalog().items() for alias in row.get("aliases", ())}


def canonical_integration_id(key: str) -> str:
    if key in integration_catalog():
        return key
    return _integration_aliases().get(key, key)


# What each app in OMA's local app catalog gives a brand. Keys match the catalog's `local` rows.
LOCAL_APPS = {
    "wordpress": "Blog and website, with a landing page in the brand's design",
    "ghost": "Blog with built-in members and newsletter; an alternative to WordPress",
    "listmonk": "Newsletter and mailing lists",
    "umami": "Website analytics",
    "shlink": "Short links that count clicks on links the campaign shares",
    "openscreen": "Screen recordings and product demo videos of software",
}
# Provider IDs whose observed tag means the brand's site already measures traffic.
ANALYTICS = {
    "google-analytics", "plausible", "fathom", "posthog", "mixpanel", "amplitude", "matomo",
    "simple-analytics", "heap", "segment", "umami", "cloudflare-web-analytics", "vercel-analytics",
}


def _channel_gap(record: dict, channel: str, label: str) -> tuple[bool, str]:
    found = record.get("channels", {}).get(channel, {})
    status = found.get("status", "not_checked")
    if status == "verified":
        return False, f"The brand already has a {label} at {found['url']}."
    if status == "not_found":
        return True, f"The brand has no {label}."
    return False, f"The brand's {label} hasn't been checked. Check for one before suggesting this."


def _site_checked(record: dict) -> bool:
    return any(row["status"] != "not_checked" for row in record.get("integrations", {}).values())


def local_apps(record: dict, observed: set[str]) -> list[dict]:
    """Describe the local catalog apps, suggesting the ones that fill a gap in the brand's channels."""
    blog = _channel_gap(record, "blog", "blog")
    newsletter = _channel_gap(record, "newsletter", "newsletter")
    reasons = {
        "wordpress": blog,
        "ghost": (False, "Suggest Ghost instead of WordPress only when the user prefers it. Suggest one blog app."),
        "listmonk": newsletter,
        "umami": (False, "An analytics provider was observed on the brand's site.") if observed & ANALYTICS
        else (True, "No analytics provider was observed on the brand's site.") if _site_checked(record)
        else (False, "The brand's site integrations haven't been checked. Check for analytics before suggesting this."),
        "shlink": (False, "Add it when the campaign needs to count clicks on links it shares."),
        "openscreen": (False, "Add it when the campaign makes product demo videos of a software product."),
    }
    catalog = integration_catalog()
    return [
        {"id": key, "name": catalog[key]["name"], "provides": provides,
         "suggested": reasons[key][0] and key not in observed, "reason": reasons[key][1]}
        for key, provides in LOCAL_APPS.items()
    ]


def brand_candidates(home: Path) -> dict:
    path = _member(_member(_member(home, "oma"), "brand"), "config.yaml")
    try:
        record = read_mapping(path)
    except FileNotFoundError:
        return {"candidates": [], "unmapped": [], "own_credentials": [], "local_apps": local_apps({}, set())}
    validate_record("brand", record, path)
    catalog = integration_catalog()
    aliases = {
        alias: key for key, row in catalog.items()
        for alias in (key, key.replace("-", "_"), row["composio"], *row.get("aliases", ()))
        if alias
    }
    observed = {key for key, row in record.get("integrations", {}).items() if row["status"] == "observed"}
    observed.update(row["platform"] for row in record.get("channels", {}).get("social", ())
                    if row["status"] == "verified")
    canonical = {aliases.get(key, key.replace("_", "-")) for key in observed}
    known = canonical & (composio_integration_ids(catalog) | {key for key, row in catalog.items() if row.get("local")})
    supported = {key for key in known if connectable(catalog[key])}
    return {"candidates": sorted(supported), "unmapped": sorted(canonical - known),
            "own_credentials": sorted(known - supported),
            "local_apps": local_apps(record, canonical)}
