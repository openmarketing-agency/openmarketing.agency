"""Social publications fit their platform, go out from the right connected account, and wait out platform limits."""

from datetime import UTC, datetime, timedelta
import json
from pathlib import Path
import re
import sqlite3

import pytest

from hermes_cli import kanban_db
from hermes_cli.config import atomic_config_write
from hermes_cli.kanban_db_connect import connect_closing
from hermes_cli.kanban_db_dispatch import dispatch_once
from hermes_cli.oma_campaigns import platform_rules, publications
from hermes_cli.oma_campaigns.source import read_mapping
from tests import oma_campaign_fixtures

bundle = oma_campaign_fixtures.bundle

AUTHOR = "demo__worker"
PUBLISHER = "demo__publisher"
CHANNELS = Path(__file__).resolve().parents[2] / "skills/oma/oma-campaigns/channels"
IMAGE = {"asset_id": "hero", "kind": "image", "url": "https://cdn.example/hero.jpg", "alt_text": "A lime clog."}
ACCOUNTS = [{"id": "1784", "name": "Shiva", "handle": "shiva.r"},
            {"id": "1785", "name": "Sneaker Lab", "handle": "sneakerlab"}]


def _post(platform: str, text: str = "New colours.", **content) -> dict:
    return {"kind": "post", "platform": platform, "content": {"text": text, **content},
            "scheduled_at": publications._now()}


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
    (_post("youtube", title="Launch", media=[IMAGE]), "YouTube posts take a video, not image"),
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


def test_a_thread_is_checked_post_by_post():
    chain = "\n---\n".join(["z" * 400] * 3)
    assert platform_rules.check(_post("threads", chain)) == ([], [])
    errors, _ = platform_rules.check(_post("threads", "\n---\n".join(["z" * 400, "z" * 600])))
    assert errors == ["Threads posts are at most 500 characters; post 2 of the thread has 600."]
    assert platform_rules.check(_post("x", "\n---\n".join(["y" * 270] * 4))) == ([], [])
    # Platforms without threads still measure the whole text.
    errors, _ = platform_rules.check(_post("telegram", "\n---\n".join(["t" * 3000] * 2)))
    assert errors and "this has" in errors[0]


def test_every_platform_has_a_channel_file_that_covers_formats_refusals_and_public_questions():
    for platform, rule in platform_rules.rules().items():
        text = (CHANNELS / f"{rule['channel']}.md").read_text(encoding="utf-8")
        for section in ("## Formats and media", "## When the platform says no", "## Public questions"):
            assert section in text, (platform, section)
        assert re.search(r"^Checked \d{4}-\d{2}-\d{2}\.$", text, re.MULTILINE), platform


@pytest.mark.parametrize("mode", ["approve", "yolo"])
def test_agent_can_submit_separate_publications_to_two_explicit_accounts(bundle, clock, mode):
    home = _campaign(bundle, mode, {"id": "brand", "name": "Sneaker Lab", "description": "Clogs.",
                                    "channels": {"social": [{"platform": "instagram", "status": "verified",
                                                             "url": "https://www.instagram.com/sneakerlab/"}]}})
    draft = {**_post("instagram", media=[IMAGE]), "account_options": [*ACCOUNTS, ACCOUNTS[0]],
             "scheduled_at": "2035-01-01T01:00:00Z"}
    first = publications.save_publication(home, "demo", AUTHOR, {**draft, "account": ACCOUNTS[0]})
    assert [item["account"] for item in publications.list_publications(home, "demo")["publications"]] == ACCOUNTS[:1]
    second = publications.save_publication(home, "demo", AUTHOR, {**draft, "account": ACCOUNTS[1]})
    assert [first["account"], second["account"]] == ACCOUNTS
    assert first["id"] != second["id"]
    assert first["scheduled_at"] == second["scheduled_at"] == "2035-01-01T01:00:00+00:00"
    listed = publications.list_publications(home, "demo")["publications"]
    assert {item["id"]: item["account"] for item in listed} == {first["id"]: ACCOUNTS[0], second["id"]: ACCOUNTS[1]}
    if mode == "approve":
        assert first["status"] == second["status"] == "pending_approval"
        assert not first["task_id"] and not second["task_id"]
        first = publications.approve_publication(home, "demo", first["id"], 1, "operator", schedule_version=1)
        still_pending = publications.get_publication(home, "demo", AUTHOR, second["id"])
        assert still_pending["status"] == "pending_approval" and still_pending["task_id"] is None
        second = publications.approve_publication(home, "demo", second["id"], 1, "operator", schedule_version=1)
    assert first["task_id"] and second["task_id"] and first["task_id"] != second["task_id"]


