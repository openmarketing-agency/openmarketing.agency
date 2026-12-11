"""The publication calendar places every saved publication on the day it goes live, across campaigns."""

from datetime import UTC, datetime
import json

import pytest

from hermes_cli.config import atomic_config_write
from hermes_cli.kanban_db_connect import connect_closing
from hermes_cli.kanban_db_dispatch import dispatch_once
from hermes_cli.oma_campaigns import publications
from hermes_cli.oma_campaigns.source import read_mapping
from hermes_cli.oma_campaigns.storage import connect_campaign_data
from hermes_cli.oma_workspace.calendar import publication_calendar
from hermes_cli.oma_workspace.errors import WorkspaceError
from tests.oma_campaign_fixtures import bundle

AUTHOR = "demo__worker"
PUBLISHER = "demo__publisher"
NOW = "2035-01-01T00:00:00Z"
POST = {"kind": "post", "platform": "x", "account": {"id": "fixture", "name": "Demo"}, "content": {"text": "Exact copy"},
        "scheduled_at": NOW}
UNROUTED = {"kind": "post", "content": {"text": "No destination"}, "scheduled_at": "2035-01-03T08:00:00Z"}
JANUARY = ("2035-01-01T00:00:00Z", "2035-02-01T00:00:00Z")


@pytest.fixture
def home(bundle, monkeypatch):
    monkeypatch.setattr(publications, "_now", lambda: datetime(2035, 1, 1, tzinfo=UTC).isoformat())
    home, source, cli = bundle
    path = source / "campaigns/demo/config.yaml"
    atomic_config_write(path, {**read_mapping(path), "model": "provider/test-model", "mode": "control"})
    assert cli(["install", "demo"]) == 0
    assert cli(["lifecycle", "demo", "resumed"]) == 0
    return home


def save(home, **fields):
    return publications.save_publication(home, "demo", AUTHOR, {**POST, **fields})


def by_id(calendar):
    return {item["id"]: item for item in calendar["publications"]}


def test_calendar_places_scheduled_published_and_legacy_unscheduled_publications(home):
    scheduled = save(home, scheduled_at="2035-01-10T09:30:00+05:45")
    later = save(home, scheduled_at="2035-03-01T00:00:00Z")
    draft = publications.save_publication(home, "demo", AUTHOR, UNROUTED)
    legacy = save(home)
    directory, _ = publications._campaign(home, "demo")
    with connect_campaign_data(directory, write=True) as conn:  # saved before release times were required
        conn.execute("UPDATE publications SET scheduled_at = NULL WHERE id = ?", (legacy["id"],))
    sent = save(home)
    sent = publications.approve_publication(home, "demo", sent["id"], 1, "operator", schedule_version=sent["schedule_version"])
    with connect_closing(board="campaign-demo") as conn:  # the publisher claims from its running task
        dispatch_once(conn, board="campaign-demo", spawn_fn=lambda *_: None)
    claim = publications.claim_publication(home, "demo", PUBLISHER, sent["id"], 1)
    publications.finish_publication(home, "demo", PUBLISHER, sent["id"], 1, claim["claim_token"],
                                    {"provider_id": "x-1", "url": "https://x.com/demo/status/1"})

    items = by_id(publications.calendar_publications(home, *JANUARY))

    assert later["id"] not in items
    assert items[scheduled["id"]]["calendar_basis"] == "scheduled"
    assert items[scheduled["id"]]["calendar_at"] == "2035-01-10T03:45:00+00:00"
    assert items[scheduled["id"]]["schedule_editable"] and items[scheduled["id"]]["campaign_id"] == "demo"
    assert items[sent["id"]]["calendar_basis"] == "published" and items[sent["id"]]["url"].startswith("https://x.com/")
    assert items[draft["id"]]["status"] == "draft" and items[draft["id"]]["calendar_at"] == "2035-01-03T08:00:00+00:00"
    assert items[legacy["id"]]["calendar_basis"] == "unscheduled" and items[legacy["id"]]["calendar_at"] is None
    assert items[legacy["id"]]["account"] == {"id": "fixture", "name": "Demo"}
    assert later["id"] in by_id(publications.calendar_publications(home, "2035-02-15T00:00:00Z", "2035-03-15T00:00:00Z"))


