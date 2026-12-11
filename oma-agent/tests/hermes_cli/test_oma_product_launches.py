"""Exercise product launches: the launch catalog, forced approval, delivery, and the launch page OMA keeps."""

from datetime import UTC, datetime
import json

import httpx2
import pytest

from hermes_cli.config import atomic_config_write
from hermes_cli import kanban_db
from hermes_cli.kanban_db_connect import connect_closing
from hermes_cli.kanban_db_dispatch import dispatch_once
from hermes_cli.oma_campaigns import (
    connection_state, directory_ledger, directory_listings, launch_catalog, launches, publications,
)
from hermes_cli.oma_campaigns.directory_provider import DirectoryProviderError
from hermes_cli.oma_campaigns.directory_web import load_catalog, web_directory
from hermes_cli.oma_campaigns.launch_producthunt import ProductHuntProvider, public_launch_url
from hermes_cli.oma_campaigns.launch_producthunt import validate_details as producthunt_details
from hermes_cli.oma_campaigns.launch_tinylaunch import TinyLaunchProvider
from hermes_cli.oma_campaigns.launch_tinylaunch import validate_details as tinylaunch_details
from hermes_cli.oma_campaigns.source import read_mapping
from tests.oma_campaign_fixtures import bundle

AUTHOR = "demo__worker"
PUBLISHER = "demo__publisher"
PRODUCT = "https://www.demo.example/"
MAILBOX = "founder@demo.example"
KEY = "0123456789abcdef0123456789abcdef"
TINY = {"tagline": "Release notes your users read", "description": "Demo turns changelogs into release notes.",
        "category": 3, "logo_url": "https://www.demo.example/logo.png", "maker": {"first_name": "Demo",
                                                                                "handle": "demo_team"}}
HUNT = {"tagline": "Release notes your users read", "description": "Demo turns changelogs into release notes.",
        "pricing": "free_options", "topics": ["Developer Tools"], "thumbnail_url": "https://www.demo.example/logo.png"}


def _launch(platform="tinylaunch", details=TINY):
    return {"kind": "product-launch", "platform": platform, "account": {"id": MAILBOX},
            "content": {"title": "Demo", "text": json.dumps(details)},
            "target": {"id": "demo.example", "url": PRODUCT}, "scheduled_at": publications._now()}


@pytest.fixture
def launch_campaign(bundle):
    home, source, cli = bundle
    path = source / "campaigns/demo/config.yaml"
    atomic_config_write(path, {**read_mapping(path), "model": "provider/test-model", "mode": "approve"})
    brand = source / "brand"
    brand.mkdir()
    atomic_config_write(brand / "config.yaml", {"id": "demo", "name": "Demo", "description": "A software product",
                                                "website": {"status": "verified", "url": PRODUCT}})
    assert cli(["install", "demo"]) == 0
    assert cli(["lifecycle", "demo", "resumed"]) == 0
    binding = {"source": "composio", "integrations": ["gmail"]}
    config = {**read_mapping(path), "integrations": binding["integrations"], "integration_connections": {"composio": binding}}
    atomic_config_write(path, {**config, connection_state.APPLIED: connection_state.route_digest(config)})
    return home, path


def _approve(home, payload):
    saved = publications.save_publication(home, "demo", AUTHOR, payload)
    approved = publications.approve_publication(home, "demo", saved["id"], 1, "operator",
                                                schedule_version=saved["schedule_version"])
    with connect_closing(board="campaign-demo") as conn:
        # The publisher ends each card after its delivery; one card per profile runs at a time.
        for card in kanban_db.list_tasks(conn, status="running", assignee=PUBLISHER):
            assert kanban_db.complete_task(conn, card.id, summary="Done.", expected_run_id=card.current_run_id)
        dispatch_once(conn, board="campaign-demo", spawn_fn=lambda *_: None)
        body = conn.execute("SELECT body FROM tasks WHERE id = ?", (approved["task_id"],)).fetchone()[0]
    return saved["id"], body