@pytest.mark.parametrize("options", [ACCOUNTS[:1], ACCOUNTS])
@pytest.mark.parametrize("kind", ["post", "reply"])
def test_options_without_an_explicit_account_remain_an_unqueued_draft(bundle, clock, options, kind):
    home = _campaign(bundle, "yolo", {"id": "brand", "name": "Shiva", "description": "Clogs."})
    draft = {"kind": kind, "platform": "x", "content": {"text": "Thanks!"}, "account_options": options,
             "scheduled_at": publications._now()}
    if kind == "reply":
        draft["target"] = {"id": "original-comment"}
    saved = publications.save_publication(home, "demo", AUTHOR, draft)
    assert saved["status"] == "draft" and saved["task_id"] is None
    assert "account" not in saved and "account_choice" not in saved
    assert publications.list_publications(home, "demo")["publications"] == []
    selected = publications.save_publication(home, "demo", AUTHOR, {**draft, "account": options[-1]},
                                             publication_id=saved["id"], revision=1)
    assert selected["id"] == saved["id"] and selected["revision"] == 2
    assert selected["account"] == options[-1] and selected["task_id"]
    assert len(publications.list_publications(home, "demo")["publications"]) == 1


def test_save_command_returns_only_the_explicit_accounts_approval_link(bundle, clock, monkeypatch, capsys):
    home = _campaign(bundle)
    draft = {**_post("x"), "account_options": ACCOUNTS, "account": ACCOUNTS[0]}
    monkeypatch.setattr(publications, "_agent_campaign", lambda: (home, "demo", AUTHOR))
    monkeypatch.setattr(publications, "_input", lambda: draft)
    capsys.readouterr()
    assert publications.main(["save"]) == 0
    saved = json.loads(capsys.readouterr().out)
    assert saved["account"] == ACCOUNTS[0] and saved["id"] in saved["approval_url"]
    assert "publications" not in saved


def test_an_explicit_account_is_checked_against_options_when_provided(bundle, clock):
    home = _campaign(bundle, "yolo", {"id": "brand", "name": "Clozva", "description": "Clogs."})
    draft = {**_post("instagram", media=[IMAGE]), "account_options": ACCOUNTS}
    explicit = publications.save_publication(home, "demo", AUTHOR, {**draft, "account": {"id": "1785"}})
    assert explicit["account"] == ACCOUNTS[1] and explicit["task_id"] and "publications" not in explicit
    with pytest.raises(ValueError, match="not in the campaign"):
        publications.save_publication(home, "demo", AUTHOR, {**draft, "account": {"id": "9999"}})
    # Only OMA sets account_choice; an agent's value is dropped.
    single = publications.save_publication(home, "demo", AUTHOR, {**_post("x"), "account_choice": "choose",
                                                                   "account": {"id": "only"}})
    assert single["account"] == {"id": "only"} and "account_choice" not in single and single["task_id"]
    assert len(publications.list_publications(home, "demo")["publications"]) == 2


def test_a_text_only_instagram_post_is_refused_with_what_to_fix(bundle, clock):
    home = _campaign(bundle)
    with pytest.raises(publications.PublicationError, match="Add a compatible cleared or original asset") as refused:
        publications.save_publication(home, "demo", AUTHOR, {**_post("instagram"), "account": {"id": "1"}})
    assert refused.value.status == 422
    assert publications.list_publications(home, "demo")["publications"] == []
    media = {**IMAGE, "url": "https://cdn.example/illustrated-hero.jpg", "alt_text": "Illustration of a lime clog."}
    saved = publications.save_publication(home, "demo", AUTHOR, {
        **_post("instagram", media=[media]), "account": {"id": "1"},
    })
    assert saved["id"]
    advised = publications.save_publication(home, "demo", AUTHOR, {**_post("x", "z" * 300), "account": {"id": "1"}})
    assert advised["warnings"] == ["Over 280 characters needs X Premium on the connected account."]
    with pytest.raises(publications.PublicationError, match="already names its account"):
        publications.approve_publication(home, "demo", advised["id"], 1, "operator", account_id="1",
                                         schedule_version=advised["schedule_version"])


