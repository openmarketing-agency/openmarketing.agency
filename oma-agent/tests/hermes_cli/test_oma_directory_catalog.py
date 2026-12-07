"""Check the bundled directory research, exact lookup, and candidate matching."""

from collections import Counter
from datetime import date
from urllib.parse import urlsplit
from importlib.resources import files
import json
import re

from hermes_cli.oma_campaigns.directory_catalog import get_directory, load_catalog, match_directories
from hermes_cli.oma_campaigns.directory_routes import DIRECTORY_ROUTES
from hermes_cli.oma_campaigns.launch_catalog import get_launch, launches


def test_catalog_preserves_imported_tiers_and_only_excluded_ids():
    catalog = load_catalog()
    imported = catalog["directories"]

    assert catalog["version"] == 1
    # Six launch boards moved to the launch catalog: launches are not directory listings.
    assert Counter(row["access_tier"] for row in imported) == {"public": 30, "account": 128, "manual": 45}
    assert len(catalog["excluded"]) == 326
    ids = [row["id"] for row in catalog["directories"] + catalog["excluded"]]
    assert len(ids) == len(set(ids))
    assert all(row.keys() == {"id"} for row in catalog["excluded"])


def test_catalog_keeps_provenance_and_observed_requirements():
    for row in load_catalog()["directories"]:
        for url in (row["website"], row["submission_url"], row["evidence"]["url"]):
            if url:
                parsed = urlsplit(url)
                assert parsed.scheme in {"https", "http"}
                assert parsed.hostname and not parsed.username and not parsed.password
        assert date.fromisoformat(row["evidence"]["checked_on"])
        assert row["cost"] in {"free", "free_with_badge", "unknown"}
        assert row["agent_api"] is None or isinstance(row["agent_api"], bool)

    sourceforge = get_directory("sourceforge-net")
    assert sourceforge["access_tier"] == "account"
    assert sourceforge["captcha"] == "reCAPTCHA"
    assert "Email verification" in sourceforge["account_requirements"]
    assert get_directory("thingtesting-com")["cost"] == "unknown"


def test_lookup_and_matching_exclude_rejected_venues():
    assert get_directory("appagg-com") is None
    assert match_directories("AppAgg") == []
    assert match_directories("not-a-directory-name") == []


def test_launch_boards_live_in_the_launch_catalog_not_the_directory_catalog():
    for moved in ("toolfound-com", "saaspa-ge", "tinylaunch-com", "fazier-com", "devhunt-org", "launchon-it"):
        assert get_directory(moved) is None
    assert match_directories("Toolfound") == [] and match_directories("Fazier") == []
    ids = [entry["id"] for entry in launches()]
    assert ids == ["product-hunt", "tinylaunch", "toolfound-mcp", "saas-page", "launchonit", "devhunt", "fazier",
                   "peerlist"]
    assert all(entry["cost"] in {"free", "free_with_badge"} for entry in launches())
    assert get_launch("toolfound-mcp")["submission_url"] == "https://toolfound.com/submit"


def test_automation_metadata_identifies_the_adapter_and_verification_path():
    platforms = {row["automation"]["platform"] for row in match_directories(automated_only=True)}
    platforms |= {entry["id"] for entry in launches() if entry["route"] == "api"}
    schema = files("hermes_cli.oma_campaigns").joinpath("schemas", "publication.schema.json")
    listing = next(rule for rule in json.loads(schema.read_text())["allOf"]
                   if rule["if"]["properties"].get("kind", {}).get("const") == "directory-listing")
    assert platforms == DIRECTORY_ROUTES.keys()
    # Any catalog ID is a valid platform: adapter routes and browser-delivered directories alike.
    pattern = re.compile(listing["then"]["properties"]["platform"]["pattern"])
    assert all(pattern.fullmatch(row["id"]) for row in load_catalog()["directories"])
    assert all(pattern.fullmatch(platform) for platform in DIRECTORY_ROUTES)
    assert get_directory("azn8-com")["automation"] == {"platform": "azn8", "verification": "email"}
    assert get_directory("another-directory")["automation"] == {
        "platform": "another-directory", "verification": "website-badge",
    }
    assert "automation" not in get_directory("agentmrr-com")


def test_all_published_automation_adapters_have_the_required_entry_points(tmp_path):
    for route in DIRECTORY_ROUTES.values():
        provider = route.connect(tmp_path)
        assert all(callable(getattr(provider, action)) for action in ("mailbox", "status", "submit"))
        if route.verification in {"account-email", "domain-email"}:
            assert callable(provider.verify_from_inbox)
        if route.verifies_badge:
            assert callable(provider.verify_badge)


def test_matching_can_scope_niche_and_limit_without_mutating_the_catalog():
    matches = match_directories("tools", niche="AI-tools", limit=2)
    assert len(matches) == 2
    assert all(row["niche"] == "AI tools" for row in matches)
    assert match_directories(limit=0) == []
    assert len(match_directories(limit=999)) == 100

    matches[0]["name"] = "Changed"
    load_catalog()["directories"].clear()
    assert get_directory(matches[0]["id"])["name"] != "Changed"