class LaunchBoard:
    """A launch route that books on submit and later reports the launch live."""

    def __init__(self):
        self.receipt = {"status": "missing"}
        self.submissions = []
        self.fail_once = False

    def mailbox(self, address, account_id=None):
        assert address == MAILBOX

    def status(self, url, submission_id=None, **options):
        assert options.keys() == {"email", "name", "description", "launch_date"}
        return self.receipt

    def submit(self, url, email, name, description, *, key=None):
        self.submissions.append(key)
        if self.fail_once:
            self.fail_once = False
            raise DirectoryProviderError("The sign-in code has not arrived yet.")
        self.receipt = {"status": "queued", "submission_id": "41", "launch_date": "1970-01-10",
                        "listing_url": "https://www.tinylaunch.com/launch/41"}
        return self.receipt


def _tick(home, provider, now):
    [attempt] = directory_ledger.due(home, now)
    directory_listings.reconcile_attempt(home, attempt, provider=provider, now=now)


# Catalog -----------------------------------------------------------------------------------------


def test_the_launch_catalog_holds_eight_free_boards_apart_from_the_directories():
    ids = [entry["id"] for entry in launch_catalog.launches()]
    assert ids == ["product-hunt", "tinylaunch", "toolfound-mcp", "saas-page", "launchonit", "devhunt", "fazier",
                   "peerlist"]
    assert all("free" in entry["cost"].lower() for entry in launch_catalog.launches())
    directory_ids = {entry["id"] for entry in load_catalog()["directories"]}
    assert not directory_ids & set(ids)
    assert web_directory("devhunt")["name"] == "DevHunt"
    assert web_directory("devhunt-org") is None
    unattended = launch_catalog.match_launches(no_person=True)
    assert {"tinylaunch", "toolfound-mcp", "saas-page"} <= {entry["id"] for entry in unattended}
    assert not any(entry["person_steps"] for entry in unattended)


def test_launch_copy_is_validated_per_board():
    assert tinylaunch_details(json.dumps(TINY), PRODUCT)["category"] == 3
    with pytest.raises(ValueError):
        tinylaunch_details(json.dumps({**TINY, "maker": {"first_name": "D", "handle": "x"}}), PRODUCT)
    assert producthunt_details(json.dumps(HUNT), PRODUCT)["pricing"] == "free_options"
    with pytest.raises(ValueError):
        producthunt_details(json.dumps({**HUNT, "topics": ["a", "b", "c", "d"]}), PRODUCT)
    with pytest.raises(ValueError):
        producthunt_details(json.dumps({**HUNT, "boost": True}), PRODUCT)


# Drafts and approval -----------------------------------------------------------------------------


def test_launches_always_wait_for_a_person_even_in_yolo(launch_campaign):
    home, path = launch_campaign
    atomic_config_write(path, {**read_mapping(path), "mode": "yolo"})
    saved = publications.save_publication(home, "demo", AUTHOR, _launch())
    assert saved["status"] == "pending_approval" and saved["task_id"] is None
    with pytest.raises(ValueError):
        publications.approve_publication(home, "demo", saved["id"], 1, None)


def test_launch_boards_and_directories_do_not_mix(launch_campaign):
    home, _ = launch_campaign
    with pytest.raises(ValueError):
        publications.save_publication(home, "demo", AUTHOR, {**_launch(), "kind": "directory-listing",
                                                             "platform": "devhunt"})
    with pytest.raises(ValueError):
        publications.save_publication(home, "demo", AUTHOR, {**_launch(), "platform": "tracxn-com"})


def test_one_launch_per_board_per_campaign(launch_campaign):
    home, _ = launch_campaign
    publications.save_publication(home, "demo", AUTHOR, _launch())
    with pytest.raises(ValueError, match="TinyLaunch"):
        publications.save_publication(home, "demo", AUTHOR, _launch())


