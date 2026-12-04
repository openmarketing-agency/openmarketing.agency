"""Social publications fit their platform, go out from the right connected account, and wait out platform limits."""

from datetime import UTC, datetime, timedelta
from pathlib import Path
import re
import sqlite3

import pytest

from hermes_cli import kanban_db
from hermes_cli.config import atomic_config_write
from hermes_cli.kanban_db_connect import connect_closing
from hermes_cli.kanban_db_dispatch import dispatch_once
from hermes_cli.oma_campaigns import account_choice, platform_rules, publications
from hermes_cli.oma_campaigns.source import read_mapping
from tests.oma_campaign_fixtures import bundle

AUTHOR = "demo__worker"
PUBLISHER = "demo__publisher"
CHANNELS = Path(__file__).resolve().parents[2] / "skills/oma/oma-campaigns/channels"
IMAGE = {"asset_id": "hero", "kind": "image", "url": "https://cdn.example/hero.jpg", "alt_text": "A lime clog."}
ACCOUNTS = [{"id": "1784", "name": "Shiva", "handle": "shiva.r"},
            {"id": "1785", "name": "Sneaker Lab", "handle": "sneakerlab"}]


def _post(platform: str, text: str = "New colours.", **content) -> dict:
    return {"kind": "post", "platform": platform, "content": {"text": text, **content}}


@pytest.fixture
def clock(monkeypatch):
    now = [datetime(2035, 1, 1, tzinfo=UTC)]
    monkeypatch.setattr(publications, "_now", lambda: now[0].isoformat())
    return now


def _campaign(bundle, mode: str = "approve", brand: dict | None = None) -> Path:
    home, source, cli = bundle
    path = source / "campaigns/demo/config.yaml"
    atomic_config_write(path, {**read_mapping(path), "model": "provider/test-model", "mode": mode})
    if brand is not None:
        atomic_config_write(home / "oma/brand/config.yaml", brand)
    assert cli(["install", "demo"]) == 0
    assert cli(["lifecycle", "demo", "resumed"]) == 0
    return home


@pytest.mark.parametrize("draft, problem", [
    (_post("instagram"), "Instagram posts need an image or a video"),
    (_post("instagram", media=[{**IMAGE, "url": "http://cdn.example/a.jpg"}]), "public https `url`"),
    (_post("instagram", media=[{"asset_id": "deck", "kind": "document", "url": "https://cdn.example/a.pdf"}]),
     "not document"),
    (_post("instagram", " ".join(f"#tag{n}" for n in range(31)), media=[IMAGE]), "at most 30 hashtags"),
    (_post("youtube", media=[{"asset_id": "v", "kind": "video", "url": "https://cdn.example/v.mp4"}]), "need a title"),
    (_post("tiktok", media=[{"asset_id": "v", "kind": "video", "url": "https://cdn.example/v.mp4"}, IMAGE]),
     "exactly one video"),
    (_post("telegram", "x" * 1100, media=[IMAGE]), "captions with media are at most 1,024"),
    ({"kind": "reply", "platform": "tiktok", "content": {"text": "Thanks!"}, "target": {"id": "c1"}},
     "can't be sent through the API"),
])
def test_drafts_that_a_platform_would_refuse_are_named_before_review(draft, problem):
    errors, _ = platform_rules.check(draft)
    assert any(problem in error for error in errors), errors


def test_valid_and_unknown_platform_drafts_pass_with_advice_only():
    assert platform_rules.check(_post("instagram", media=[IMAGE])) == ([], [])
    assert platform_rules.check(_post("x", "y" * 300)) == ([], ["Over 280 characters needs X Premium on the connected account."])
    assert platform_rules.check(_post("wordpress")) == ([], [])
    assert platform_rules.check(_post("reddit", title="A question")) == ([], [])


def test_every_platform_has_a_channel_file_that_covers_formats_refusals_and_public_questions():
    for platform, rule in platform_rules.rules().items():
        text = (CHANNELS / f"{rule['channel']}.md").read_text(encoding="utf-8")
        for section in ("## Formats and media", "## When the platform says no", "## Public questions"):
            assert section in text, (platform, section)
        assert re.search(r"^Checked \d{4}-\d{2}-\d{2}\.$", text, re.MULTILINE), platform


