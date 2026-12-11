"""Exercise directory delivery through native approval, the publisher task, and background recovery."""

import json

import pytest

from hermes_cli.config import atomic_config_replace, atomic_config_write
from hermes_cli import kanban_db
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
    # Read once at import: a release time this fresh means "submit as soon as approved".
    "scheduled_at": publications._now(),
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
    approved = publications.approve_publication(home, "demo", publication_id, 1, "operator",
                                                schedule_version=draft["schedule_version"])
    with connect_closing(board="campaign-demo") as conn:
        # The publisher ends each card after its delivery; one card per profile runs at a time.
        for card in kanban_db.list_tasks(conn, status="running", assignee=PUBLISHER):
            assert kanban_db.complete_task(conn, card.id, summary="Done.", expected_run_id=card.current_run_id)
        result = dispatch_once(conn, board="campaign-demo", spawn_fn=lambda *_: None)
        assert [task for task, assignee, *_ in result.spawned if assignee == PUBLISHER] == [approved["task_id"]]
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
    status = directory_listings.submission_status(home, "demo", publication_id)
    assert status["detail"] == "existing-provider-record"
    assert status["listing_url"] == "https://toolfound.com/tool/demo"
    publication = publications.get_publication(home, "demo", PUBLISHER, publication_id)
    assert publication["status"] == "failed"
    assert publication["result"] == {
        "error": "Already listed on Toolfound: https://toolfound.com/tool/demo. "
                 "OMA skipped this directory and did not submit again.",
        "next_step": "already_listed",
    }


def test_existing_listing_without_a_link_is_still_skipped(directory_campaign):
    home, _ = directory_campaign
    publication_id = _prepare(home)
    provider = FixtureProvider()
    provider.receipt = {"status": "existing"}
    directory_listings.start_submission(home, "demo", PUBLISHER, publication_id, 1, provider=provider, now=100)
    _tick(home, provider, 100)
    assert not provider.submissions
    result = publications.get_publication(home, "demo", PUBLISHER, publication_id)["result"]
    assert result["next_step"] == "already_listed" and result["error"].startswith("Already listed on Toolfound.")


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



def test_a_directory_account_omas_password_cannot_open_is_answered_in_approvals(directory_campaign, tmp_path,
                                                                                monkeypatch):
    home, path = directory_campaign
    private = tmp_path / "private"
    private.mkdir(mode=0o700)
    monkeypatch.setenv("OMA_CONNECTOR_PRIVATE_DIR", str(private))
    config = {**read_mapping(path), "integrations": ["gmail"],
              "integration_connections": {"composio": {"source": "composio", "integrations": ["gmail"]}}}
    atomic_config_replace(path, {**config, connection_state.APPLIED: connection_state.route_digest(config)})
    mailbox = "maker@gmail.com"
    publication_id = _prepare(home, {**DRAFT, "platform": "azn8", "account": {"id": mailbox},
                                    "content": {"title": "Demo", "text": '{"tagline":"Approved tagline","description":"Copy"}'}})

    class Provider(FixtureProvider):
        def mailbox(self, address, account_id=None):
            return "ca-pinned"

        def status(self, url, submission_id=None, **kwargs):
            return {"status": "missing"}

        def submit(self, url, email, name, description, *, tagline):
            raise DirectoryProviderError("AZN8 already has an account for maker@gmail.com, and OMA doesn't know its "
                                         "password.", needs_action=True, next_step="account_password")

    provider = Provider()
    directory_listings.start_submission(home, "demo", PUBLISHER, publication_id, 1, provider=provider, now=100)
    _tick(home, provider, 100)
    waiting = publications.get_publication(home, "demo", PUBLISHER, publication_id)
    assert waiting["status"] == "failed" and waiting["result"]["next_step"] == "account_password"
    asked = publications.listing_account(home, "demo", publication_id)
    assert asked["needs_password"] and asked["account"] is None

    with pytest.raises(publications.PublicationError, match="Enter the password, or choose a reset"):
        publications.answer_account(home, "demo", publication_id, 1, "operator", "pw", reset=True)
    reopened = publications.answer_account(home, "demo", publication_id, 1, "operator", "Their-Password-1")
    assert reopened["revision"] == 2 and reopened["status"] == "approved"
    shown = publications.listing_account(home, "demo", publication_id)["account"]
    assert (shown["password"], shown["origin"]) == ("Their-Password-1", "you")
    # The blocked attempt is released, so the reopened revision is reserved and sent again.
    assert directory_ledger.get(home, publication_id) is None
    with pytest.raises(publications.PublicationError, match="not waiting for an account password"):
        publications.answer_account(home, "demo", publication_id, 2, "operator", reset=True)

    from hermes_cli.oma_workspace.server import WorkspaceError, campaign_listing_account
    root = home / "oma"
    assert campaign_listing_account(root, "demo", publication_id)["account"]["password"] == "Their-Password-1"
    for request in ({"revision": 2, "approver": "operator"}, {"revision": 2, "approver": "operator", "password": "x",
                                                              "reset": True}, {"revision": 2, "approver": "o", "extra": 1}):
        with pytest.raises(WorkspaceError, match="Enter the password, or choose a reset"):
            campaign_listing_account(root, "demo", publication_id, request)
    with pytest.raises(WorkspaceError, match="not waiting for an account password"):
        campaign_listing_account(root, "demo", publication_id, {"revision": 2, "approver": "operator", "reset": True})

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