def test_a_product_hunt_topic_is_checked_with_product_hunt_before_approval(launch_campaign, monkeypatch):
    from hermes_cli.oma_campaigns import launch_producthunt

    home, _ = launch_campaign
    topics = {"Developer Tools": "t1", "Medical": "t2", "Artificial Intelligence": "t3"}

    def call(tool, arguments):
        assert tool == "get_launch_context" and arguments["url"] == PRODUCT
        rows = [{"id": value, "name": key} for key, value in topics.items()
                if arguments["topic"].split()[0].casefold() in key.casefold()]
        return {"status": "ok", "data": {"context": {"lookups": {"topics": rows or [
            {"id": "t3", "name": "Artificial Intelligence"}, {"id": "t4", "name": "Productivity"}]}}}}

    monkeypatch.setattr(launch_producthunt, "ProductHuntProvider",
                        lambda home: ProductHuntProvider(home, call=call))
    # A category name from get_categories is refused at save, with the real topics to choose from.
    wrong = _launch("product-hunt", {**HUNT, "topics": ["Medical", "Workflow Automation"]})
    with pytest.raises(publications.PublicationError, match="no topic named 'Workflow Automation'") as error:
        publications.save_publication(home, "demo", AUTHOR, wrong)
    assert "Artificial Intelligence, Productivity" in str(error.value) and "get_categories" in str(error.value)
    saved = publications.save_publication(home, "demo", AUTHOR,
                                          _launch("product-hunt", {**HUNT, "topics": ["Medical", "Developer Tools"]}))
    assert saved["status"] == "pending_approval"

    # A reviewer's edit passes the same checks: a topic Product Hunt doesn't have is refused, and nothing is saved.
    def edit(details, title="Demo", revision=1):
        return publications.edit_publication(home, "demo", saved["id"], revision, "operator", json.dumps(details), title)

    with pytest.raises(publications.PublicationError, match="no topic named 'Workflow Automation'"):
        edit({**HUNT, "topics": ["Workflow Automation"]})
    with pytest.raises(publications.PublicationError, match="1 to 60 characters"):
        edit({**HUNT, "tagline": "x" * 61})
    with pytest.raises(publications.PublicationError, match="Name the product"):
        edit(HUNT, title=" ")
    edited = edit({**HUNT, "tagline": "Release notes people finish reading", "topics": ["Developer Tools"]}, "Demo app")
    assert edited["revision"] == 2 and edited["status"] == "pending_approval"
    assert edited["content"]["title"] == "Demo app"
    assert json.loads(edited["content"]["text"])["tagline"] == "Release notes people finish reading"
    assert edited["target"] == saved["target"] and edited["account"] == saved["account"]


def test_a_product_hunt_draft_saves_when_product_hunt_cannot_be_asked(launch_campaign, monkeypatch):
    from hermes_cli.oma_campaigns import launch_producthunt

    def down(tool, arguments):
        raise OSError("offline")

    monkeypatch.setattr(launch_producthunt, "ProductHuntProvider", lambda home: ProductHuntProvider(home, call=down))
    home, _ = launch_campaign
    assert publications.save_publication(home, "demo", AUTHOR, _launch("product-hunt", HUNT))["status"] == "pending_approval"


def test_a_browser_launch_board_gets_browser_steps(launch_campaign):
    home, _ = launch_campaign
    payload = _launch("devhunt", {"tagline": "Release notes your users read", "description": "Demo for developers."})
    publication_id, body = _approve(home, payload)
    assert "launch-submit" not in body and "directory-account devhunt" in body
    claim = publications.claim_publication(home, "demo", PUBLISHER, publication_id, 1)
    publications.finish_publication(home, "demo", PUBLISHER, publication_id, 1, claim["claim_token"], {
        "provider_id": "devhunt:demo", "url": "https://devhunt.org/tool/demo"})
    [record] = launches.campaign_launches(home, "demo")
    assert record["state"] == "launched" and record["launch_url"] == "https://devhunt.org/tool/demo"
    assert launches.live_launches(home, "demo") == [record]


