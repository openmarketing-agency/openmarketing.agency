"""Exercise directory delivery through native approval, the publisher task, and background recovery."""

import json

import pytest

from hermes_cli.config import atomic_config_replace, atomic_config_write
from hermes_cli.kanban_db_connect import connect_closing
from hermes_cli.kanban_db_dispatch import dispatch_once
from hermes_cli.oma_campaigns import connection_state, directory_ledger, directory_listings, publications
from hermes_cli.oma_campaigns.directory_provider import DirectoryProviderError
from hermes_cli.oma_campaigns.source import read_mapping
from hermes_cli.oma_workspace.channel_actions import ChannelActions
from tests.oma_campaign_fixtures import bundle

AUTHOR = "demo__worker"
PUBLISHER = "demo__publisher"
PRODUCT = "https://www.demo.example/"
MAILBOX = "listings@demo.example"
DRAFT = {
    "kind": "directory-listing", "platform": "toolfound-mcp", "account": {"id": MAILBOX},
    "content": {"title": "Demo", "text": "Approved software listing."},
    "target": {"id": "demo.example", "url": PRODUCT},
}


class FixtureProvider:
    def __init__(self):
        self.receipt = {"status": "missing"}
        self.submissions = []
        self.verifications = []
        self.fail_send = False
        self.mail_received = False

    def mailbox(self, address, account_id=None):
        assert address == MAILBOX
        assert account_id in {None, "ca-pinned"}
        return "ca-pinned"

    def status(self, url, submission_id=None):
        assert url == PRODUCT
        assert submission_id in {None, "submission-1"}
        return self.receipt

    def submit(self, url, email, name, description):
        self.submissions.append((url, email, name, description))
        if self.fail_send:
            raise DirectoryProviderError("Transport outcome is unknown.", may_have_written=True)
        self.receipt = {"status": "awaiting_email", "submission_id": "submission-1"}
        return self.receipt

    def verify_from_inbox(self, account_id, address, url, started_at, provider_id):
        self.verifications.append((account_id, address, url, started_at, provider_id))
        if self.mail_received:
            self.receipt = {"status": "queued", "submission_id": "submission-1"}
        return self.mail_received


@pytest.fixture
def directory_campaign(bundle):
    home, source, cli = bundle
    path = source / "campaigns/demo/config.yaml"
    atomic_config_write(path, {**read_mapping(path), "model": "provider/test-model", "mode": "approve"})
    brand = source / "brand"
    brand.mkdir()
    atomic_config_write(brand / "config.yaml", {"id": "demo", "name": "Demo", "description": "A software product",
                                                "website": {"status": "verified", "url": PRODUCT}})
    assert cli(["install", "demo"]) == 0
    assert cli(["lifecycle", "demo", "resumed"]) == 0
    binding = {"source": "composio", "integrations": ["toolfound-mcp", "gmail"]}
    config = {**read_mapping(path), "integrations": binding["integrations"], "integration_connections": {"composio": binding}}
    atomic_config_write(path, {**config, connection_state.APPLIED: connection_state.route_digest(config)})
    return home, path


def _prepare(home, payload=DRAFT):
    draft = publications.save_publication(home, "demo", AUTHOR, payload)
    publication_id = draft["id"]
    assert draft["status"] == "pending_approval"
    with pytest.raises(ValueError, match="must be approved|delivered through the browser"):
        directory_listings.start_submission(home, "demo", PUBLISHER, publication_id, 1, provider=FixtureProvider())
    approved = publications.approve_publication(home, "demo", publication_id, 1, "operator")
    with connect_closing(board="campaign-demo") as conn:
        result = dispatch_once(conn, board="campaign-demo", spawn_fn=lambda *_: None)
        assert result.spawned[0][0] == approved["task_id"]
    return publication_id


def _tick(home, provider, now):
    [attempt] = directory_ledger.due(home, now)
    directory_listings.reconcile_attempt(home, attempt, provider=provider, now=now)


