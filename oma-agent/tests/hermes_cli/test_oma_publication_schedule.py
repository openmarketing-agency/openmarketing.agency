"""A writer and operator hand a publication to a real, isolated Kanban dispatcher."""

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
import sqlite3
from threading import Barrier

import pytest

from hermes_cli import kanban_db
from hermes_cli.config import atomic_config_write
from hermes_cli.kanban_db_connect import connect_closing
from hermes_cli.kanban_db_dispatch import dispatch_once
from hermes_cli.oma_campaigns import publications
from hermes_cli.oma_campaigns.source import read_mapping
from hermes_cli.oma_workspace.publication_recovery import recover_publication_handoffs
from tests.oma_campaign_fixtures import bundle

AUTHOR = "demo__worker"
PUBLISHER = "demo__publisher"
POST = {"kind": "post", "platform": "x", "account": {"id": "fixture"}, "content": {"text": "Exact copy"},
        "scheduled_at": "2035-01-01T00:00:00Z"}


@pytest.fixture
def clock(monkeypatch):
    now = [datetime(2035, 1, 1, tzinfo=UTC)]
    monkeypatch.setattr(publications, "_now", lambda: now[0].isoformat())
    return now


def setup_campaign(bundle, mode):
    home, source, cli = bundle
    path = source / "campaigns/demo/config.yaml"
    atomic_config_write(path, {**read_mapping(path), "model": "provider/test-model", "mode": mode})
    assert cli(["install", "demo"]) == 0
    assert cli(["lifecycle", "demo", "resumed"]) == 0
    return home


@pytest.mark.parametrize("mode", ["approve", "control"])
def test_writer_approval_reschedule_and_due_dispatch(bundle, clock, mode):
    home = setup_campaign(bundle, mode)
    saved = publications.save_publication(home, "demo", AUTHOR, {**POST, "scheduled_at": "2035-01-01T06:45:00+05:45"})
    ident = saved["id"]
    assert saved["scheduled_at"] == "2035-01-01T01:00:00+00:00"
    [preview] = publications.list_publications(home, "demo")["publications"]
    assert preview["status"] == "pending_approval" and preview["schedule_editable"]
    with connect_closing(board="campaign-demo") as conn:
        assert not kanban_db.list_tasks(conn)
    pending = publications.change_publication_schedule(home, "demo", ident, 1, saved["schedule_version"],
                                                       "pending_approval", "2035-01-01T02:00:00Z")
    with pytest.raises(publications.PublicationError, match="changed"):
        publications.approve_publication(home, "demo", ident, 1, "operator", schedule_version=saved["schedule_version"])
    approved = publications.approve_publication(home, "demo", ident, 1, "operator", schedule_version=pending["schedule_version"])
    task = approved["task_id"]
    [preview] = publications.list_publications(home, "demo")["publications"]
    assert preview["scheduled_hold"] and preview["can_post_now"] and preview["task_id"] == task
    with connect_closing(board="campaign-demo") as conn:
        card = kanban_db.get_task(conn, task)
        assert card and card.status == "scheduled"
        assert card.user_summary == "Publish the approved revision to its saved destination and verify delivery."
        assert not kanban_db.unblock_task(conn, task)
        assert kanban_db.claim_task(conn, task) is None
        spawned_early = []
        assert not dispatch_once(conn, board="campaign-demo", spawn_fn=lambda card, *_: spawned_early.append(card.id)).spawned
        assert not spawned_early
    with pytest.raises(publications.PublicationError):
        publications.claim_publication(home, "demo", PUBLISHER, ident, 1)
    later = publications.change_publication_schedule(home, "demo", ident, 1, approved["schedule_version"],
                                                     "approved", "2035-01-01T03:00:00Z")
    assert later["task_id"] == task and later["approval"] == approved["approval"]
    assert later["content"] == POST["content"] and later["account"] == POST["account"]
    recover_publication_handoffs(home)
    assert publications.approve_publication(home, "demo", ident, 1, "operator", schedule_version=later["schedule_version"])["task_id"] == task
    clock[0] += timedelta(hours=2)
    with connect_closing(board="campaign-demo") as conn:
        assert len(kanban_db.list_tasks(conn)) == 1
        assert kanban_db.recompute_ready(conn) == 0
        assert kanban_db.claim_task(conn, task) is None
        clock[0] += timedelta(hours=1)
        spawned = []
        result = dispatch_once(conn, board="campaign-demo", spawn_fn=lambda card, *_: spawned.append(card.id))
        assert spawned == [task] and result.spawned[0][0] == task
    with pytest.raises(publications.PublicationError):
        publications.change_publication_schedule(home, "demo", ident, 1, later["schedule_version"],
                                                 "approved", "2035-01-01T04:00:00Z")
    with pytest.raises(publications.PublicationError):
        publications.post_publication_now(home, "demo", ident, 1, later["schedule_version"], "approved", "operator")
    [preview] = publications.list_publications(home, "demo")["publications"]
    assert not preview.get("schedule_editable") and not preview.get("can_post_now")
    claim = publications.claim_publication(home, "demo", PUBLISHER, ident, 1)
    assert claim["content"] == POST["content"] and claim["status"] == "publishing"
    with pytest.raises(publications.PublicationError):
        publications.claim_publication(home, "demo", PUBLISHER, ident, 1)