def _running_claim(home: Path, publication: dict) -> tuple[str, str]:
    with connect_closing(board="campaign-demo") as conn:
        spawned = []
        dispatch_once(conn, board="campaign-demo", spawn_fn=lambda card, *_: spawned.append((card.id, card.assignee)))
        assert [card for card, assignee in spawned if assignee == PUBLISHER] == [publication["task_id"]]
    claim = publications.claim_publication(home, "demo", PUBLISHER, publication["id"], publication["revision"])
    return publication["task_id"], claim["claim_token"]


def test_waiting_for_one_delivery_does_not_repeat_the_successful_account(bundle, clock):
    home = _campaign(bundle)
    first, second = [publications.save_publication(home, "demo", AUTHOR, {**_post("x"), "account": account})
                     for account in ACCOUNTS]
    first = publications.approve_publication(home, "demo", first["id"], 1, "operator", schedule_version=1)
    _, first_token = _running_claim(home, first)
    done = publications.finish_publication(home, "demo", PUBLISHER, first["id"], 1, first_token,
                                           {"provider_id": "first-post-id"})
    assert done["status"] == "published"
    with connect_closing(board="campaign-demo") as conn:
        card = kanban_db.get_task(conn, first["task_id"])
        assert card is not None
        # The publisher ends its card after delivering; one card per profile runs at a time.
        assert kanban_db.complete_task(conn, card.id, summary="Published.", expected_run_id=card.current_run_id)
    second = publications.approve_publication(home, "demo", second["id"], 1, "operator", schedule_version=1)
    _, second_token = _running_claim(home, second)
    waiting = publications.retry_publication(home, "demo", PUBLISHER, second["id"], 1, second_token,
                                             "2035-01-01T01:00:00Z", "Rate limited")
    assert waiting["delivery_waits"] == 1 and waiting["account"] == ACCOUNTS[1]
    clock[0] += timedelta(hours=1, minutes=1)
    _, token = _running_claim(home, waiting)
    publications.finish_publication(home, "demo", PUBLISHER, second["id"], 1, token,
                                    {"provider_id": "second-post-id"})
    assert publications.get_publication(home, "demo", AUTHOR, first["id"]) == done


def test_a_platform_limit_holds_the_card_until_its_reset_time_then_hands_it_back(bundle, clock):
    home = _campaign(bundle)
    saved = publications.save_publication(home, "demo", AUTHOR, {**_post("x"), "account": {"id": "1"}})
    approved = publications.approve_publication(home, "demo", saved["id"], 1, "operator",
                                                schedule_version=saved["schedule_version"])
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
    assert "Never take the account from a handle in brand research" in writer
    assert "one explicit `account` per save" in writer
    assert "save a separate publication for each account" in writer
    assert str(home / "oma/brand") in writer
    assert "Use what fits the brief" in writer
    assert "Make illustrative mockups distinct from actual product evidence" in writer
    assert "If media is missing, make a simpler compatible asset" in writer
    assert "invite the person to message the brand" in writer
    assert "do not compare it with the brand" in publisher and "Never drop media" in publisher
    body = publications._task_body("pub-example", 3)
    assert "`hermes --run-module hermes_cli.oma_campaigns.publications retry pub-example 3`" in body
    assert "Do not wait or loop inside this run" in body


def _published_preview(home: Path) -> dict:
    from hermes_cli.oma_workspace import previews

    source = home / "designer-out"
    source.mkdir(exist_ok=True)
    (source / "card.jpg").write_bytes(b"\xff\xd8\xff\xe0 jpeg bytes")
    previews.publish("demo", "hero-card", source, title="Hero card", entry="card.jpg", home=home)
    return {"name": "hero-card", "version": 1, "file": "card.jpg"}