# Delivery ----------------------------------------------------------------------------------------


def test_an_api_launch_is_booked_followed_and_its_page_kept(launch_campaign):
    home, _ = launch_campaign
    publication_id, body = _approve(home, _launch())
    assert f"launch-submit {publication_id} 1" in body
    board = LaunchBoard()
    board.fail_once = True
    start = directory_listings.start_submission(home, "demo", PUBLISHER, publication_id, 1, provider=board, now=100)
    assert start["state"] == "prepared"
    _tick(home, board, 100)
    retry = directory_ledger.get(home, publication_id)
    assert retry["state"] == "prepared" and retry["detail"] == "launch-retry"
    assert retry["submission_started_at"] is None
    _tick(home, board, retry["next_check_at"])
    assert board.submissions == [publication_id, publication_id]
    booked = directory_ledger.get(home, publication_id)
    assert booked["state"] == "queued" and booked["launch_date"] == "1970-01-10"
    [record] = launches.campaign_launches(home, "demo")
    assert record["state"] == "scheduled"
    assert record["launch_url"] == "https://www.tinylaunch.com/launch/41"
    [preview] = publications.list_publications(home, "demo")["publications"]
    assert preview["launch_url"] == record["launch_url"] and preview["launch_date"] == "1970-01-10"
    assert launches.live_launches(home, "demo") == []
    board.receipt = {**board.receipt, "status": "live"}
    _tick(home, board, booked["next_check_at"])
    assert publications.get_publication(home, "demo", PUBLISHER, publication_id)["status"] == "published"
    [live] = launches.live_launches(home, "demo")
    assert live["state"] == "live" and live["launch_url"] == "https://www.tinylaunch.com/launch/41"


def test_a_launch_is_never_sent_twice_for_the_same_product(launch_campaign):
    home, _ = launch_campaign
    publication_id, _ = _approve(home, _launch())
    board = LaunchBoard()
    board.receipt = {"status": "existing"}
    directory_listings.start_submission(home, "demo", PUBLISHER, publication_id, 1, provider=board, now=100)
    _tick(home, board, 100)
    assert board.submissions == []
    [record] = launches.campaign_launches(home, "demo")
    assert record["state"] == "already launched"


def test_a_launch_the_board_refused_for_its_copy_frees_the_board_for_the_corrected_draft(launch_campaign):
    home, _ = launch_campaign
    first, _ = _approve(home, _launch())
    board = LaunchBoard()

    def refuse(url, email, name, description, *, key=None):
        raise DirectoryProviderError("TinyLaunch has no category named 'Medtech'. Revise the launch.",
                                     needs_action=True, next_step="revise")

    board.submit = refuse
    directory_listings.start_submission(home, "demo", PUBLISHER, first, 1, provider=board, now=100)
    _tick(home, board, 100)
    assert publications.get_publication(home, "demo", PUBLISHER, first)["status"] == "failed"
    # The failed draft can't be edited, so the fix is a new draft; the refusal must not read as "already sent".
    second, _ = _approve(home, _launch())
    board = LaunchBoard()
    directory_listings.start_submission(home, "demo", PUBLISHER, second, 1, provider=board, now=200)
    _tick(home, board, 200)
    assert board.submissions and directory_ledger.get(home, first) is None
    # A launch the board may hold (it returned an ID) keeps the board, so the product is never sent twice.
    assert directory_ledger.get(home, second)["provider_id"] == "41"
    assert not directory_listings._release_refused(home, "tinylaunch", "demo.example")


# TinyLaunch --------------------------------------------------------------------------------------


def _reply(code, data=None, *, kind="application/json", raw=None):
    content = raw if raw is not None else json.dumps(data if data is not None else {}).encode()
    return httpx2.Response(code, headers={"content-type": kind}, stream=httpx2.ByteStream(content))