@pytest.mark.parametrize("already_approved", [False, True])
def test_post_now_releases_only_the_reviewed_revision_and_never_duplicates(bundle, clock, already_approved):
    home = setup_campaign(bundle, "control")
    item = publications.save_publication(home, "demo", AUTHOR, {**POST, "scheduled_at": "2035-01-02T00:00:00Z"})
    pid = item["id"]
    if already_approved:
        item = publications.approve_publication(home, "demo", pid, 1, "operator", schedule_version=item["schedule_version"])
    with pytest.raises(publications.PublicationError):
        publications.post_publication_now(home, "demo", pid, 1, 0, item["status"], "operator")
    assert bundle[2](["lifecycle", "demo", "paused"]) == 0
    released = publications.post_publication_now(home, "demo", pid, 1, item["schedule_version"], item["status"], "operator")
    assert released.get("scheduled_at") is None and released["approval"]["by"] == "operator"
    if already_approved:
        assert released["task_id"] == item["task_id"] and released["approval"] == item["approval"]
    with pytest.raises(publications.PublicationError):
        publications.post_publication_now(home, "demo", pid, 1, item["schedule_version"], item["status"], "operator")
    recover_publication_handoffs(home)
    with connect_closing(board="campaign-demo") as conn:
        assert len(kanban_db.list_tasks(conn)) == 1
        kanban_db.recompute_ready(conn)
        assert kanban_db.claim_task(conn, released["task_id"]) is None
    assert bundle[2](["lifecycle", "demo", "resumed"]) == 0
    with connect_closing(board="campaign-demo") as conn:
        kanban_db.recompute_ready(conn)
        assert kanban_db.claim_task(conn, released["task_id"]) is not None


def test_post_now_and_schedule_edit_conflict_on_the_reviewed_state(bundle, clock):
    home = setup_campaign(bundle, "approve")
    item = publications.save_publication(home, "demo", AUTHOR, {**POST, "scheduled_at": "2035-01-02T00:00:00Z"})
    scope = (home, "demo", item["id"], 1, item["schedule_version"], "pending_approval")
    barrier = Barrier(2)

    def attempt(operation, value):
        barrier.wait(timeout=5)
        try:
            return operation(*scope, value)
        except publications.PublicationError as exc:
            assert exc.status == 409
            return None

    with ThreadPoolExecutor(max_workers=2) as pool:
        approve = pool.submit(attempt, publications.post_publication_now, "operator")
        edit = pool.submit(attempt, publications.change_publication_schedule, "2035-01-03T00:00:00Z")
        assert (approve.result(timeout=10) is None) != (edit.result(timeout=10) is None)
    [saved] = publications.list_publications(home, "demo")["publications"]
    with connect_closing(board="campaign-demo") as conn:
        assert len(kanban_db.list_tasks(conn)) == (saved["status"] == "approved")