def test_instagram_media_can_be_a_preview_file_reviewed_before_anything_is_public(bundle, clock):
    home = _campaign(bundle)
    media = {"asset_id": "hero", "kind": "image", "alt_text": "A lime clog.", "preview": _published_preview(home)}
    saved = publications.save_publication(home, "demo", AUTHOR, {**_post("instagram", media=[media]),
                                                                  "account": {"id": "1"}})
    assert saved["content"]["media"][0]["preview"]["file"] == "card.jpg"
    missing = {**media, "preview": {**media["preview"], "file": "other.jpg"}}
    with pytest.raises(publications.PublicationError, match="isn't published for this campaign") as refused:
        publications.save_publication(home, "demo", AUTHOR, {**_post("instagram", media=[missing]),
                                                              "account": {"id": "1"}})
    assert refused.value.status == 422
    wrong_kind = {**media, "kind": "video"}
    with pytest.raises(publications.PublicationError, match="is image/jpeg, not video"):
        publications.save_publication(home, "demo", AUTHOR, {**_post("instagram", media=[wrong_kind]),
                                                              "account": {"id": "1"}})
    assert platform_rules.check(_post("threads", media=[media])) == ([], [])
    # TikTok only fetches from the app's verified domain, so a preview file can't stand in there.
    errors, _ = platform_rules.check(_post("tiktok", media=[{**media, "kind": "video"}]))
    assert errors == ["TikTok fetches media from a public link: give every media item a public https `url`."]


def test_the_publisher_uploads_preview_media_through_the_composio_sandbox(bundle, clock, monkeypatch):
    import base64

    import httpx2

    from hermes_cli.oma_campaigns import media as publication_media

    home = _campaign(bundle)
    item = {"asset_id": "hero", "kind": "image", "alt_text": "A lime clog.", "preview": _published_preview(home)}
    saved = publications.save_publication(home, "demo", AUTHOR, {**_post("instagram", media=[item]),
                                                                  "account": {"id": "1"}})
    monkeypatch.setattr(publication_media, "_CHUNK", 8)
    cells = []

    def run_cells(_home, batch):
        cells.extend(batch)
        return ["OMA_OK"] * (len(batch) - 1) + ['OMA_UPLOAD {"s3key": "session_scope/p1/files/abc", '
                                                '"s3_url": "https://backend.composio.dev/api/v3/sl/xyz", "error": ""}']

    def handler(request):
        assert request.method == "HEAD" and str(request.url) == "https://backend.composio.dev/api/v3/sl/xyz"
        return httpx2.Response(302, headers={"location": "https://temp.example.r2.cloudflarestorage.com/f?X-Amz-Expires=3600"})

    with pytest.raises(publications.PublicationError, match="Only the campaign publisher"):
        publication_media.upload(home, "demo", AUTHOR, saved["id"], 1, run_cells=run_cells)
    with pytest.raises(publications.PublicationError, match="isn't approved yet"):
        publication_media.upload(home, "demo", PUBLISHER, saved["id"], 1, run_cells=run_cells)
    publications.approve_publication(home, "demo", saved["id"], 1, "operator", schedule_version=saved["schedule_version"])
    uploaded = publication_media.upload(home, "demo", PUBLISHER, saved["id"], 1, run_cells=run_cells,
                                        transport=httpx2.MockTransport(handler))
    assert uploaded == [{"asset_id": "hero", "kind": "image",
                         "file": {"name": "card.jpg", "mimetype": "image/jpeg", "s3key": "session_scope/p1/files/abc"},
                         "url": "https://temp.example.r2.cloudflarestorage.com/f?X-Amz-Expires=3600"}]
    # The file goes over in small base64 cells that rebuild it exactly, then one checked upload cell.
    chunks = [base64.b64decode(re.search(r"b64decode\('([^']*)'\)", cell).group(1)) for cell in cells[:-1]]
    assert b"".join(chunks) == b"\xff\xd8\xff\xe0 jpeg bytes" and len(chunks) == 2
    assert "'wb'" in cells[0] and all("'ab'" in cell for cell in cells[1:-1])
    assert "hashlib.md5" in cells[-1] and "upload_local_file" in cells[-1]
    with pytest.raises(publications.PublicationError, match="arrived incomplete"):
        publication_media.upload(home, "demo", PUBLISHER, saved["id"], 1,
                                 run_cells=lambda _home, batch: ["OMA_OK"] * (len(batch) - 1) + ["OMA_MISMATCH"])
    with pytest.raises(publications.PublicationError, match="didn't store media hero: quota"):
        publication_media.upload(home, "demo", PUBLISHER, saved["id"], 1, run_cells=lambda _home, batch: [
            'OMA_UPLOAD {"s3key": null, "s3_url": null, "error": "quota"}'])