def test_approved_listing_verifies_email_and_only_finishes_after_launch(directory_campaign):
    home, _ = directory_campaign
    publication_id = _prepare(home)
    provider = FixtureProvider()
    with pytest.raises(ValueError, match="assigned publication command"):
        publications.claim_publication(home, "demo", PUBLISHER, publication_id, 1)
    start = directory_listings.start_submission(home, "demo", PUBLISHER, publication_id, 1, provider=provider, now=100)
    assert start["state"] == "prepared"
    assert not {"claim_token", "connected_account_id", "mailbox"} & start.keys()
    assert not provider.submissions
    _tick(home, provider, 100)
    assert provider.submissions == [(PRODUCT, MAILBOX, "Demo", "Approved software listing.")]
    _tick(home, provider, 120)
    assert provider.verifications == [("ca-pinned", MAILBOX, PRODUCT, 100, "submission-1")]
    provider.mail_received = True
    _tick(home, provider, 165)
    provider.receipt["launch_date"] = "1970-07-01"
    _tick(home, provider, 210)
    queued = directory_listings.submission_status(home, "demo", publication_id)
    assert queued["state"] == "queued" and queued["next_check_at"] == 210 + 7 * 86400
    assert publications.get_publication(home, "demo", PUBLISHER, publication_id)["status"] == "publishing"
    [preview] = publications.list_publications(home, "demo")["publications"]
    assert preview["directory_state"] == "queued"
    provider.receipt = {"status": "live", "submission_id": "submission-1", "listing_url": "https://toolfound.com/tool/demo"}
    _tick(home, provider, 181 * 86400)
    live = publications.get_publication(home, "demo", PUBLISHER, publication_id)
    assert live["status"] == "published"
    assert live["result"]["url"] == provider.receipt["listing_url"]
    assert directory_ledger.get(home, publication_id)["claim_token"] is None


def test_lost_submission_response_never_sends_again(directory_campaign):
    home, _ = directory_campaign
    publication_id = _prepare(home)
    provider = FixtureProvider()
    provider.fail_send = True
    directory_listings.start_submission(home, "demo", PUBLISHER, publication_id, 1, provider=provider, now=100)
    with pytest.raises(DirectoryProviderError):
        _tick(home, provider, 100)
    _tick(home, provider, 280)
    _tick(home, provider, 580)
    assert len(provider.submissions) == 1
    assert directory_listings.submission_status(home, "demo", publication_id)["state"] == "unknown"
    _tick(home, provider, 3700)
    assert directory_listings.submission_status(home, "demo", publication_id)["detail"] == "submission-outcome-uncertain"
    assert publications.get_publication(home, "demo", PUBLISHER, publication_id)["status"] == "failed"


def test_existing_listing_is_not_attributed_to_the_current_revision(directory_campaign):
    home, _ = directory_campaign
    publication_id = _prepare(home)
    provider = FixtureProvider()
    provider.receipt = {"status": "live", "submission_id": "submission-1", "listing_url": "https://toolfound.com/tool/demo"}
    directory_listings.start_submission(home, "demo", PUBLISHER, publication_id, 1, provider=provider, now=100)
    _tick(home, provider, 100)
    assert not provider.submissions and not provider.verifications
    assert directory_listings.submission_status(home, "demo", publication_id)["detail"] == "existing-provider-record"
    assert publications.get_publication(home, "demo", PUBLISHER, publication_id)["status"] == "failed"


def test_disconnect_after_reservation_prevents_delivery(directory_campaign):
    home, path = directory_campaign
    publication_id = _prepare(home)
    provider = FixtureProvider()
    directory_listings.start_submission(home, "demo", PUBLISHER, publication_id, 1, provider=provider, now=100)
    config = read_mapping(path)
    atomic_config_replace(path, {**config, "integration_connections": {"toolfound-mcp": None, "gmail": None}})
    with pytest.raises(ValueError, match="Connect and sync"):
        _tick(home, provider, 100)
    assert not provider.submissions


def test_listing_requires_domain_mailbox_and_exact_host(directory_campaign):
    home, _ = directory_campaign
    with pytest.raises(ValueError, match="inbox on the product domain"):
        publications.save_publication(home, "demo", AUTHOR, {**DRAFT, "account": {"id": "maker@gmail.com"}})
    with pytest.raises(ValueError, match="target ID"):
        publications.save_publication(home, "demo", AUTHOR, {**DRAFT, "target": {**DRAFT["target"], "id": "other.example"}})