def test_recovery_relinks_a_held_card_after_commit_before_link(bundle, clock, monkeypatch):
    home = setup_campaign(bundle, "approve")
    item = publications.save_publication(home, "demo", AUTHOR, {**POST, "scheduled_at": "2035-01-02T00:00:00Z"})
    create_task = kanban_db.create_task

    def interrupt_after_create(*args, **kwargs):
        create_task(*args, **kwargs)
        raise sqlite3.OperationalError("interrupted after task commit")

    with monkeypatch.context() as fault:
        fault.setattr(kanban_db, "create_task", interrupt_after_create)
        approved = publications.approve_publication(home, "demo", item["id"], 1, "operator",
                                                   schedule_version=item["schedule_version"])
    assert approved["approval"]["by"] == "operator" and approved["task_id"] is None
    with connect_closing(board="campaign-demo") as conn:
        [original] = kanban_db.list_tasks(conn)
        assert original.status == "scheduled" and kanban_db.recompute_ready(conn) == 0
    recover_publication_handoffs(home)
    recover_publication_handoffs(home)
    [recovered] = publications.list_publications(home, "demo")["publications"]
    assert recovered["task_id"] == original.id and recovered["scheduled_at"] == item["scheduled_at"]
    with connect_closing(board="campaign-demo") as conn:
        assert len(kanban_db.list_tasks(conn)) == 1 and kanban_db.claim_task(conn, original.id) is None


def test_post_now_cannot_approve_an_incomplete_draft(bundle, clock):
    home = setup_campaign(bundle, "control")
    draft = publications.save_publication(home, "demo", AUTHOR, {"kind": "post", "content": {"text": "No destination"},
                                                                 "scheduled_at": POST["scheduled_at"]})
    assert not publications.list_publications(home, "demo")["publications"]
    with pytest.raises(publications.PublicationError, match="exact destination"):
        publications.post_publication_now(home, "demo", draft["id"], 1, 0, "pending_approval", "operator")
    with connect_closing(board="campaign-demo") as conn:
        assert not kanban_db.list_tasks(conn)


@pytest.mark.parametrize("mode, scheduled_at, expected", [
    ("yolo", "2035-01-02T00:00:00Z", "scheduled"), ("yolo", None, "ready"),
    ("approve", "2035-01-01T06:00:00Z", "ready"), ("control", None, "ready"),
])
def test_automatic_and_overdue_publications_follow_existing_approval_rules(bundle, clock, mode, scheduled_at, expected):
    home = setup_campaign(bundle, mode)
    item = publications.save_publication(home, "demo", AUTHOR, POST if not scheduled_at else {**POST, "scheduled_at": scheduled_at})
    if mode != "yolo":
        with connect_closing(board="campaign-demo") as conn:
            assert not kanban_db.list_tasks(conn)
        clock[0] += timedelta(days=1)  # approved after its release time: it goes out at once
        item = publications.approve_publication(home, "demo", item["id"], 1, "operator",
                                                schedule_version=item.get("schedule_version"))
    else:
        assert item["approval"]["source"] == "automatic"
    with connect_closing(board="campaign-demo") as conn:
        task = kanban_db.get_task(conn, item["task_id"])
        assert task and task.status == expected
        if expected == "scheduled":
            assert kanban_db.claim_task(conn, item["task_id"]) is None


@pytest.mark.parametrize("invalid", ["2035-01-01T09:00:00", "2035-02-31T09:00:00Z", "2035-01-01T09:00:00+00:99"])
def test_writer_rejects_invalid_schedule(bundle, invalid):
    home = setup_campaign(bundle, "approve")
    with pytest.raises(publications.PublicationError, match="scheduled_at"):
        publications.save_publication(home, "demo", AUTHOR, {**POST, "scheduled_at": invalid})


def test_every_save_needs_a_release_time_that_has_not_passed(bundle, clock):
    home = setup_campaign(bundle, "approve")
    unrouted = {"kind": "post", "content": {"text": "No destination"}}
    without = {key: value for key, value in POST.items() if key != "scheduled_at"}
    for draft in (without, unrouted):
        with pytest.raises(publications.PublicationError, match="Add scheduled_at"):
            publications.save_publication(home, "demo", AUTHOR, draft)
    with pytest.raises(publications.PublicationError, match="in the past"):
        publications.save_publication(home, "demo", AUTHOR, {**POST, "scheduled_at": "2034-12-31T23:00:00Z"})
    # A few minutes late (the writer read the clock, then saved) still means "as soon as approved".
    late = publications.save_publication(home, "demo", AUTHOR, {**POST, "scheduled_at": "2034-12-31T23:50:00Z"})
    assert late["scheduled_at"] == "2034-12-31T23:50:00+00:00"
    with pytest.raises(publications.PublicationError, match="Add scheduled_at"):
        publications.save_publication(home, "demo", AUTHOR, without, publication_id=late["id"], revision=1)
    with connect_closing(board="campaign-demo") as conn:
        assert not kanban_db.list_tasks(conn)