def test_a_sent_badge_listing_waits_for_the_directorys_badge_check(directory_campaign):
    """IndieLineup-style free listings go live when the directory finds the badge, up to 21 days after the form."""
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
        def status(self, url, submission_id=None, **_):
            return self.receipt

        def submit(self, url, email, name, description):
            self.submissions.append(url)
            raise DirectoryProviderError("The sent form has no confirmed live listing yet.", may_have_written=True)

    provider = Provider()
    directory_listings.start_submission(home, "demo", PUBLISHER, publication_id, 1, provider=provider, now=100)
    with pytest.raises(DirectoryProviderError):
        _tick(home, provider, 100)
    _tick(home, provider, 280)
    for now in (3700, 2 * 86400, 20 * 86400):
        _tick(home, provider, now)
        state = directory_listings.submission_status(home, "demo", publication_id)
        assert (state["state"], state["detail"]) == ("unknown", "awaiting-directory-badge-check")
        assert publications.get_publication(home, "demo", PUBLISHER, publication_id)["status"] == "publishing"
    assert directory_listings.submission_status(home, "demo", publication_id)["next_check_at"] == 21 * 86400
    [preview] = publications.list_publications(home, "demo")["publications"]
    assert preview["directory_detail"] == "awaiting-directory-badge-check"
    assert preview["directory_sent_at"] == "1970-01-01T00:01:40+00:00"
    assert preview["directory_next_check_at"] == "1970-01-22T00:00:00+00:00"
    directory_listings.note_failed_check(home, publication_id)
    directory_listings.note_failed_check(home, publication_id)
    assert directory_listings.submission_status(home, "demo", publication_id)["detail"] == "check-failed-2"
    assert provider.submissions == [PRODUCT]
    _tick(home, provider, 22 * 86400)
    failed = publications.get_publication(home, "demo", PUBLISHER, publication_id)
    assert failed["status"] == "failed" and failed["result"]["next_step"] == "manual"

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


def _browser_listing_needs(home, platform, questions):
    payload = {**DRAFT, "platform": platform,
               "content": {"title": "Demo", "text": "Approved software listing for the directory form."}}
    publication_id = _prepare(home, payload)
    claim = publications.claim_publication(home, "demo", PUBLISHER, publication_id, 1)
    result = {"error": f"{platform} needs more brand details.", "next_step": "needs_input"}
    return publications.finish_publication(home, "demo", PUBLISHER, publication_id, 1, claim["claim_token"],
                                           {**result, "questions": questions} if questions else result)


def test_missing_form_details_are_asked_once_and_requeue_every_listing_they_unblock(directory_campaign):
    home, _ = directory_campaign
    founded, city = "Founding date (month and year)", "Company city and country"
    with pytest.raises(publications.PublicationError, match="needs_input with a questions list"):
        _browser_listing_needs(home, "dodopayments-com", None)
    first = _browser_listing_needs(home, "tracxn-com", [founded])
    second = _browser_listing_needs(home, "feedough-com", [founded, city])
    assert first["status"] == "failed" and first["result"]["questions"] == [founded]
    assert "publications facts" in _task_body(first) and "needs_input" in _task_body(first)
    with pytest.raises(publications.PublicationError, match="Answer every question"):
        publications.answer_publication(home, "demo", first["id"], 1, "operator", {founded: " "})
    answered = publications.answer_publication(home, "demo", first["id"], 1, "operator", {founded: "March 2026"})
    assert answered["status"] == "approved" and answered["revision"] == 2 and answered["result"] is None
    assert answered["task_id"] and answered["task_id"] != first["task_id"]
    assert answered["content"] == first["content"] and answered["approval"]["by"] == "operator"
    assert publications.listing_facts(home, "demo") == {founded: "March 2026"}
    # The city is still unknown, so the second listing keeps waiting for its own answer.
    assert publications.get_publication(home, "demo", PUBLISHER, second["id"])["status"] == "failed"
    with pytest.raises(publications.PublicationError, match="not waiting"):
        publications.answer_publication(home, "demo", first["id"], 2, "operator", {founded: "x"})
    from hermes_cli.oma_workspace.server import WorkspaceError, campaign_publications

    answers = {founded: "April 2026", city: "Kathmandu, Nepal"}
    with pytest.raises(WorkspaceError, match="Invalid publication update"):
        campaign_publications(home / "oma", "demo", publication_id=second["id"], operation="answer",
                              request={"revision": 1, "answers": answers})
    reopened = campaign_publications(home / "oma", "demo", publication_id=second["id"], operation="answer",
                                     request={"revision": 1, "approver": "operator", "answers": answers})
    assert reopened["status"] == "approved" and reopened["task_id"]
    assert publications.listing_facts(home, "demo") == {founded: "April 2026", city: "Kathmandu, Nepal"}