def test_agents_read_their_campaign_calendar_from_now(home, monkeypatch, capsys):
    soon, far = save(home, scheduled_at="2035-01-05T00:00:00Z"), save(home, scheduled_at="2035-01-25T00:00:00Z")
    monkeypatch.setattr(publications, "get_hermes_home", lambda: home / "profiles/demo__orchestrator")
    capsys.readouterr()
    with pytest.raises(SystemExit):
        publications.main(["calendar"])
    capsys.readouterr()
    assert publications.main(["calendar", "--days", "14"]) == 0
    listed = by_id(json.loads(capsys.readouterr().out))
    assert soon["id"] in listed and far["id"] not in listed
    assert publications.main(["calendar", "--days", "30"]) == 0
    assert far["id"] in by_id(json.loads(capsys.readouterr().out))


def test_a_draft_and_a_held_release_can_be_moved_from_the_calendar(home):
    draft = publications.save_publication(home, "demo", AUTHOR, UNROUTED)
    moved = publications.change_publication_schedule(home, "demo", draft["id"], 1, draft["schedule_version"], "draft",
                                                     "2035-01-20T10:00:00Z")
    assert moved["status"] == "draft" and moved["scheduled_at"] == "2035-01-20T10:00:00+00:00"
    with pytest.raises(publications.PublicationError, match="future"):
        publications.change_publication_schedule(home, "demo", draft["id"], 1, moved["schedule_version"], "draft",
                                                 "2034-12-01T00:00:00Z")

    held = save(home, scheduled_at="2035-01-05T00:00:00Z")
    held = publications.approve_publication(home, "demo", held["id"], 1, "operator", schedule_version=held["schedule_version"])
    items = by_id(publications.calendar_publications(home, *JANUARY))
    assert items[draft["id"]]["calendar_at"] == "2035-01-20T10:00:00+00:00"
    assert items[held["id"]]["status"] == "approved" and items[held["id"]]["schedule_editable"]


def test_workspace_calendar_validates_its_range_and_campaign(home):
    saved = save(home, scheduled_at="2035-01-02T00:00:00Z")
    query = "start=2035-01-01T00%3A00%3A00%2B00%3A00&end=2035-02-01T00%3A00%3A00Z"
    assert saved["id"] in by_id(publication_calendar(home / "oma", query))
    assert saved["id"] in by_id(publication_calendar(home / "oma", query + "&campaign=demo"))
    for bad in ("start=2035-01-01T00:00:00Z", query + "&campaign=../x", query + "&extra=1",
                "start=2035-01-01T00:00:00Z&end=2035-06-01T00:00:00Z",
                "start=2035-01-01T00:00:00+00:00&end=2035-02-01T00:00:00Z"):
        with pytest.raises(WorkspaceError) as caught:
            publication_calendar(home / "oma", bad)
        assert caught.value.status == 422
    with pytest.raises(WorkspaceError) as caught:
        publication_calendar(home / "oma", query + "&campaign=missing")
    assert caught.value.status == 404


def test_workspace_server_serves_the_calendar_route(home):
    from http.client import HTTPConnection
    import json
    from threading import Thread

    from hermes_cli.oma_workspace.server import WorkspaceHTTPServer

    saved = save(home, scheduled_at="2035-01-02T00:00:00Z")
    key = "a" * 64
    server = WorkspaceHTTPServer(("127.0.0.1", 0), home / "oma", key)
    Thread(target=server.serve_forever, daemon=True).start()
    try:
        def get(path):
            conn = HTTPConnection("127.0.0.1", server.server_address[1], timeout=10)
            conn.request("GET", path, headers={"Authorization": f"Bearer {key}"})
            response = conn.getresponse()
            return response.status, json.loads(response.read())

        status, body = get("/workspace/calendar?start=2035-01-01T00%3A00%3A00Z&end=2035-02-01T00%3A00%3A00Z")
        assert status == 200 and [item["id"] for item in body["publications"]] == [saved["id"]]
        assert get("/workspace/calendar")[0] == 404
        assert get("/workspace/calendar?start=2035-01-01T00%3A00%3A00Z")[0] == 422
    finally:
        server.shutdown()
        server.server_close()