def test_one_publication_can_be_read_by_its_id_for_its_own_link(bundle, clock):
    home = setup_campaign(bundle, "approve")
    first = publications.save_publication(home, "demo", AUTHOR, POST)
    second = publications.save_publication(home, "demo", AUTHOR, POST)
    [only] = publications.list_publications(home, "demo", id=first["id"])["publications"]
    assert only["id"] == first["id"] != second["id"] and only["status"] == "pending_approval"
    assert publications.list_publications(home, "demo", id="0" * 32)["publications"] == []
    for bad in ({"id": "not-an-id"}, {"id": first["id"], "before": 5}):
        with pytest.raises(publications.PublicationError, match="Invalid"):
            publications.list_publications(home, "demo", **bad)


def test_the_workspace_reads_one_publication_by_id_and_rejects_other_ids(bundle, clock):
    from hermes_cli.oma_workspace.server import WorkspaceError, campaign_publications

    home = setup_campaign(bundle, "approve")
    saved = publications.save_publication(home, "demo", AUTHOR, POST)
    [only] = campaign_publications(home / "oma", "demo", "id=" + saved["id"])["publications"]
    assert only["id"] == saved["id"]
    for query in ("id=../x", "id=" + saved["id"] + "&id=" + saved["id"], "id=ABC" + "0" * 29):
        with pytest.raises(WorkspaceError):
            campaign_publications(home / "oma", "demo", query)


def test_saving_from_an_agent_profile_returns_the_approval_link(bundle, clock, monkeypatch, capsys):
    import io
    import json

    home = setup_campaign(bundle, "approve")
    monkeypatch.setenv("OMA_CONSOLE_URL", "https://oma.example.test")
    monkeypatch.setattr(publications, "get_hermes_home", lambda: home / "profiles" / AUTHOR)
    monkeypatch.setattr("sys.stdin", io.TextIOWrapper(io.BytesIO(json.dumps(POST).encode())))
    capsys.readouterr()
    assert publications.main(["save"]) == 0
    saved = json.loads(capsys.readouterr().out)
    assert saved["approval_url"] == f"https://oma.example.test/approvals/demo/{saved['id']}"


def test_a_reviewer_rewords_a_post_before_approving_exactly_that_revision(bundle, clock):
    from hermes_cli.oma_workspace.server import WorkspaceError, campaign_publications

    home = setup_campaign(bundle, "approve")
    saved = publications.save_publication(home, "demo", AUTHOR, POST)
    edit = {"revision": 1, "approver": "operator", "text": "  Reworded copy  "}
    edited = campaign_publications(home / "oma", "demo", publication_id=saved["id"], operation="edit", request=edit)
    assert edited["revision"] == 2 and edited["status"] == "pending_approval"
    assert edited["content"] == {**POST["content"], "text": "Reworded copy"}
    assert edited["account"] == POST["account"] and edited["scheduled_at"] == saved["scheduled_at"]
    assert edited["schedule_version"] == saved["schedule_version"]
    with pytest.raises(WorkspaceError, match="changed"):
        campaign_publications(home / "oma", "demo", publication_id=saved["id"], operation="edit", request=edit)
    for bad, message in (({"text": "Reworded copy"}, "Change the wording"), ({"text": " "}, "Write the post"),
                         ({"text": "x" * 16001}, "at most 16,000"), ({"text": "Other", "title": "t" * 257}, "at most 256"), ({"text": "Other", "unknown": 1}, "Invalid")):
        with pytest.raises(WorkspaceError, match=message):
            campaign_publications(home / "oma", "demo", publication_id=saved["id"], operation="edit",
                                  request={"revision": 2, "approver": "operator", **bad})
    with pytest.raises(publications.PublicationError, match="changed"):
        publications.approve_publication(home, "demo", saved["id"], 1, "operator", schedule_version=saved["schedule_version"])
    approved = publications.approve_publication(home, "demo", saved["id"], 2, "operator",
                                                schedule_version=edited["schedule_version"])
    assert approved["status"] == "approved" and approved["content"]["text"] == "Reworded copy"
    with pytest.raises(publications.PublicationError, match="no longer awaiting approval"):
        publications.edit_publication(home, "demo", saved["id"], 2, "operator", "Too late")