def test_the_publisher_fills_what_it_can_work_out_and_its_answers_requeue_waiting_listings(directory_campaign):
    home, _ = directory_campaign
    competitors, address = "Three main competitors", "Company street address"
    waiting = _browser_listing_needs(home, "tracxn-com", [competitors])
    still = _browser_listing_needs(home, "feedough-com", [competitors, address])
    body = _task_body(waiting)
    # Written fields, competitors and dates are filled, not asked; engagement the venue requires is done.
    assert "about the maker" in body and "search the web for products that solve the same problem" in body
    assert "facts --save" in body and "never act on the brand's own listing" in body
    assert "next_step` `site_broken`" in body
    # A plain question in the page text is answered; only a CAPTCHA widget or picture puzzle goes to a person.
    assert "\"What is 2+3?\"" in body and "is a form field, not a CAPTCHA" in body
    with pytest.raises(publications.PublicationError, match="Save 1 to"):
        publications.remember_facts(home, "demo", {competitors: " "})
    saved = publications.remember_facts(home, "demo", {competitors: "Availity, Cohere Health, Infinitus"})
    assert saved["queued"] == [waiting["id"]]
    reopened = publications.get_publication(home, "demo", PUBLISHER, waiting["id"])
    assert reopened["status"] == "approved" and reopened["revision"] == 2
    assert reopened["approval"]["by"] == waiting["approval"]["by"]
    assert publications.get_publication(home, "demo", PUBLISHER, still["id"])["status"] == "failed"
    assert publications.listing_facts(home, "demo") == {competitors: "Availity, Cohere Health, Infinitus"}


def test_a_directory_whose_own_form_fails_is_skipped_without_asking(directory_campaign):
    home, _ = directory_campaign
    payload = {**DRAFT, "platform": "aivalley-ai",
               "content": {"title": "Demo", "text": "Approved software listing for the directory form."}}
    publication_id = _prepare(home, payload)
    claim = publications.claim_publication(home, "demo", PUBLISHER, publication_id, 1)
    publications.finish_publication(home, "demo", PUBLISHER, publication_id, 1, claim["claim_token"], {
        "error": "AI Valley's form fails to send mail on every try", "next_step": "site_broken"})
    from hermes_cli.oma_campaigns import directory_existing

    assert directory_existing.skipped(home, "demo", "aivalley-ai")["skipped"] == "broken"
    with pytest.raises(publications.PublicationError, match="OMA skips"):
        publications.save_publication(home, "demo", AUTHOR, payload)


def test_captcha_directories_are_tried_first_and_wait_for_the_end_only_after_failing(directory_campaign):
    from hermes_cli.oma_campaigns import directory_existing

    home, _ = directory_campaign
    # By default a CAPTCHA the publisher can't clear goes to a person in the live tab; this campaign chose to wait.
    assert publications.captcha_directories(home, "demo") == "ask"
    publications.set_captcha_directories(home, "demo", "skip")
    assert publications.captcha_directories(home, "demo") == "skip"
    # The catalog says OpenAlternative shows a Turnstile: it is still drafted, since the publisher clears CAPTCHAs.
    checked = {row["directory"]: row for row in directory_existing.check(home, "demo", ["openalternative-co"])}
    assert checked["openalternative-co"].get("skipped") is None
    # The task tells the publisher to clear the CAPTCHA itself; only a form it could not clear is left for later.
    payload = {**DRAFT, "platform": "tracxn-com",
               "content": {"title": "Demo", "text": "Approved software listing for the directory form."}}
    publication_id = _prepare(home, payload)
    body = _task_body(publications.get_publication(home, "demo", PUBLISHER, publication_id))
    assert "`captcha_only`" in body and "person-step" not in body and "2+3" in body
    assert "never solve" not in body and "browser_vision" in body and "CAPSOLVER" not in body
    assert body.index("new Camofox tab") < body.index("`captcha_only`")
    assert "person-step" in publications._task_body("a" * 32, 1, web_listing=True)
    # Directory listings and launch boards both work in Camofox, with the same CAPTCHA steps.
    for card in (publications._web_listing_body("a" * 32, 1), publications._web_launch_body("a" * 32, 1, "peerlist")):
        assert publications.CAMOFOX_BROWSER_GUIDANCE in card and "browser_vision" in card and "CAPSOLVER" not in card
        assert "click its checkbox in Camofox" in card
        # Clearing it is part of the job: a fresh tab and a later second round come before any person or skip.
        assert "not a reason to stop" in card and "new Camofox tab" in card
        assert card.index("Retrying the CAPTCHA on") < card.index("Only when the second round fails")
    claim = publications.claim_publication(home, "demo", PUBLISHER, publication_id, 1)
    publications.finish_publication(home, "demo", PUBLISHER, publication_id, 1, claim["claim_token"], {
        "error": "Tracxn needs a person for its CAPTCHA: reCAPTCHA", "next_step": "captcha_only"})
    assert directory_existing.skipped(home, "demo", "tracxn-com")["skipped"] == "captcha"

    # The person says yes at the end: the directory can be listed again and the stopped listing is queued.
    with pytest.raises(publications.PublicationError, match="skip or ask"):
        publications.set_captcha_directories(home, "demo", "solve")
    opted = publications.set_captcha_directories(home, "demo", "ask")
    assert set(opted["cleared"]) == {"tracxn-com"} and opted["queued"] == [publication_id]
    assert publications.captcha_directories(home, "demo") == "ask"
    again = publications.get_publication(home, "demo", PUBLISHER, publication_id)
    assert again["status"] == "approved" and again["revision"] == 2
    body = _task_body(again)
    assert "person-step" in body and "`captcha_only`" not in body
    assert directory_existing.check(home, "demo", ["openalternative-co"])[0].get("skipped") is None


