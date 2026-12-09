import json

from hermes_cli.oma_campaigns.connection_state import CONNECTORS
from hermes_cli.oma_campaigns.integrations import LOCAL_APPS, brand_candidates, integration_catalog


def _brand(tmp_path, **fields):
    path = tmp_path / "oma" / "brand" / "config.yaml"
    path.parent.mkdir(parents=True)
    path.write_text(json.dumps({"id": "acme", "name": "Acme", "description": "Makes clogs.", **fields}))
    return tmp_path


def _suggested(result):
    return {app["id"] for app in result["local_apps"] if app["suggested"]}


def test_local_apps_cover_the_local_catalog():
    local = {key for key, row in integration_catalog().items() if row.get("local")}
    assert set(LOCAL_APPS) == local == CONNECTORS


def test_brand_without_blog_newsletter_or_analytics_is_offered_local_apps(tmp_path):
    home = _brand(tmp_path, channels={"blog": {"status": "not_found"}, "newsletter": {"status": "not_found"}},
                  integrations={"google_analytics": {"status": "not_detected"}})
    result = brand_candidates(home)
    assert _suggested(result) == {"wordpress", "listmonk", "umami"}
    wordpress = next(app for app in result["local_apps"] if app["id"] == "wordpress")
    assert wordpress["name"] == "WordPress" and "no blog" in wordpress["reason"]


def test_existing_or_unchecked_channels_are_not_filled(tmp_path):
    home = _brand(
        tmp_path,
        channels={"blog": {"status": "verified", "url": "https://acme.example/blog"}},
        integrations={"google_analytics": {"status": "observed", "evidence": "research/website-integrations.md"}},
    )
    result = brand_candidates(home)
    assert _suggested(result) == set()
    reasons = {app["id"]: app["reason"] for app in result["local_apps"]}
    assert "https://acme.example/blog" in reasons["wordpress"]
    assert "hasn't been checked" in reasons["listmonk"]


def test_observed_local_only_provider_is_a_candidate(tmp_path):
    home = _brand(tmp_path, channels={"blog": {"status": "not_found"}},
                  integrations={"umami": {"status": "observed", "evidence": "research/website-integrations.md"}})
    result = brand_candidates(home)
    assert "umami" in result["candidates"] and "umami" not in result["unmapped"]
    assert _suggested(result) == {"wordpress"}


def test_missing_brand_still_lists_local_apps(tmp_path):
    result = brand_candidates(tmp_path)
    assert result["candidates"] == [] and {app["id"] for app in result["local_apps"]} == set(LOCAL_APPS)
    assert _suggested(result) == set()


def test_observed_provider_without_one_click_sign_in_is_not_a_candidate(tmp_path):
    evidence = {"status": "observed", "evidence": "research/website-integrations.md"}
    home = _brand(tmp_path, integrations={"vercel": evidence, "github": evidence, "ahrefs": evidence})
    result = brand_candidates(home)
    # GitHub has Composio-managed sign-in and Ahrefs runs on Instant; Vercel needs the operator's own credentials.
    assert result["candidates"] == ["ahrefs", "github"]
    assert result["own_credentials"] == ["vercel"] and result["unmapped"] == []