def test_approved_preview_media_goes_out_from_the_consoles_public_files(bundle, clock, monkeypatch, tmp_path):
    from hermes_cli.oma_campaigns import media as publication_media

    static = tmp_path / "static"
    static.mkdir()
    monkeypatch.setenv("OMA_STATIC_DIR", str(static))
    monkeypatch.setenv("OMA_CONSOLE_URL", "https://oma.example.com")
    home = _campaign(bundle)
    item = {"asset_id": "hero", "kind": "image", "alt_text": "A lime clog.", "preview": _published_preview(home)}
    saved = publications.save_publication(home, "demo", AUTHOR, {**_post("instagram", media=[item]),
                                                                  "account": {"id": "1"}})
    with pytest.raises(publications.PublicationError, match="isn't approved yet"):
        publication_media.upload(home, "demo", PUBLISHER, saved["id"], 1)
    assert list(static.iterdir()) == []  # Nothing is public before approval.
    publications.approve_publication(home, "demo", saved["id"], 1, "operator", schedule_version=saved["schedule_version"])

    def no_sandbox(_home, _batch):
        raise AssertionError("A public Console needs no Composio upload.")

    uploaded = publication_media.upload(home, "demo", PUBLISHER, saved["id"], 1, run_cells=no_sandbox)
    [entry] = uploaded
    assert entry.keys() == {"asset_id", "kind", "url"}
    file_id = re.fullmatch(r"https://oma\.example\.com/static/([a-f0-9]{32})/card\.jpg", entry["url"]).group(1)
    assert (static / file_id / "card.jpg").read_bytes() == b"\xff\xd8\xff\xe0 jpeg bytes"
    # A retry reuses the same link rather than publishing another copy.
    assert publication_media.upload(home, "demo", PUBLISHER, saved["id"], 1, run_cells=no_sandbox) == uploaded
    assert [path.name for path in static.iterdir()] == [file_id]


def test_replies_can_go_out_without_approval_while_posts_still_wait(bundle, clock):
    home = _campaign(bundle)
    _home, source, cli = bundle
    reply = {"kind": "reply", "platform": "x", "content": {"text": "Yes, the rule starts January 1."},
             "target": {"id": "1890"}, "account": {"id": "1"}, "scheduled_at": publications._now()}
    held = publications.save_publication(home, "demo", AUTHOR, reply)
    assert held["status"] == "pending_approval" and held["task_id"] is None
    assert cli(["replies", "demo", "auto"]) == 0
    assert read_mapping(source / "campaigns/demo/config.yaml")["replies"] == "auto"
    sent = publications.save_publication(home, "demo", AUTHOR, reply)
    assert sent["status"] == "approved" and sent["approval"]["source"] == "automatic" and sent["task_id"]
    post = publications.save_publication(home, "demo", AUTHOR, {**_post("x"), "account": {"id": "1"}})
    assert post["status"] == "pending_approval" and post["task_id"] is None
    # The publisher is admitted to the automatically approved reply and may claim it.
    config = read_mapping(source / "campaigns/demo/config.yaml")
    directory = source / "campaigns/demo"
    assert publications.linked_publication_task(directory, sent["task_id"], require_human=True, config=config)
    assert not publications.linked_publication_task(directory, sent["task_id"], require_human=True)
    _task, token = _running_claim(home, sent)
    assert token
    # Only approve mode, only replies, and never what a person must approve.
    auto = {"mode": "approve", "replies": "auto"}
    assert publications.automatic_approval(auto, {"kind": "reply"})
    assert not publications.automatic_approval(auto, {"kind": "post"})
    assert not publications.automatic_approval({**auto, "mode": "control"}, {"kind": "reply"})
    assert not publications.automatic_approval({"mode": "approve"}, {"kind": "reply"})
    with pytest.raises(publications.PublicationError, match="Choose approve or auto"):
        publications.set_reply_approval(home, "demo", "sometimes")