@pytest.mark.parametrize("options, expected, choice", [
    (ACCOUNTS[:1], "1784", "only"),
    ([*ACCOUNTS, {"id": "1786", "name": "CLOZVA", "handle": "clozva_shop"}], "1786", "brand"),
    ([*ACCOUNTS, {"id": "1787", "name": "Studio", "handle": "clozvaa"}], "1787", "brand"),
    ([*ACCOUNTS, {"id": "1788", "name": "Clozva", "handle": "clozva"}, {"id": "1789", "handle": "clozvaofficial"}], "1788", "brand"),
    (ACCOUNTS, None, "choose"),
    ([{"id": "1", "handle": "clozvashop"}, {"id": "2", "handle": "clozvastore"}], None, "choose"),
])
def test_the_account_is_the_only_connected_one_or_the_brand_match_or_the_reviewers_choice(options, expected, choice):
    account, how = account_choice.pick(options, {"clozva"}, set())
    assert (account and account["id"], how) == (expected, choice)


def test_the_verified_profile_on_the_same_platform_counts_as_the_brand(tmp_path):
    atomic_config_write(tmp_path / "oma/brand/config.yaml", {"name": "Retail Co", "social": [
        {"platform": "instagram", "status": "verified", "url": "https://www.instagram.com/sneakerlab/"},
        {"platform": "x", "status": "verified", "url": "https://x.com/shiva.r"}]})
    names, handles = account_choice.brand_terms(tmp_path, "instagram")
    assert (names, handles) == ({"retailco"}, {"sneakerlab"})
    assert account_choice.pick(ACCOUNTS, names, handles)[0]["id"] == "1785"


@pytest.mark.parametrize("mode", ["approve", "yolo"])
def test_a_reviewer_chooses_the_account_when_none_matches_the_brand(bundle, clock, mode):
    home = _campaign(bundle, mode, {"id": "brand", "name": "Clozva", "description": "Clogs."})
    saved = publications.save_publication(home, "demo", AUTHOR, {
        **_post("instagram", media=[IMAGE]), "account": {"id": "ignored"}, "account_options": ACCOUNTS})
    assert saved["status"] == "pending_approval" and saved["task_id"] is None
    assert saved["account_choice"] == "choose" and "account" not in saved and saved["account_options"] == ACCOUNTS
    for wrong in (None, "9999"):
        with pytest.raises(publications.PublicationError, match="Choose which connected account"):
            publications.approve_publication(home, "demo", saved["id"], 1, "operator", account_id=wrong)
    approved = publications.approve_publication(home, "demo", saved["id"], 1, "operator", account_id="1785")
    assert approved["revision"] == 1 and approved["account"] == ACCOUNTS[1]
    assert approved["account_choice"] == "chosen" and "account_options" not in approved and approved["task_id"]
    claimed = publications.claim_publication(home, "demo", PUBLISHER, saved["id"], 1)
    assert claimed["account"] == ACCOUNTS[1]


def test_a_brand_account_is_picked_and_a_named_account_needs_no_choice(bundle, clock):
    home = _campaign(bundle, "yolo", {"id": "brand", "name": "Clozva", "description": "Clogs."})
    options = [*ACCOUNTS, {"id": "1790", "name": "Clozva Official", "handle": "clozva.official"}]
    saved = publications.save_publication(home, "demo", AUTHOR, {**_post("instagram", media=[IMAGE]),
                                                                  "account_options": options})
    assert saved["account"]["id"] == "1790" and saved["account_choice"] == "brand" and saved["task_id"]
    # Only OMA sets account_choice; an agent's value is dropped.
    single = publications.save_publication(home, "demo", AUTHOR, {**_post("x"), "account_choice": "choose",
                                                                   "account": {"id": "only"}})
    assert single["account"] == {"id": "only"} and "account_choice" not in single and single["task_id"]


def test_a_text_only_instagram_post_is_refused_with_what_to_fix(bundle, clock):
    home = _campaign(bundle)
    with pytest.raises(publications.PublicationError, match="Use the brand's own assets first") as refused:
        publications.save_publication(home, "demo", AUTHOR, {**_post("instagram"), "account": {"id": "1"}})
    assert refused.value.status == 422
    assert publications.list_publications(home, "demo")["publications"] == []
    advised = publications.save_publication(home, "demo", AUTHOR, {**_post("x", "z" * 300), "account": {"id": "1"}})
    assert advised["warnings"] == ["Over 280 characters needs X Premium on the connected account."]
    with pytest.raises(publications.PublicationError, match="already names its account"):
        publications.approve_publication(home, "demo", advised["id"], 1, "operator", account_id="1")