def test_azn8_uses_connected_gmail_and_publishes_only_after_verification(directory_campaign):
    home, path = directory_campaign
    config = {**read_mapping(path), "integrations": ["gmail"],
              "integration_connections": {"composio": {"source": "composio", "integrations": ["gmail"]}}}
    atomic_config_replace(path, {**config, connection_state.APPLIED: connection_state.route_digest(config)})
    mailbox = "maker@gmail.com"
    publication_id = _prepare(home, {**DRAFT, "platform": "azn8", "account": {"id": mailbox},
                                    "content": {"title": "Demo", "text": '{"tagline":"Approved tagline","description":"Product copy"}'}})

    class Provider:
        ready = False
        published = False

        def mailbox(self, address, account_id=None):
            assert address == mailbox and account_id in {None, "ca-pinned"}
            return "ca-pinned"

        def status(self, url, submission_id=None, **kwargs):
            assert url == PRODUCT
            return {"status": "missing"}

        def submit(self, url, email, name, description, *, tagline):
            assert (url, email, name, description, tagline) == (PRODUCT, mailbox, "Demo", "Product copy", "Approved tagline")
            return {"status": "awaiting_email"}

        def verify_from_inbox(self, account_id, address, url, started_at, submission_id=None):
            assert (account_id, address, url, started_at, submission_id) == ("ca-pinned", mailbox, PRODUCT, 100, None)
            return self.ready

        def publish(self, url, email, name, description, *, tagline):
            assert self.ready and not self.published
            assert (url, email, name, description, tagline) == (PRODUCT, mailbox, "Demo", "Product copy", "Approved tagline")
            self.published = True
            return {"status": "live", "submission_id": "demo", "listing_url": "https://azn8.com/listing/demo"}

    provider = Provider()
    directory_listings.start_submission(home, "demo", PUBLISHER, publication_id, 1, provider=provider, now=100)
    _tick(home, provider, 100)
    _tick(home, provider, 120)
    assert not provider.published
    provider.ready = True
    _tick(home, provider, 165)
    assert directory_listings.submission_status(home, "demo", publication_id)["state"] == "ready-to-publish"
    _tick(home, provider, 165)
    live = publications.get_publication(home, "demo", PUBLISHER, publication_id)
    assert provider.published and live["result"]["url"] == "https://azn8.com/listing/demo"


def test_another_directory_delivers_through_its_badge_route(directory_campaign):
    home, _ = directory_campaign
    exact = json.dumps({
        "tagline": "Product configuration review for software teams",
        "summary": "Track product configuration updates and review each change with the team. " * 2,
        "what_it_does": "A workspace tracks product settings and records every revision for review. " * 5,
        "who_its_for": "Software teams use it to review configuration and keep a record of approved changes. " * 2,
        "highlights": ["Review configuration", "Record each revision", "Share approvals"],
        "pricing_model": "freemium", "category": "forms-surveys", "tags": ["software", "review"],
    })
    publication_id = _prepare(home, {**DRAFT, "platform": "another-directory", "content": {"title": "Demo", "text": exact}})

    class Provider(FixtureProvider):
        def status(self, url, submission_id=None, *, email, name, description):
            assert (url, email, name, description) == (PRODUCT, MAILBOX, "Demo", exact)
            return {"status": "missing"}

        def submit(self, url, email, name, description):
            assert (url, email, name, description) == (PRODUCT, MAILBOX, "Demo", exact)
            return {"status": "live", "submission_id": "demo", "listing_url": "https://another.directory/tools/demo"}

    provider = Provider()
    directory_listings.start_submission(home, "demo", PUBLISHER, publication_id, 1, provider=provider, now=100)
    _tick(home, provider, 100)
    live = publications.get_publication(home, "demo", PUBLISHER, publication_id)
    assert live["result"]["url"] == "https://another.directory/tools/demo"
    assert not provider.verifications