def test_a_saas_page_listing_leaves_the_key_to_oma(directory_campaign):
    home, _ = directory_campaign
    body = publications._task_body("a" * 32, 1, directory_listing=True, listing_platform="saas-page")
    assert "creates the key" in body and "launch-saas-page-key" not in body and "directory-submit" in body
    other = publications._task_body("a" * 32, 1, directory_listing=True, listing_platform="curlship")
    assert "SaaS Page" not in other

def _task_body(publication):
    with connect_closing(board="campaign-demo") as conn:
        return conn.execute("SELECT body FROM tasks WHERE id = ?", (publication["task_id"],)).fetchone()[0]


@pytest.mark.parametrize("platform", ["not-in-catalog", "f6s-com"])
def test_unknown_or_excluded_directories_cannot_be_drafted(directory_campaign, platform):
    home, _ = directory_campaign
    with pytest.raises(ValueError, match="directory-add"):
        publications.save_publication(home, "demo", AUTHOR, {**DRAFT, "platform": platform})


@pytest.mark.parametrize("url, expected", [("https://www.futuretools.io/", "futuretools-io"),
                                           ("https://newtools.site/", "newtools-site")])
def test_any_directory_can_be_added_and_then_listed_through_the_browser(directory_campaign, url, expected):
    from hermes_cli.oma_campaigns import directory_catalog, directory_web

    home, _ = directory_campaign
    with pytest.raises(ValueError, match="public https"):
        directory_catalog.add_directory("http://newtools.site/")
    # futuretools-io is on the catalog's excluded list; adding it is a deliberate choice to list there.
    entry = directory_catalog.add_directory(url, submission_url=url + "submit", notes="Free listing; needs an account")
    assert entry["id"] == expected and entry["added"] is True and entry["submission_url"] == url + "submit"
    assert directory_web.web_directory(expected)["name"] == entry["name"]
    assert directory_catalog.add_directory(url)["id"] == expected  # adding again keeps one entry
    payload = {**DRAFT, "platform": expected,
               "content": {"title": "Demo", "text": "Approved software listing for the directory form."}}
    publication_id = _prepare(home, payload)
    body = _task_body(publications.get_publication(home, "demo", PUBLISHER, publication_id))
    assert "directory-account <directory-id> <email>" in body
    # A catalog directory is never shadowed by an addition.
    assert directory_catalog.add_directory("https://dodopayments.com/")["niche"] != "Added by a campaign"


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
    approved = publications.approve_publication(home, "demo", saved["id"], 1, "operator",
                                                schedule_version=saved["schedule_version"])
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


def _claimed_browser_listing(home, platform="tracxn-com"):
    payload = {**DRAFT, "platform": platform,
               "content": {"title": "Demo", "text": "Approved software listing for the directory form."}}
    publication_id = _prepare(home, payload)
    return publication_id, publications.claim_publication(home, "demo", PUBLISHER, publication_id, 1)["claim_token"]


def test_a_captcha_waits_in_the_open_tab_until_a_person_presses_done(directory_campaign):
    from hermes_cli.oma_workspace.server import WorkspaceError, campaign_publications

    home, _ = directory_campaign
    publication_id, token = _claimed_browser_listing(home)
    page = "https://tracxn.com/submit"
    with pytest.raises(publications.PublicationError, match="does not own"):
        publications.ask_person(home, "demo", PUBLISHER, publication_id, 1, "0" * 32, page, "Solve it.", wait=0)
    with pytest.raises(publications.PublicationError, match="http"):
        publications.ask_person(home, "demo", PUBLISHER, publication_id, 1, token, "file:///etc", "Solve it.", wait=0)
    with pytest.raises(WorkspaceError, match="not waiting for you"):
        campaign_publications(home / "oma", "demo", publication_id=publication_id, operation="person-done",
                              request={"revision": 1, "approver": "operator"})
    reason = "Solve the CAPTCHA on Tracxn, then press Done"
    waiting = publications.ask_person(home, "demo", PUBLISHER, publication_id, 1, token, page, reason, wait=0)
    assert waiting["status"] == "waiting"
    shown = publications.get_publication(home, "demo", PUBLISHER, publication_id)
    assert shown["person_step"]["url"] == page and shown["person_step"]["reason"] == reason
    assert publications.active_person_step(home, "demo", publication_id)["url"] == page
    done = campaign_publications(home / "oma", "demo", publication_id=publication_id, operation="person-done",
                                 request={"revision": 1, "approver": "operator"})
    assert done["person_step"]["done_by"] == "operator"
    assert publications.active_person_step(home, "demo", publication_id) is None
    sleeps = []
    assert publications.ask_person(home, "demo", PUBLISHER, publication_id, 1, token, page, reason,
                                   sleep=sleeps.append) == {"status": "done", "done_by": "operator"}
    assert sleeps == [] and "person_step" not in publications.get_publication(home, "demo", PUBLISHER, publication_id)
    publications.ask_person(home, "demo", PUBLISHER, publication_id, 1, token, page, reason, wait=0)
    finished = publications.finish_publication(home, "demo", PUBLISHER, publication_id, 1, token,
                                               {"provider_id": "tracxn-com:demo"})
    assert finished["status"] == "published" and "person_step" not in finished