@pytest.fixture
def private_home(tmp_path, monkeypatch):
    home, private = tmp_path / "hermes", tmp_path / "private"
    home.mkdir()
    private.mkdir(mode=0o700)
    monkeypatch.setenv("OMA_CONNECTOR_PRIVATE_DIR", str(private))
    return home


def test_tinylaunch_signs_in_with_the_mailed_code_and_books_only_a_free_date(private_home):
    now = datetime(2026, 12, 7, tzinfo=UTC).timestamp()
    sent = []

    def receive(request):
        path, method = request.url.path, request.method
        body = json.loads(request.content) if request.content else None
        sent.append((method, path, body))
        if path == "/api/v1/launch-dates":
            return _reply(200, {"windows": [
                {"date": "2026-12-07", "bookable_free": True}, {"date": "2026-12-08", "bookable_free": False},
                {"date": "2026-12-09", "bookable_free": True}]})
        if path == "/api/v1/auth/request-code":
            return _reply(200, {"ok": True})
        if path == "/api/v1/auth/verify":
            assert body == {"email": MAILBOX, "code": "123456"}
            return _reply(200, {"access_token": "t" * 32})
        if path == "/api/v1/maker":
            return _reply(404 if method == "GET" else 201, {})
        if path == "/api/v1/startups" and method == "GET":
            return _reply(200, {"startups": []})
        if path == "/api/v1/startups":
            assert body["logo"]["filename"] == "logo.png" and body["category_id"] == 3
            return _reply(201, {"id": 7})
        if path == "/logo.png":
            return _reply(200, kind="image/png", raw=b"\x89PNG")
        if path == "/api/v1/launches":
            assert body == {"startup_id": 7, "date": "2026-12-09"}
            return _reply(201, {"id": 41, "date": "2026-12-09", "premium": False})
        raise AssertionError(path)

    provider = TinyLaunchProvider(private_home, transport=httpx2.MockTransport(receive),
                                  read_mail=lambda email, since: {"code": "123456"}, sleep=lambda _: None,
                                  clock=lambda: now)
    receipt = provider.submit(PRODUCT, MAILBOX, "Demo", json.dumps(TINY), key=KEY)
    assert receipt == {"status": "queued", "submission_id": "41", "launch_date": "2026-12-09",
                       "listing_url": "https://www.tinylaunch.com/launch/41"}
    assert not any(body and ("premium" in body or "paid" in body) for _, _, body in sent)
    assert provider.status(PRODUCT, "41", launch_date="2026-12-09")["status"] == "queued"


def test_tinylaunch_refuses_a_launch_that_is_not_free(private_home):
    def receive(request):
        if request.url.path == "/api/v1/launches":
            return _reply(201, {"id": 41, "premium": True, "payment_url": "https://pay.example/"})
        if request.url.path == "/api/v1/launch-dates":
            return _reply(200, {"windows": [{"date": "2999-01-01", "bookable_free": True}]})
        if request.url.path == "/api/v1/startups" and request.method == "GET":
            return _reply(200, {"startups": [{"id": 7, "url": PRODUCT}]})
        return _reply(200, {"access_token": "t" * 32})

    provider = TinyLaunchProvider(private_home, transport=httpx2.MockTransport(receive),
                                  read_mail=lambda email, since: {"code": "123456"}, sleep=lambda _: None)
    with pytest.raises(DirectoryProviderError) as raised:
        provider.submit(PRODUCT, MAILBOX, "Demo", json.dumps(TINY), key=KEY)
    assert raised.value.may_have_written


# Product Hunt ------------------------------------------------------------------------------------