def test_the_console_saves_reply_approval_with_the_mode(bundle, monkeypatch):
    from hashlib import sha256

    from hermes_cli.oma_workspace import server

    _home, source, _cli = bundle
    record = source / "campaigns/demo/config.yaml"
    commands = []
    monkeypatch.setattr(server, "run_campaign_command", lambda root, command, env: commands.append(command[3:]))
    revision = sha256(record.read_bytes()).hexdigest()
    saved = server.update_campaign_mode(source, "demo", {"revision": revision, "mode": "approve", "replies": "auto"})
    assert commands == [["mode", "demo", "approve"], ["replies", "demo", "auto"]]
    assert saved["replies"] == "approve" and saved["captchas"] == "ask"  # The stubbed commands wrote nothing.
    commands.clear()
    server.update_campaign_mode(source, "demo", {"revision": revision, "mode": "approve", "captchas": "skip"})
    assert commands == [["mode", "demo", "approve"], ["captcha-directories", "demo", "skip"]]
    commands.clear()
    server.update_campaign_mode(source, "demo", {"revision": revision, "mode": "yolo"})
    assert commands == [["mode", "demo", "yolo"]]
    for bad in ({"revision": revision, "mode": "approve", "replies": "sometimes"},
                {"revision": revision, "mode": "approve", "replies": "auto", "posts": "auto"},
                {"revision": revision, "mode": "approve", "captchas": "always"}):
        with pytest.raises(server.WorkspaceError):
            server.update_campaign_mode(source, "demo", bad)


def test_every_post_gets_its_own_image_or_video(bundle, clock):
    from hermes_cli.oma_workspace import previews

    home = _campaign(bundle)
    media = {"asset_id": "hero", "kind": "image", "alt_text": "A lime clog.", "preview": _published_preview(home)}
    first = publications.save_publication(home, "demo", AUTHOR, {**_post("instagram", media=[media]), "account": {"id": "1"}})
    # The same bytes under another preview name are the same picture.
    copy = home / "copy-out"
    copy.mkdir()
    (copy / "again.jpg").write_bytes(b"\xff\xd8\xff\xe0 jpeg bytes")
    previews.publish("demo", "hero-again", copy, title="Hero again", entry="again.jpg", home=home)
    again = {**media, "asset_id": "again", "preview": {"name": "hero-again", "version": 1, "file": "again.jpg"}}
    for reused in (media, again):
        with pytest.raises(publications.PublicationError, match=f"already used by publication {first['id']}") as refused:
            publications.save_publication(home, "demo", AUTHOR, {**_post("threads", "Another post", media=[reused]),
                                                                  "account": {"id": "1"}})
        assert refused.value.status == 422
    with pytest.raises(publications.PublicationError, match="same file as hero in this post"):
        publications.save_publication(home, "demo", AUTHOR, {**_post("instagram", media=[media, again]), "account": {"id": "1"}})
    linked = {"asset_id": "web", "kind": "image", "alt_text": "Shot", "url": "https://cdn.example.com/shot.jpg"}
    publications.save_publication(home, "demo", AUTHOR, {**_post("threads", media=[linked]), "account": {"id": "1"}})
    with pytest.raises(publications.PublicationError, match="already used"):
        publications.save_publication(home, "demo", AUTHOR, {**_post("threads", "Another post", media=[linked]),
                                                             "account": {"id": "1"}})
    # The very same post saved for a second account is one post with two destinations.
    assert publications.save_publication(home, "demo", AUTHOR, {**_post("threads", media=[linked]), "account": {"id": "2"}})
    # A new revision of the same post keeps its media, and a deleted post frees it.
    publications.save_publication(home, "demo", AUTHOR, {**_post("instagram", text="New words", media=[media]),
                                                         "account": {"id": "1"}}, publication_id=first["id"], revision=1)
    publications.delete_publication(home, "demo", first["id"], 2, "operator")
    assert publications.save_publication(home, "demo", AUTHOR, {**_post("threads", "Another post", media=[media]),
                                                                "account": {"id": "1"}})