def test_the_live_tab_takes_clicks_text_and_keys_only_while_a_person_is_asked(directory_campaign, monkeypatch):
    from hermes_cli.oma_campaigns import directory_live
    from hermes_cli.oma_workspace.server import WorkspaceError, campaign_live_browser

    home, _ = directory_campaign
    publication_id, token = _claimed_browser_listing(home)
    with pytest.raises(WorkspaceError, match="not waiting for you"):
        campaign_live_browser(home / "oma", "demo", publication_id)
    publications.ask_person(home, "demo", PUBLISHER, publication_id, 1, token, "https://tracxn.com/submit",
                            "Solve the CAPTCHA on Tracxn, then press Done", wait=0)
    # This test drives the user's-Chrome path; OMA's own Camofox is the default (next test).
    monkeypatch.setattr(directory_live, "real_browser", lambda *_: True)
    with pytest.raises(WorkspaceError, match="Chrome window isn't open"):
        campaign_live_browser(home / "oma", "demo", publication_id)
    calls = []

    class FakePage:
        def __init__(self, socket_url):
            assert socket_url == "ws://127.0.0.1:9/devtools/page/1"

        def __enter__(self):
            return self

        def __exit__(self, *_):
            pass

        def call(self, method, params=None):
            calls.append((method, params))
            if method == "Page.getLayoutMetrics":
                return {"cssVisualViewport": {"clientWidth": 800, "clientHeight": 600}}
            if method == "Page.captureScreenshot":
                return {"data": "AAAA"}
            if method == "Runtime.evaluate":
                return {"result": {"value": "https://tracxn.com/submit"}}
            return {}

    monkeypatch.setattr(directory_live, "_page_socket", lambda *_: "ws://127.0.0.1:9/devtools/page/1")
    monkeypatch.setattr(directory_live, "_Page", FakePage)
    seen = campaign_live_browser(home / "oma", "demo", publication_id)
    assert seen["image"] == "data:image/jpeg;base64,AAAA" and (seen["width"], seen["height"]) == (800, 600)
    campaign_live_browser(home / "oma", "demo", publication_id, {"type": "click", "x": 40, "y": 50.5})
    assert [params["type"] for method, params in calls if method == "Input.dispatchMouseEvent"] == [
        "mouseMoved", "mousePressed", "mouseReleased"]
    campaign_live_browser(home / "oma", "demo", publication_id, {"type": "text", "text": "hello"})
    campaign_live_browser(home / "oma", "demo", publication_id, {"type": "key", "key": "Enter"})
    assert ("Input.insertText", {"text": "hello"}) in calls
    assert [params["type"] for method, params in calls if method == "Input.dispatchKeyEvent"] == ["keyDown", "keyUp"]
    for bad in ({"type": "click", "x": 900, "y": 1}, {"type": "key", "key": "F12"}, {"type": "eval", "code": "1"},
                {"type": "text", "text": "x" * 501}):
        with pytest.raises(WorkspaceError):
            campaign_live_browser(home / "oma", "demo", publication_id, bad)
    assert directory_live._same_site("www.tracxn.com", "tracxn.com")
    assert not directory_live._same_site("tracxn.com.evil.example", "tracxn.com")


def test_the_publisher_can_switch_to_the_users_chrome_sign_ins_and_back(directory_campaign):
    from hermes_cli.oma_workspace.server import WorkspaceError, campaign_directory_browser

    home, _ = directory_campaign
    profile = home / "profiles" / PUBLISHER
    assert campaign_directory_browser(home / "oma", "demo") == {"campaign_id": "demo", "real_browser": False}
    with pytest.raises(WorkspaceError, match="on or off"):
        campaign_directory_browser(home / "oma", "demo", {"real_browser": "yes"})
    assert campaign_directory_browser(home / "oma", "demo", {"real_browser": True})["real_browser"] is True
    config = read_mapping(profile / "config.yaml")
    assert config["browser"]["use_real_profile"] is True and config["browser"]["headed"] is True
    assert "browser" in config["agent"]["enabled_toolsets"] and "camofox" not in config["agent"]["enabled_toolsets"]
    copies = profile / "browser-profile" / "chrome"
    copies.mkdir(parents=True)
    assert campaign_directory_browser(home / "oma", "demo", {"real_browser": False})["real_browser"] is False
    assert read_mapping(profile / "config.yaml")["browser"]["use_real_profile"] is False
    assert not copies.exists()
    with pytest.raises(WorkspaceError):
        campaign_directory_browser(home / "oma", "other-campaign", {"real_browser": True})


def test_directories_rank_free_without_a_badge_first_then_by_domain_rating_not_by_captcha(tmp_path, monkeypatch):
    from hermes_cli.oma_campaigns import directory_catalog

    monkeypatch.setattr(directory_catalog, "_added_path", lambda: tmp_path / "added.json")
    directory_catalog.add_directory("https://newtools.site/", name="NewTools", domain_rating=99, cost="free")
    directory_catalog.add_directory("https://badged.site/", name="Badged", domain_rating=100, cost="free_with_badge")
    directory_catalog.add_directory("https://unrated.site/", name="Unrated", cost="free")
    ranked = directory_catalog.match_directories(limit=100)
    # Free listings with no badge come first, highest Domain Rating first, unrated last in the group; a
    # directory added from the web is ranked with the catalog.
    groups = [directory_catalog.listing_group(row)[0] for row in ranked]
    assert groups == sorted(groups) and "newtools-site" in [row["id"] for row in ranked[:3]]
    assert ranked[0]["listing_group"] == "Free, no badge"
    free = [directory_catalog.domain_rating(row) for row in ranked if row["cost"] == "free"]
    rated = [rating for rating in free if rating is not None]
    assert free[:len(rated)] == sorted(rated, reverse=True) and all(rating is None for rating in free[len(rated):])
    added = directory_catalog.match_directories(niche="Added by a campaign")
    assert [(row["id"], row["listing_group"]) for row in added] == [
        ("newtools-site", "Free, no badge"), ("unrated-site", "Free, no badge"), ("badged-site", "Free with a badge")]
    # A CAPTCHA doesn't push a directory down: the publisher clears it.
    assert any(directory_catalog.has_captcha(row) for row in ranked[:50])
    assert all(row["domain_rating"] >= 50 for row in directory_catalog.match_directories(limit=100, min_dr=50))
    with pytest.raises(ValueError, match="Domain Rating"):
        directory_catalog.add_directory("https://bad.site/", domain_rating=101)
    with pytest.raises(ValueError, match="cost"):
        directory_catalog.add_directory("https://bad.site/", cost="paid")