def _running_claim(home: Path, publication: dict) -> tuple[str, str]:
    with connect_closing(board="campaign-demo") as conn:
        spawned = []
        dispatch_once(conn, board="campaign-demo", spawn_fn=lambda card, *_: spawned.append(card.id))
        assert spawned == [publication["task_id"]]
    claim = publications.claim_publication(home, "demo", PUBLISHER, publication["id"], publication["revision"])
    return publication["task_id"], claim["claim_token"]


def test_a_platform_limit_holds_the_card_until_its_reset_time_then_hands_it_back(bundle, clock):
    home = _campaign(bundle)
    saved = publications.save_publication(home, "demo", AUTHOR, {**_post("x"), "account": {"id": "1"}})
    approved = publications.approve_publication(home, "demo", saved["id"], 1, "operator")
    task, token = _running_claim(home, approved)
    for bad in ("2034-12-31T23:00:00Z", "2035-01-09T00:00:00Z"):
        with pytest.raises(publications.PublicationError, match="within 7 days"):
            publications.retry_publication(home, "demo", PUBLISHER, saved["id"], 1, token, bad, "Rate limited.")
    with pytest.raises(publications.PublicationError, match="does not own"):
        publications.retry_publication(home, "demo", PUBLISHER, saved["id"], 1, "0" * 32, "2035-01-01T01:00:00Z", "x")
    waiting = publications.retry_publication(home, "demo", PUBLISHER, saved["id"], 1, token,
                                             "2035-01-01T01:00:00Z", "X returned 429; resets at 01:00 UTC.")
    assert waiting["status"] == "approved" and waiting["scheduled_at"] == "2035-01-01T01:00:00+00:00"
    assert waiting["delivery_waits"] == 1 and waiting["wait_reason"] == "X returned 429; resets at 01:00 UTC."
    [preview] = publications.list_publications(home, "demo")["publications"]
    assert preview["scheduled_hold"]
    with connect_closing(board="campaign-demo") as conn:
        card = kanban_db.get_task(conn, task)
        assert card.status == "scheduled" and card.current_run_id is None
        spawned = []
        dispatch_once(conn, board="campaign-demo", spawn_fn=lambda card, *_: spawned.append(card.id))
        assert spawned == []
    with pytest.raises(publications.PublicationError):
        publications.claim_publication(home, "demo", PUBLISHER, saved["id"], 1)
    clock[0] += timedelta(hours=1, minutes=1)
    task, token = _running_claim(home, waiting)
    data = home / "oma/campaigns/demo/data.sqlite3"
    with sqlite3.connect(data) as conn:
        conn.execute("UPDATE publications SET delivery_attempts = 3 WHERE id = ?", (saved["id"],))
    with pytest.raises(publications.PublicationError, match="already waited 3 times"):
        publications.retry_publication(home, "demo", PUBLISHER, saved["id"], 1, token, "2035-01-01T03:00:00Z", "Again.")
    with pytest.raises(publications.PublicationError, match="next_step must be one of"):
        publications.finish_publication(home, "demo", PUBLISHER, saved["id"], 1, token,
                                        {"error": "Window closed.", "next_step": "later"})
    failed = publications.finish_publication(home, "demo", PUBLISHER, saved["id"], 1, token,
                                             {"error": "Messaging window closed.", "next_step": "manual"})
    assert failed["status"] == "failed" and failed["result"] == {"error": "Messaging window closed.", "next_step": "manual"}


def test_agents_are_told_how_to_pick_accounts_media_and_waits(bundle):
    home = _campaign(bundle)
    writer = (home / "profiles/demo__worker/SOUL.md").read_text(encoding="utf-8")
    publisher = (home / "profiles/demo__publisher/SOUL.md").read_text(encoding="utf-8")
    assert "`account_options`" in writer and "Never take the account from a handle in brand research" in writer
    assert str(home / "oma/brand") in writer and "Show the real product from brand photos" in writer
    assert "invite the person to message the brand" in writer
    assert "do not compare it with the brand" in publisher and "Never drop media" in publisher
    body = publications._task_body("pub-example", 3)
    assert "`hermes --run-module hermes_cli.oma_campaigns.publications retry pub-example 3`" in body
    assert "Do not wait or loop inside this run" in body
