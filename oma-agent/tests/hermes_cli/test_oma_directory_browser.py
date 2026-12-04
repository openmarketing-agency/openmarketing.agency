"""Run browser-directory form contracts with offline browser and public-page responses."""

import json

import pytest

from hermes_cli.oma_campaigns.directory_browser import (
    IndieLineupProvider, TheAIToolsDirProvider, TheDevToolsDirProvider, _allow_request, validate_details,
)
from hermes_cli.oma_campaigns.directory_provider import DirectoryProviderError

PRODUCT = "https://example.com/"
NAME = "Example Notes"
EMAIL = "founder@example.com"
SLUG = "example-notes"
DETAILS = {"tagline": "Share notes around the team", "description": "Notes for teams who ship.",
           "categories": ["Productivity", "SaaS"], "listing_slug": SLUG, "tags": "notes, teamwork"}
TEXT = json.dumps(DETAILS)


def _page(host):
    return f"https://{host}/product/{SLUG}/"


def _public(host):
    return "text/html", (f'<link rel="canonical" href="{_page(host)}"><h1>{NAME}</h1>'
                         f'<a href="{PRODUCT}?utm_source={host}&amp;utm_medium=referral">Visit</a>')


@pytest.mark.parametrize("provider_cls", (IndieLineupProvider, TheAIToolsDirProvider, TheDevToolsDirProvider))
def test_approved_form_is_sent_once_and_live_receipt_comes_from_public_page(tmp_path, provider_cls):
    submissions = []
    host = provider_cls.host
    responses = iter([(404, "text/html", "Unknown listing"), (200, *_public(host))])

    def read(url):
        assert url == _page(host)
        return next(responses)

    def submit_browser(venue, fields, categories):
        submissions.append((venue, fields, categories))

    provider = provider_cls(tmp_path, read_public=read, submit_browser=submit_browser)
    assert provider.submit(PRODUCT, EMAIL, NAME, TEXT) == {
        "status": "live", "submission_id": SLUG, "listing_url": _page(host),
    }
    assert submissions == [(host, {
        "website_url": PRODUCT, "name": NAME, "tagline": DETAILS["tagline"], "description": DETAILS["description"],
        "tags": DETAILS["tags"], "email": EMAIL,
    }, DETAILS["categories"])]


def test_existing_or_blocked_listing_lookup_never_sends(tmp_path):
    responses = iter([(200, "text/html", "<h1>Different product</h1>"),
                      (404, "text/html", '<form id="challenge-form">'),
                      (429, "text/plain", "")])
    provider = IndieLineupProvider(tmp_path, read_public=lambda _: next(responses),
                                  submit_browser=lambda *_: pytest.fail("Cannot submit"))
    assert provider.submit(PRODUCT, EMAIL, NAME, TEXT) == {"status": "existing"}
    for _ in range(2):
        with pytest.raises(DirectoryProviderError, match="blocked") as exc:
            provider.submit(PRODUCT, EMAIL, NAME, TEXT)
        assert exc.value.needs_action


def test_unconfirmed_send_stays_uncertain(tmp_path):
    provider = IndieLineupProvider(tmp_path, read_public=lambda _: (404, "text/html", ""), submit_browser=lambda *_: None)
    with pytest.raises(DirectoryProviderError, match="no confirmed live listing") as exc:
        provider.submit(PRODUCT, EMAIL, NAME, TEXT)
    assert exc.value.may_have_written


@pytest.mark.parametrize("change", [
    {"plan": "paid"}, {"categories": []}, {"categories": ["Other", "Other"]}, {"listing_slug": "../product"},
])
def test_requires_valid_visible_approved_fields(change):
    with pytest.raises(ValueError):
        validate_details(json.dumps({**DETAILS, **change}), PRODUCT)


def test_network_gate_only_allows_the_verify_button_and_one_free_form_post():
    host = "theaitoolsdir.com"
    submit = "https://" + host + "/submit/"
    verify = submit + "verify-badge/"
    assert _allow_request("GET", submit, host, "read", False)
    assert _allow_request("POST", verify, host, "verify", False)
    assert _allow_request("POST", submit, host, "submit", False)
    assert _allow_request("GET", "https://unpkg.com/htmx.org@2.0.4/dist/htmx.min.js", host, "read", False)
    assert not _allow_request("POST", submit, host, "verify", False)
    assert not _allow_request("POST", submit, host, "submit", True)
    assert not _allow_request("POST", submit + "?tier=paid", host, "submit", False)
    assert not _allow_request("GET", "https://checkout.stripe.com/example", host, "submit", True)
    assert not _allow_request("GET", "https://theaitoolsdir.com@127.0.0.1/submit/", host, "read", False)