def test_directories_are_checked_for_an_existing_listing_before_anything_is_drafted(directory_campaign, monkeypatch):
    from types import SimpleNamespace

    from hermes_cli.oma_campaigns import directory_existing

    home, _ = directory_campaign

    class Lookup:
        def __init__(self, receipt):
            self.receipt = receipt

        def status(self, url, submission_id=None):
            assert url == PRODUCT
            return self.receipt

    monkeypatch.setattr(directory_existing, "DIRECTORY_ROUTES", {
        **directory_existing.DIRECTORY_ROUTES,
        "curlship": SimpleNamespace(name="CurlShip", connect=lambda _home: Lookup(
            {"status": "live", "listing_url": "https://curlship.com/l/7"})),
        "shapeless-directory": SimpleNamespace(name="Shapeless Directory", connect=lambda _home: Lookup({"status": "missing"})),
    })
    curlship, shapeless, tracxn = directory_existing.check(home, "demo", ["curlship", "shapeless-directory", "tracxn-com"])
    assert (curlship["listed"], curlship["url"], curlship["how"]) == (True, "https://curlship.com/l/7", "directory lookup")
    assert shapeless["listed"] is False
    # A directory without a lookup is left to the researcher, with exactly what to search for.
    assert tracxn["listed"] is None and "demo.example" in tracxn["search"] and '"Demo"' in tracxn["search"]
    directory_existing.record(home, "demo", "tracxn-com", listed=True, url="https://tracxn.com/d/companies/demo")
    assert directory_existing.check(home, "demo", ["tracxn-com"])[0]["saved"]

    # An already-listed directory gets no new draft; one without the product does.
    copy = {"title": "Demo", "text": '{"tagline":"Approved tagline"}'}
    with pytest.raises(publications.PublicationError, match="already listed on CurlShip"):
        publications.save_publication(home, "demo", AUTHOR, {**DRAFT, "platform": "curlship", "content": copy})
    with pytest.raises(publications.PublicationError, match="already listed on Tracxn"):
        publications.save_publication(home, "demo", AUTHOR, {**DRAFT, "platform": "tracxn-com"})
    assert _prepare(home)  # A directory not recorded as listing the product is drafted as before.

    # Once the new listings are done, each existing one is checked against the approved copy.
    reviewed = directory_existing.mark_reviewed(home, "demo", "curlship", outcome="accurate")
    assert reviewed["review"] == "accurate" and reviewed["reviewed_at"]
    with pytest.raises(directory_existing.ExistingListingError, match="not recorded as already listing"):
        directory_existing.mark_reviewed(home, "demo", "shapeless-directory", outcome="updated")
    with pytest.raises(directory_existing.ExistingListingError, match="no listing link"):
        directory_existing.record(home, "demo", "shapeless-directory", listed=False, url="https://x.example/")



def test_paid_and_social_sign_in_directories_are_skipped_and_earlier_submissions_count_as_listed(directory_campaign):
    from hermes_cli.oma_campaigns import directory_existing

    home, _ = directory_campaign
    # The publisher meets a paid-only tier: it finishes without asking, and OMA records the skip.
    publication_id, token = _claimed_browser_listing(home)
    with pytest.raises(publications.PublicationError, match="next_step must be one of"):
        publications.finish_publication(home, "demo", PUBLISHER, publication_id, 1, token,
                                        {"error": "Paid listing only", "next_step": "pay"})
    finished = publications.finish_publication(home, "demo", PUBLISHER, publication_id, 1, token,
                                               {"error": "Paid listing only on Tracxn: $49", "next_step": "paid_only"})
    assert finished["status"] == "failed"
    paid = directory_existing.skipped(home, "demo", "tracxn-com")
    assert (paid["skipped"], paid["detail"]) == ("paid", "Paid listing only on Tracxn: $49")
    with pytest.raises(publications.PublicationError, match="OMA skips Tracxn: paid listing only.*free listing is done"):
        publications.save_publication(home, "demo", AUTHOR, {**DRAFT, "platform": "tracxn-com"})
    # A plain "not listed" answer later keeps the skip.
    directory_existing.record(home, "demo", "tracxn-com", listed=False)
    assert directory_existing.skipped(home, "demo", "tracxn-com")["skipped"] == "paid"

    # A directory the catalog shows with only Google or GitHub sign-in is skipped before any draft.
    (social,) = directory_existing.check(home, "demo", ["weliketools-com"])
    assert (social["skipped"], social["how"]) == ("sign_in", "catalog")
    with pytest.raises(publications.PublicationError, match="signs in only with Google or GitHub"):
        publications.save_publication(home, "demo", AUTHOR, {**DRAFT, "platform": "weliketools-com"})

    # A directory OMA already sent the product to, in any campaign, counts as listed in a fresh check.
    sent_id, sent_token = _claimed_browser_listing(home, "dodopayments-com")
    publications.finish_publication(home, "demo", PUBLISHER, sent_id, 1, sent_token,
                                    {"provider_id": "dodopayments-com:demo", "url": "https://index.example/demo"})
    assert directory_existing.sync_submitted(home, "demo")[0]["directory"] == "dodopayments-com"
    (dodo,) = directory_existing.check(home, "demo", ["dodopayments-com"])
    assert (dodo["listed"], dodo["url"]) == (True, "https://index.example/demo")
    assert [item["directory"] for item in directory_existing.load(home, "demo").values()
            if item.get("skipped") == "paid"] == ["tracxn-com"]