def test_a_reviewer_deletes_what_has_not_gone_out_and_its_publisher_card_never_runs(bundle, clock):
    from hermes_cli.oma_workspace.server import WorkspaceError, campaign_publications

    home = setup_campaign(bundle, "approve")

    def delete(ident, revision=1):
        return campaign_publications(home / "oma", "demo", publication_id=ident, operation="delete",
                                     request={"revision": revision, "approver": "operator"})

    pending = publications.save_publication(home, "demo", AUTHOR, {**POST, "scheduled_at": "2035-01-02T00:00:00Z"})
    with pytest.raises(WorkspaceError, match="changed"):
        delete(pending["id"], 2)
    assert delete(pending["id"]) == {"id": pending["id"], "revision": 1, "deleted": True}
    assert publications.list_publications(home, "demo")["publications"] == []
    with pytest.raises(WorkspaceError, match="not found"):
        delete(pending["id"])

    held = publications.save_publication(home, "demo", AUTHOR, {**POST, "scheduled_at": "2035-01-02T00:00:00Z"})
    held = publications.approve_publication(home, "demo", held["id"], 1, "operator", schedule_version=held["schedule_version"])
    delete(held["id"])
    with connect_closing(board="campaign-demo") as conn:
        assert kanban_db.get_task(conn, held["task_id"]).status == "archived"
    with pytest.raises(publications.PublicationError, match="not found"):
        publications.claim_publication(home, "demo", PUBLISHER, held["id"], 1)

    going = publications.save_publication(home, "demo", AUTHOR, POST)
    going = publications.approve_publication(home, "demo", going["id"], 1, "operator", schedule_version=going["schedule_version"])
    with connect_closing(board="campaign-demo") as conn:
        kanban_db.recompute_ready(conn)
        assert kanban_db.claim_task(conn, going["task_id"]) is not None
    publications.claim_publication(home, "demo", PUBLISHER, going["id"], 1)
    with pytest.raises(WorkspaceError, match="already going out"):
        delete(going["id"])
    assert [item["id"] for item in publications.list_publications(home, "demo")["publications"]] == [going["id"]]
    with pytest.raises(WorkspaceError, match="Invalid"):
        campaign_publications(home / "oma", "demo", publication_id=going["id"], operation="delete",
                              request={"revision": 1, "approver": "operator", "reason": "no"})


def test_the_workspace_serves_a_reviewers_delete(bundle, clock):
    import json
    from threading import Thread
    from urllib.error import HTTPError
    from urllib.request import Request, urlopen

    from hermes_cli.oma_workspace.server import WorkspaceHTTPServer

    home = setup_campaign(bundle, "approve")
    saved = publications.save_publication(home, "demo", AUTHOR, POST)
    key = "d" * 64
    with WorkspaceHTTPServer(("127.0.0.1", 0), home / "oma", key) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            def call(authorized):
                request = Request(f"http://127.0.0.1:{server.server_port}/workspace/campaigns/demo/publications/{saved['id']}/delete",
                                  data=json.dumps({"revision": 1, "approver": "operator"}).encode(),
                                  headers={"Content-Type": "application/json", **({"Authorization": f"Bearer {key}"} if authorized else {})})
                try:
                    with urlopen(request, timeout=10) as reply:
                        return reply.status, json.load(reply)
                except HTTPError as error:
                    with error:
                        return error.code, None

            assert call(False)[0] == 401
            assert call(True) == (200, {"id": saved["id"], "revision": 1, "deleted": True})
        finally:
            server.shutdown()
    assert publications.list_publications(home, "demo")["publications"] == []
