"""A reply says what it answers (a post, a comment, a chat message or a review), so Approvals shows it in place."""

from datetime import UTC, datetime

import pytest

from hermes_cli.config import atomic_config_write
from hermes_cli.oma_campaigns import publications, reply_targets
from hermes_cli.oma_campaigns.schema import validate_record
from hermes_cli.oma_campaigns.source import read_mapping
from tests.oma_campaign_fixtures import bundle

AUTHOR = "demo__worker"


def _reply(platform: str, **target) -> dict:
    return {"kind": "reply", "platform": platform, "account": {"id": "1"}, "content": {"text": "Happy to help."},
            "target": {"id": "x1", **target}}


@pytest.mark.parametrize("platform, target, kind", [
    ("reddit", {"id": "t1_kxyz789"}, "comment"),
    ("reddit", {"id": "t3_1abc23"}, "post"),
    ("reddit", {"url": "https://www.reddit.com/r/selfhosted/comments/1abc23/slides_offline/kxyz789/"}, "comment"),
    ("reddit", {"url": "https://www.reddit.com/r/selfhosted/comments/1abc23/comment/kxyz789/"}, "comment"),
    ("reddit", {"url": "https://www.reddit.com/r/selfhosted/comments/1abc23/slides_offline/"}, "post"),
    ("reddit", {"url": "https://redd.it/1abc23"}, "post"),
    ("youtube", {"url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ&lc=UgzA1b2C3d4E5f6G7h8i9J0k"}, "comment"),
    ("youtube", {"id": "UgzA1b2C3d4E5f6G7h8i9J0kAaABAg"}, "comment"),
    ("youtube", {"id": "dQw4w9WgXcQ"}, "post"),
    ("youtube", {"url": "https://youtu.be/dQw4w9WgXcQ"}, "post"),
    ("facebook", {"url": "https://www.facebook.com/presenton/posts/123?comment_id=456"}, "comment"),
    ("facebook", {"url": "https://www.facebook.com/groups/selfhosted/posts/123/"}, "post"),
    ("instagram", {"url": "https://www.instagram.com/p/C1a2b3/c/17890/"}, "comment"),
    ("instagram", {"url": "https://www.instagram.com/p/C1a2b3/"}, "post"),
    ("linkedin", {"id": "urn:li:comment:(urn:li:activity:7123,7456)"}, "comment"),
    ("linkedin", {"url": "https://www.linkedin.com/feed/update/urn:li:activity:7123/?commentUrn=urn%3Ali%3Acomment%3A%28activity%3A7123%2C7456%29"}, "comment"),
    ("linkedin", {"id": "urn:li:activity:7123"}, "post"),
    ("github", {"url": "https://github.com/acme/site/issues/12#issuecomment-99"}, "comment"),
    ("github", {"url": "https://github.com/acme/site/discussions/7"}, "post"),
    ("x", {"id": "1890"}, "post"),
    ("threads", {"id": "1890"}, "post"),
    ("discord", {"id": "1234"}, "message"),
    ("telegram", {"id": "55"}, "message"),
    ("google-business-profile", {"id": "review-1"}, "review"),
])
def test_oma_reads_what_a_reply_answers_from_its_platform_id_or_link(platform, target, kind):
    assert reply_targets.target_type(_reply(platform, **target)) == kind


@pytest.mark.parametrize("draft", [
    _reply("hacker-news", url="https://news.ycombinator.com/item?id=4001"),
    _reply("instagram", id="17890"),
    _reply("reddit", url="https://www.reddit.com/r/selfhosted/s/AbCd"),
    {"kind": "post", "platform": "reddit", "content": {"text": "Release notes"}},
])
def test_a_reply_oma_cannot_place_and_a_post_say_nothing(draft):
    assert reply_targets.target_type(draft) is None


def test_the_writer_saying_what_it_answers_wins():
    draft = _reply("hacker-news", type="comment", url="https://news.ycombinator.com/item?id=4001")
    assert reply_targets.target_type(draft) == "comment"
    assert reply_targets.target_type(_reply("reddit", id="t3_1abc23", type="comment")) == "comment"


def test_a_reply_to_a_comment_carries_its_post_and_the_writers_reasons():
    draft = {
        **_reply("reddit", type="comment", url="https://www.reddit.com/r/selfhosted/comments/1abc23/x/kxyz789/",
                 author_handle="kdelta", text="Which one works offline?", posted_at="2035-01-01T09:30:00+05:45",
                 stats={"score": 12, "comments": 0}),
        "rationale": "kdelta asked which tool works offline, so this answers that first.",
        "checks": ["Says we make it", "No link"],
    }
    draft["target"]["parent"] = {"id": "t3_1abc23", "title": "Self-hosted slide tools?", "author_handle": "maya",
                                 "posted_at": "2035-01-01T04:00:00Z", "stats": {"score": 34, "comments": 21}}
    draft["target"]["community"] = "r/selfhosted"
    validate_record("publication", draft, "Draft")


@pytest.mark.parametrize("change, field", [
    ({"type": "thread"}, "type"),
    ({"posted_at": "yesterday"}, "posted_at"),
    ({"stats": {"score": -1}}, "score"),
    ({"stats": {"likes": 3}}, "likes"),
    ({"parent": {"id": "p", "subreddit": "x"}}, "subreddit"),
])
def test_a_reply_target_the_schema_does_not_know_is_refused(change, field):
    draft = _reply("reddit")
    draft["target"].update(change)
    with pytest.raises(ValueError):
        validate_record("publication", draft, "Draft")


def test_checks_are_a_few_short_distinct_phrases():
    with pytest.raises(ValueError):
        validate_record("publication", {**_reply("x"), "checks": [f"Check {n}" for n in range(7)]}, "Draft")
    with pytest.raises(ValueError):
        validate_record("publication", {**_reply("x"), "checks": ["No link", "No link"]}, "Draft")
    with pytest.raises(ValueError):
        validate_record("publication", {**_reply("x"), "rationale": " "}, "Draft")


@pytest.fixture
def home(bundle, monkeypatch):
    monkeypatch.setattr(publications, "_now", lambda: datetime(2035, 1, 1, tzinfo=UTC).isoformat())
    home, source, cli = bundle
    path = source / "campaigns/demo/config.yaml"
    atomic_config_write(path, {**read_mapping(path), "model": "provider/test-model", "mode": "approve"})
    assert cli(["install", "demo"]) == 0
    assert cli(["lifecycle", "demo", "resumed"]) == 0
    return home


def test_approvals_read_what_a_saved_reply_answers_and_the_reviewers_words_drop_the_checks(home):
    draft = {**_reply("reddit", id="t1_kxyz789"), "scheduled_at": "2035-01-01T00:00:00Z",
             "rationale": "It answers the question first.", "checks": ["No link"]}
    saved = publications.save_publication(home, "demo", AUTHOR, draft)
    [listed] = publications.list_publications(home, "demo")["publications"]
    # The saved target stays exactly as the writer gave it; the view says what it answers beside it.
    assert saved["target"] == listed["target"] == {"id": "t1_kxyz789"}
    assert saved["target_type"] == listed["target_type"] == "comment"
    assert listed["rationale"] == "It answers the question first." and listed["checks"] == ["No link"]
    # The reviewer sees which campaign agent wrote it, and a reviewer's own words keep that agent.
    assert saved["author"] == listed["author"] == AUTHOR
    edited = publications.edit_publication(home, "demo", saved["id"], 1, "operator", "Happy to help, here is how.")
    assert edited["target_type"] == "comment" and edited["rationale"] == "It answers the question first."
    assert "checks" not in edited
    assert edited["author"] == AUTHOR