def test_nowfound_confirms_from_the_connected_inbox_and_reconciles_live(directory_campaign):
    home, _ = directory_campaign
    payload = {**DRAFT, "platform": "nowfound", "content": {
        "title": "Demo", "text": '{"tagline":"Configuration reviews for software teams"}',
    }}
    publication_id = _prepare(home, payload)

    class Provider(FixtureProvider):
        def status(self, url, submission_id=None, *, email):
            assert email == MAILBOX and url == PRODUCT
            return self.receipt

        def submit(self, url, email, name, description, *, tagline):
            assert (url, email, name, description, tagline) == (
                PRODUCT, MAILBOX, "Demo", "", "Configuration reviews for software teams",
            )
            self.receipt = {"status": "awaiting_email", "submission_id": "demo"}
            return self.receipt

        def verify_from_inbox(self, account_id, address, url, started_at, provider_id):
            self.verifications.append((account_id, address, url, started_at, provider_id))
            return self.mail_received

    provider = Provider()
    directory_listings.start_submission(home, "demo", PUBLISHER, publication_id, 1, provider=provider, now=100)
    _tick(home, provider, 100)
    assert directory_listings.submission_status(home, "demo", publication_id)["state"] == "awaiting-verification"
    _tick(home, provider, 120)
    assert provider.verifications == [("ca-pinned", MAILBOX, PRODUCT, 100, "demo")]
    provider.mail_received = True
    _tick(home, provider, 165)
    assert directory_listings.submission_status(home, "demo", publication_id)["state"] == "verifying"
    provider.receipt = {"status": "live", "submission_id": "demo", "listing_url": "https://nowfound.app/launch/demo"}
    _tick(home, provider, 700)
    assert publications.get_publication(home, "demo", PUBLISHER, publication_id)["result"]["url"] == provider.receipt["listing_url"]


def test_catalog_directory_without_a_route_is_delivered_by_the_publisher_browser(directory_campaign):
    home, _ = directory_campaign
    payload = {**DRAFT, "platform": "dodopayments-com",
               "content": {"title": "Demo", "text": "Approved software listing for the directory form."}}
    publication_id = _prepare(home, payload)
    draft = publications.get_publication(home, "demo", PUBLISHER, publication_id)
    with connect_closing(board="campaign-demo") as conn:
        body = conn.execute("SELECT body FROM tasks WHERE id = ?", (draft["task_id"],)).fetchone()[0]
    assert "directory-account <directory-id> <email>" in body and "directory-inbox" in body
    assert "directory-submit" not in body
    with pytest.raises(ValueError, match="delivered through the browser"):
        directory_listings.start_submission(home, "demo", PUBLISHER, publication_id, 1, provider=FixtureProvider())
    claim = publications.claim_publication(home, "demo", PUBLISHER, publication_id, 1)
    done = publications.finish_publication(home, "demo", PUBLISHER, publication_id, 1, claim["claim_token"], {
        "provider_id": "dodopayments-com:demo", "url": "https://index.dodopayments.com/tools/demo"})
    assert done["status"] == "published"


@pytest.mark.parametrize("platform", ["not-in-catalog", "f6s-com"])
def test_unknown_or_excluded_directories_cannot_be_drafted(directory_campaign, platform):
    home, _ = directory_campaign
    with pytest.raises(ValueError, match="bundled catalog"):
        publications.save_publication(home, "demo", AUTHOR, {**DRAFT, "platform": platform})


def test_shapeless_terms_are_reviewed_even_in_yolo_mode(directory_campaign):
    home, path = directory_campaign
    atomic_config_write(path, {**read_mapping(path), "mode": "yolo"})
    payload = {**DRAFT, "platform": "shapeless-directory", "content": {
        "title": "Demo", "text": json.dumps({
            "tagline": "Configuration reviews for software teams",
            "description": "Demo records and reviews configuration changes before each software release. " * 2,
            "categories": ["developer-tools"], "pricing": "freemium",
        }),
    }}
    saved = publications.save_publication(home, "demo", AUTHOR, payload)
    assert saved["status"] == "pending_approval"
    assert saved["task_id"] is None
    assert saved["directory_terms_url"] == "https://shapelessai.com/ai-tools/terms"
    approved = publications.approve_publication(home, "demo", saved["id"], 1, "operator")
    assert approved["approval"]["source"] == "human" and approved["task_id"]


def test_long_directory_review_links_to_the_full_approval(directory_campaign):
    home, _ = directory_campaign
    draft = {**DRAFT, "content": {**DRAFT["content"], "text": DRAFT["content"]["text"] * 40}}
    publication_id = publications.save_publication(home, "demo", AUTHOR, draft)["id"]

    message = ChannelActions(home).approval(
        ("telegram", "owner"), ["review", f"demo/{publication_id}"], "https://console.example",
    )

    assert f"https://console.example/approvals/demo/{publication_id}" in message
    assert "/approval confirm" not in message