class Hunt:
    """Product Hunt's MCP tools, as far as a launch uses them."""

    def __init__(self, *, preview_name="Demo"):
        self.calls = []
        self.preview_name = preview_name

    def __call__(self, tool, arguments):
        self.calls.append(tool)
        ok = lambda data: {"status": "ok", "data": data}
        if tool == "get_launch_context":
            if "launch_date" in arguments:
                return ok({"context": {"date": {"available": True}}})
            if "topic" in arguments:
                return ok({"context": {"lookups": {"topics": [{"id": "t1", "name": "Developer Tools"}]}}})
            return ok({"context": {"eligibility": {"eligible": True}, "resolution": "new",
                                   "requirements": {"launch_date": {"earliest": "2026-12-10"}}}})
        if tool == "get_my_account":
            return ok({"id": "42", "scopes": ["launches:write"]})
        if tool == "start_launch":
            assert arguments["idempotency_key"] == f"oma-{KEY}-start"
            return ok({"launch_id": "L1", "status": "draft", "created": True})
        if tool == "prepare_launch_asset":
            return ok({"asset": {"id": "a1", "status": "ready"}})
        if tool == "get_launch":
            return ok({"launch_id": "L1", "status": "draft", "revision": "r1", "assessment": {"submission": "ready"}})
        if tool == "update_launch":
            return ok({"outcome": "applied"})
        if tool == "submit_launch" and arguments.get("preview"):
            return ok({"outcome": "needs_confirmation", "confirmation_token": "c" * 20, "preview": {"submit": {
                "post": {"name": self.preview_name, "tagline": HUNT["tagline"], "url": PRODUCT},
                "launch": {"date": "2026-12-10"}}}})
        if tool == "submit_launch":
            return ok({"launch_id": "L1", "status": "scheduled", "values": {"launchDate": "2026-12-10"}})
        raise AssertionError(tool)


def test_product_hunt_submits_only_when_the_preview_matches_the_approved_draft(tmp_path):
    hunt = Hunt()
    provider = ProductHuntProvider(tmp_path, call=hunt, sleep=lambda _: None)
    receipt = provider.submit(PRODUCT, MAILBOX, "Demo", json.dumps(HUNT), key=KEY)
    assert receipt == {"status": "queued", "submission_id": "L1", "launch_date": "2026-12-10"}
    assert hunt.calls.count("submit_launch") == 2

    changed = Hunt(preview_name="Other")
    with pytest.raises(DirectoryProviderError) as raised:
        ProductHuntProvider(tmp_path, call=changed, sleep=lambda _: None).submit(
            PRODUCT, MAILBOX, "Demo", json.dumps(HUNT), key=KEY)
    assert raised.value.next_step == "manual" and not raised.value.may_have_written
    assert changed.calls.count("submit_launch") == 1


def test_product_hunt_asks_to_connect_when_it_is_not_signed_in(tmp_path):
    def call(tool, arguments):
        return {"status": "error", "error": {"code": "unauthorized", "message": "sign in"}}

    with pytest.raises(DirectoryProviderError) as raised:
        ProductHuntProvider(tmp_path, call=call).mailbox(MAILBOX)
    assert raised.value.next_step == "reconnect" and "Connect Product Hunt" in str(raised.value)


def test_the_launch_page_is_the_public_post_not_the_editor():
    assert public_launch_url({"url": "https://www.producthunt.com/launches/L1/edit",
                              "post": {"url": "https://www.producthunt.com/posts/demo"}}) == \
        "https://www.producthunt.com/posts/demo"


def test_the_person_is_sent_each_launch_page_once(launch_campaign):
    from hermes_cli.oma_workspace.attention import read_attention

    home, _ = launch_campaign
    payload = _launch("devhunt", {"tagline": "Release notes your users read", "description": "Demo for developers."})
    publication_id, _ = _approve(home, payload)
    assert read_attention(home, "launch") == ([], False)
    claim = publications.claim_publication(home, "demo", PUBLISHER, publication_id, 1)
    publications.finish_publication(home, "demo", PUBLISHER, publication_id, 1, claim["claim_token"], {
        "provider_id": "devhunt:demo", "url": "https://devhunt.org/tool/demo"})
    items, partial = read_attention(home, "launch")
    assert not partial
    [item] = items
    assert "Demo is launched on DevHunt" in item.label and item.reason == "https://devhunt.org/tool/demo"
    assert item.key == ("demo", publication_id, 1)