def test_directory_search_leaves_out_social_sign_in_only_directories_unless_asked():
    from hermes_cli.oma_campaigns.directory_catalog import match_directories, social_sign_in_only

    assert social_sign_in_only({"sign_in": ["Google", "GitHub"]})
    assert not social_sign_in_only({"sign_in": ["Google", "Email"]}) and not social_sign_in_only({"sign_in": []})
    found = {item["id"] for item in match_directories("tools", limit=100, skip_social_sign_in=True)}
    everything = {item["id"] for item in match_directories("tools", limit=100)}
    assert "weliketools-com" in everything and "weliketools-com" not in found


def test_a_person_step_keeps_the_tab_open_and_says_when_the_browser_closed_it(directory_campaign, monkeypatch):
    from hermes_cli.oma_campaigns import directory_live

    home, _ = directory_campaign
    publication_id, token = _claimed_browser_listing(home)
    page, reason = "https://tracxn.com/submit", "Solve the CAPTCHA on Tracxn, then press Done"
    touches, open_tab = [], [True]

    def keep_open(_home, campaign_id, step):
        touches.append((campaign_id, step["url"]))
        return open_tab[0]

    monkeypatch.setattr(directory_live, "keep_open", keep_open)
    clock = iter(range(0, 10_000, 30))
    monkeypatch.setattr(publications.time, "monotonic", lambda: next(clock))
    waiting = publications.ask_person(home, "demo", PUBLISHER, publication_id, 1, token, page, reason,
                                      wait=120, sleep=lambda _: None)
    assert waiting["status"] == "waiting" and touches and set(touches) == {("demo", page)}
    open_tab[0] = False
    closed = publications.ask_person(home, "demo", PUBLISHER, publication_id, 1, token, page, reason,
                                     wait=120, sleep=lambda _: None)
    assert closed["status"] == "tab_closed"
    # Nothing is left waiting on a tab that is gone, so Approvals stops showing it.
    assert publications.active_person_step(home, "demo", publication_id) is None
    assert "`tab_closed`" in publications._task_body(publication_id, 1, web_listing=True, captcha="ask")


def test_the_live_tab_uses_omas_own_camofox_browser_by_default(directory_campaign, monkeypatch):
    import base64
    import requests

    from hermes_cli.config import atomic_config_replace
    from hermes_cli.oma_workspace.server import WorkspaceError, campaign_live_browser

    home, _ = directory_campaign
    publication_id, token = _claimed_browser_listing(home)
    publications.ask_person(home, "demo", PUBLISHER, publication_id, 1, token, "https://tracxn.com/submit",
                            "Solve the CAPTCHA on Tracxn, then press Done", wait=0)
    profile = home / "profiles" / PUBLISHER
    with pytest.raises(WorkspaceError, match="OMA's browser isn't set up"):
        campaign_live_browser(home / "oma", "demo", publication_id)
    config = read_mapping(profile / "config.yaml")
    atomic_config_replace(profile / "config.yaml", {**config, "browser": {"camofox": {"user_id": "oma-demo__publisher"}}})
    with (profile / ".env").open("a", encoding="utf-8") as env:
        env.write("CAMOFOX_URL=http://127.0.0.1:9377\nCAMOFOX_API_KEY=fixture-camofox-key\n")

    png = b"\x89PNG\r\n\x1a\n" + b"\0\0\0\rIHDR" + (1280).to_bytes(4, "big") + (720).to_bytes(4, "big") + b"rest"
    sent = []

    class Reply:
        def __init__(self, status=200, body=None, content=b""):
            self.status_code, self.ok, self._body, self.content = status, status < 400, body, content

        def json(self):
            return self._body

    tabs = [{"tabId": "t-other", "url": "https://example.org/"}, {"tabId": "t-1", "url": "https://www.tracxn.com/submit"}]

    def fake(method, url, *, headers, timeout, **kwargs):
        assert headers == {"Authorization": "Bearer fixture-camofox-key"} and url.startswith("http://127.0.0.1:9377/")
        path = url.removeprefix("http://127.0.0.1:9377")
        sent.append((method, path, kwargs.get("json"), kwargs.get("params")))
        if path == "/tabs":
            assert kwargs["params"] == {"userId": "oma-demo__publisher"}
            return Reply(body={"tabs": tabs})
        if path == "/tabs/t-1/screenshot":
            return Reply(content=png)
        return Reply(body={"ok": True})

    monkeypatch.setattr(requests, "request", fake)
    from hermes_cli.oma_campaigns import directory_live

    monkeypatch.setattr(directory_live, "_touched", {})
    seen = campaign_live_browser(home / "oma", "demo", publication_id)
    assert (seen["width"], seen["height"], seen["url"]) == (1280, 720, "https://www.tracxn.com/submit")
    assert seen["image"] == "data:image/png;base64," + base64.b64encode(png).decode()
    campaign_live_browser(home / "oma", "demo", publication_id, {"type": "click", "x": 40, "y": 50.5})
    campaign_live_browser(home / "oma", "demo", publication_id, {"type": "text", "text": "hello"})
    campaign_live_browser(home / "oma", "demo", publication_id, {"type": "key", "key": "Enter"})
    campaign_live_browser(home / "oma", "demo", publication_id, {"type": "scroll", "dy": 300})
    posts = [(path, body) for method, path, body, _ in sent if method == "POST"]
    assert posts == [
        # Watching the tab keeps it open: Camofox closes a tab after five idle minutes, and a screenshot doesn't count.
        ("/tabs/t-1/evaluate", {"userId": "oma-demo__publisher", "expression": "document.readyState"}),
        ("/tabs/t-1/click", {"userId": "oma-demo__publisher", "coordinates": {"x": 40.0, "y": 50.5}}),
        ("/tabs/t-1/type", {"userId": "oma-demo__publisher", "text": "hello", "mode": "keyboard"}),
        ("/tabs/t-1/press", {"userId": "oma-demo__publisher", "key": "Enter"}),
        ("/tabs/t-1/mouse-wheel", {"userId": "oma-demo__publisher", "deltaY": 300}),
    ]
    with pytest.raises(WorkspaceError, match="Click inside the page"):
        campaign_live_browser(home / "oma", "demo", publication_id, {"type": "click", "x": 1300, "y": 1})
    tabs[:] = [{"tabId": "t-other", "url": "https://example.org/"}]
    with pytest.raises(WorkspaceError, match="tab on tracxn.com is no longer open"):
        campaign_live_browser(home / "oma", "demo", publication_id)


def test_the_campaign_publisher_browses_with_its_own_camofox_profile_by_default(tmp_path):
    from hermes_cli.oma_campaigns.install import _configure_camofox

    (tmp_path / ".env").write_text("CAMOFOX_URL=http://127.0.0.1:9377\nCAMOFOX_API_KEY=fixture-key\n", encoding="utf-8")
    browsing = {"agent": {"enabled_toolsets": ["file", "browser"]}}
    configs = {"demo__publisher": browsing, "demo__worker": browsing,
               "demo__analyst": {"agent": {"enabled_toolsets": ["file", "camofox"]}},
               "other__publisher": {"agent": {"enabled_toolsets": ["browser"], "disabled_toolsets": ["camofox"]}}}
    credentials, skipped = _configure_camofox(tmp_path, configs)
    # Every role that browses gets Camofox, and it replaces the CDP browser (Chrome for Testing) entirely.
    assert set(credentials) == {"demo__publisher", "demo__worker", "demo__analyst"} and not skipped
    for role in ("demo__publisher", "demo__worker"):
        assert configs[role]["agent"]["enabled_toolsets"] == ["file", "camofox"]
        assert configs[role]["browser"]["camofox"]["user_id"] == f"oma-{role}"
    assert configs["demo__analyst"]["browser"]["camofox"]["user_id"] == "oma-demo__analyst"
    # A role that turned Camofox off keeps the CDP browser.
    assert configs["other__publisher"]["agent"]["enabled_toolsets"] == ["browser"]
    # Without Camofox credentials a role keeps (or gets back) the CDP browser.
    (tmp_path / ".env").write_text("", encoding="utf-8")
    bare = {"demo__writer": {"agent": {"enabled_toolsets": ["file", "camofox"]}}}
    _configure_camofox(tmp_path, bare)
    assert bare["demo__writer"]["agent"]["enabled_toolsets"] == ["file", "browser"]



def test_a_campaign_role_with_camofox_keeps_no_cdp_browser_through_a_sync():
    from hermes_cli.oma_campaigns.settings import enforce_toolset_baseline

    toolsets = lambda config: enforce_toolset_baseline(config, "demo__publisher")["agent"]["enabled_toolsets"]
    # The OMA floor normally adds `browser`; with Camofox it doesn't, and an old `browser` entry goes.
    assert "browser" not in toolsets({"agent": {"enabled_toolsets": ["file", "browser", "camofox"]}})
    assert "browser" in toolsets({"agent": {"enabled_toolsets": ["file"]}})
    # A role the person explicitly switched to a copy of their Chrome keeps it.
    real = {"agent": {"enabled_toolsets": ["camofox", "browser"]}, "browser": {"use_real_profile": True}}
    assert "browser" in toolsets(real)


def test_a_publisher_resets_a_directory_password_through_the_inbox_before_asking():
    from hermes_cli.oma_campaigns.publications import _web_launch_body, _web_listing_body

    for body in (_web_listing_body("p1", 1), _web_launch_body("p1", 1, "peerlist")):
        assert "reset the password yourself" in body and "--mark reset" in body
        # The person is asked only when the reset itself can't be done.
        assert body.index("reset the password yourself") < body.index("`account_password`")
