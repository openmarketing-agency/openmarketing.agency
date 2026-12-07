"""Tests for the decomposer module + `hermes kanban decompose` CLI surface.

The auxiliary LLM client is mocked — no network calls. Tests exercise the
prompt plumbing, response parsing, DB writes (via the real DB helper),
and the assignee-fallback logic.
"""

from __future__ import annotations

import json as jsonlib
from datetime import UTC, datetime
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

from hermes_cli import kanban_db as kb
from hermes_cli import kanban_db_connect as kbc
from hermes_cli import kanban_decompose as decomp
from hermes_cli.config import atomic_config_write


@pytest.fixture
def kanban_home(tmp_path, monkeypatch):
    home = tmp_path / ".hermes"
    home.mkdir()
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    kb.init_db()
    return home


def _fake_aux_response(content: str):
    resp = MagicMock()
    resp.choices = [MagicMock()]
    resp.choices[0].message.content = content
    return resp


def _mock_client_returning(content: str):
    client = MagicMock()
    client.chat.completions.create = MagicMock(return_value=_fake_aux_response(content))
    return client


def _patch_aux_client(content: str, *, model: str = "test-model"):
    # decompose_task now routes through call_llm (see #35566) — mock it at
    # the source module so task config, extra_body, and retries stay out of
    # unit-test scope.
    return patch(
        "agent.auxiliary_client.call_llm",
        return_value=_fake_aux_response(content),
    )


def _patch_list_profiles(names: list[str]):
    """Pretend the named profiles exist. The decomposer uses
    profiles_mod.list_profiles() to build the roster + valid-set, and
    profiles_mod.profile_exists() to resolve orchestrator/default."""
    from types import SimpleNamespace
    fake_profiles = [
        SimpleNamespace(
            name=n, is_default=(i == 0), description=f"desc for {n}",
            description_auto=False, model="m", provider="p", skill_count=1,
        )
        for i, n in enumerate(names)
    ]
    return [
        patch("hermes_cli.profiles.list_profiles", return_value=fake_profiles),
        patch("hermes_cli.profiles.profile_exists", side_effect=lambda x: x in names),
        patch("hermes_cli.profiles.get_active_profile_name", return_value=names[0] if names else "default"),
    ]


def test_decompose_with_fanout_creates_children(kanban_home):
    with kbc.connect() as conn:
        tid = kb.create_task(conn, title="ship a feature", triage=True)

    llm_payload = jsonlib.dumps({
        "fanout": True,
        "rationale": "test split",
        "tasks": [
            {"title": "research", "body": "look it up", "assignee": "researcher", "parents": []},
            {"title": "build", "body": "code it", "assignee": "engineer", "parents": [0]},
        ],
    })

    patches = _patch_list_profiles(["orchestrator", "researcher", "engineer"])
    for p in patches:
        p.start()
    try:
        with _patch_aux_client(llm_payload):
            outcome = decomp.decompose_task(tid, author="me")
    finally:
        for p in patches:
            p.stop()

    assert outcome.ok, outcome.reason
    assert outcome.fanout is True
    assert outcome.child_ids and len(outcome.child_ids) == 2

    with kbc.connect() as conn:
        root = kb.get_task(conn, tid)
        c0 = kb.get_task(conn, outcome.child_ids[0])
        c1 = kb.get_task(conn, outcome.child_ids[1])
    assert root.status == "todo"
    assert c0.status == "ready"
    assert c1.status == "todo"
    assert c0.assignee == "researcher"
    assert c1.assignee == "engineer"
    assert c0.user_summary == "research"
    assert c1.user_summary == "build"
    with kbc.connect_closing() as conn:
        assert kb.edit_task(conn, c0.id, title="Research the options")
        assert kb.get_task(conn, c0.id).user_summary == "Research the options"


def test_decompose_fanout_children_inherit_root_assignee_when_unrouted(kanban_home):
    """Unrouted children fall back to the ROOT task's assignee, not
    the decomposer's active profile (#114294). The active profile here is ``private``
    (an incognito profile with no credentials), so the old fallback spawned
    workers that deadlocked on capability blockers."""
    with kbc.connect() as conn:
        tid = kb.create_task(conn, title="ship it", assignee="zdr", triage=True)

    llm_payload = jsonlib.dumps({
        "fanout": True,
        "rationale": "test split",
        "tasks": [
            {"title": "research", "body": "look it up", "assignee": "made_up", "parents": []},
            {"title": "build", "body": "code it", "assignee": None, "parents": [0]},
        ],
    })

    # get_active_profile_name() is mocked to names[0] = "private" — the
    # global default chain would resolve there without kanban.default_assignee.
    patches = _patch_list_profiles(["private", "zdr"])
    for p in patches:
        p.start()
    try:
        with _patch_aux_client(llm_payload), patch(
            "hermes_cli.config.load_config_readonly",
            return_value={},
        ):
            outcome = decomp.decompose_task(tid, author="me")
    finally:
        for p in patches:
            p.stop()

    assert outcome.ok, outcome.reason
    with kbc.connect() as conn:
        root = kb.get_task(conn, tid)
        c0 = kb.get_task(conn, outcome.child_ids[0])
        c1 = kb.get_task(conn, outcome.child_ids[1])
    assert c0.assignee == "zdr"
    assert c1.assignee == "zdr"
    # Same class for the root: no ``orchestrator_profile`` must not hand the
    # orchestration card to the dispatcher's own (here: incognito) profile.
    assert root.assignee == "zdr"


def test_decompose_explicit_default_assignee_wins_over_root_assignee(kanban_home):
    """An explicitly configured ``kanban.default_assignee`` stays
    authoritative for unroutable children; the root task's assignee only
    fills in when no explicit default is set (explicit config → card
    assignee → active profile)."""
    with kbc.connect() as conn:
        tid = kb.create_task(conn, title="ship it", assignee="engineer", triage=True)

    llm_payload = jsonlib.dumps({
        "fanout": True,
        "rationale": "test split",
        "tasks": [
            {"title": "research", "body": "look it up", "assignee": "made_up", "parents": []},
            {"title": "build", "body": "code it", "assignee": None, "parents": [0]},
        ],
    })

    patches = _patch_list_profiles(["engineer", "docs", "private"])
    for p in patches:
        p.start()
    try:
        with _patch_aux_client(llm_payload), patch(
            "hermes_cli.config.load_config_readonly",
            return_value={"kanban": {"default_assignee": "docs"}},
        ):
            outcome = decomp.decompose_task(tid, author="me")
    finally:
        for p in patches:
            p.stop()

    assert outcome.ok, outcome.reason
    with kbc.connect() as conn:
        c0 = kb.get_task(conn, outcome.child_ids[0])
        c1 = kb.get_task(conn, outcome.child_ids[1])
    assert c0.assignee == "docs"
    assert c1.assignee == "docs"


def test_decompose_fanout_false_invalid_llm_assignee_uses_default(kanban_home):
    with kbc.connect() as conn:
        tid = kb.create_task(conn, title="route me safely", triage=True)

    llm_payload = jsonlib.dumps({
        "fanout": False,
        "rationale": "single unit",
        "title": "Tightened title",
        "body": "Route to fallback.",
        "assignee": "made_up",
    })

    patches = _patch_list_profiles(["orchestrator", "fallback"])
    for p in patches:
        p.start()
    try:
        with _patch_aux_client(llm_payload), patch(
            "hermes_cli.config.load_config_readonly",
            return_value={"kanban": {"default_assignee": "fallback"}},
        ):
            outcome = decomp.decompose_task(tid, author="me")
    finally:
        for p in patches:
            p.stop()

    assert outcome.ok, outcome.reason
    with kbc.connect() as conn:
        task = kb.get_task(conn, tid)
    assert task is not None
    assert task.assignee == "fallback"


def test_load_routing_falls_back_to_defaults_when_config_unreadable(kanban_home, monkeypatch):
    """decompose_task promises ok=False on expected failures; a config read that raises (missing
    profile home, HomeInitializationError) must not escape _load_routing as an exception."""
    from hermes_cli import config as config_mod

    def _boom():
        raise FileNotFoundError("profile home is gone")

    monkeypatch.setattr(config_mod, "load_config_readonly", _boom)
    routing = decomp._load_routing()
    assert routing.default_assignee == "default" and routing.auto_promote is True


def test_decompose_returns_false_when_task_not_triage(kanban_home):
    with kbc.connect() as conn:
        tid = kb.create_task(conn, title="x")  # ready, not triage

    patches = _patch_list_profiles(["orchestrator"])
    for p in patches:
        p.start()
    try:
        outcome = decomp.decompose_task(tid, author="me")
    finally:
        for p in patches:
            p.stop()
    assert outcome.ok is False


@pytest.fixture
def campaign_board(kanban_home):
    board = "campaign-demo"
    record = kanban_home / "oma/campaigns/demo/config.yaml"
    record.parent.mkdir(parents=True)
    atomic_config_write(record, {
        "id": "demo", "name": "Demo", "description": "Test campaign",
        "orchestrator": "demo__orchestrator", "mode": "approve",
        "agents": ["demo__orchestrator", "demo__publisher", "demo__analyst", "demo__writer"],
        "kanban_board": board, "installation_state": "installed", "lifecycle_state": "resumed",
    })
    for name in ("demo__orchestrator", "demo__publisher", "demo__analyst", "demo__writer", "other__writer"):
        profile = kanban_home / "profiles" / name
        profile.mkdir(parents=True)
        atomic_config_write(profile / "config.yaml", {
            "kanban": {"profile_board": board, "orchestrator_profile": "demo__orchestrator"},
        })
    atomic_config_write(kanban_home / "config.yaml", {
        "kanban": {"orchestrator_profile": "demo__publisher", "default_assignee": "demo__publisher"},
    })
    kb.create_board(board)
    with kb.scoped_current_board(board):
        yield kanban_home


@pytest.mark.parametrize("fanout", [False, True])
def test_decompose_campaign_does_not_route_to_publisher(campaign_board, fanout):
    publisher = "demo__publisher"
    with kbc.connect_closing() as conn:
        root_id = kb.create_task(conn, title="Reply to a comment", assignee=publisher, triage=True)
    reply = {"title": "Draft a reply", "body": "Prepare the exact reply", "assignee": publisher}
    payload = {"fanout": fanout, **reply}
    if fanout:
        payload["tasks"] = [reply, {**reply, "assignee": "demo__writer"}, {**reply, "assignee": "other__writer"}]

    with _patch_aux_client(jsonlib.dumps(payload)) as model:
        outcome = decomp.decompose_task(root_id)

    assert outcome.ok, outcome.reason
    with kbc.connect_closing() as conn:
        root = kb.get_task(conn, root_id)
        assert root is not None and root.assignee == "demo__orchestrator"
        if fanout:
            assert outcome.child_ids is not None
            children = {task.id: task for task in kb.list_tasks(conn) if task.id in outcome.child_ids}
            assert [children[child_id].assignee for child_id in outcome.child_ids] == [
                "demo__orchestrator", "demo__writer", "demo__orchestrator",
            ]
    messages = model.call_args.kwargs["messages"]
    assert "demo__writer" in messages[-1]["content"]
    assert publisher not in messages[-1]["content"]
    assert "other__writer" not in messages[-1]["content"]
    assert "save" in messages[0]["content"].lower() and "publication" in messages[0]["content"].lower()
    assert "go-live time" in messages[0]["content"]


def test_campaign_decompose_leaves_task_in_triage_without_orchestrator(campaign_board):
    atomic_config_write(campaign_board / "profiles/demo__orchestrator/config.yaml", {
        "kanban": {"profile_board": "other-board", "orchestrator_profile": "demo__orchestrator"},
    })
    with kbc.connect_closing() as conn:
        root_id = kb.create_task(conn, title="Reply to a comment", triage=True)

    with _patch_aux_client("{}") as model:
        outcome = decomp.decompose_task(root_id)

    assert not outcome.ok and "demo__orchestrator" in outcome.reason
    model.assert_not_called()
    with kbc.connect_closing() as conn:
        root = kb.get_task(conn, root_id)
        assert root is not None and root.status == "triage"


@pytest.mark.parametrize("mode", ["approve", "yolo", "control"])
def test_campaign_reply_from_decomposition_queues_only_through_publications(campaign_board, mode):
    from hermes_cli.oma_campaigns.publications import approve_publication, claim_publication, save_publication
    from hermes_cli.oma_campaigns.source import read_mapping

    config = campaign_board / "oma/campaigns/demo/config.yaml"
    atomic_config_write(config, {**read_mapping(config), "mode": mode})
    author, publisher = "demo__writer", "demo__publisher"
    with kbc.connect_closing() as conn:
        task_id = kb.create_task(conn, title="Draft a reply", triage=True)
    result = {"fanout": False, "title": "Draft a reply", "body": "Save the reply", "assignee": author}
    with _patch_aux_client(jsonlib.dumps(result)):
        assert decomp.decompose_task(task_id).ok
    with kbc.connect_closing() as conn:
        task = kb.get_task(conn, task_id)
        assert task is not None and task.assignee == author
        assert not kb.list_tasks(conn, assignee=publisher)

    draft = {"kind": "reply", "platform": "instagram", "account": {"id": "account"},
             "target": {"id": "comment"}, "content": {"text": "Thanks for the feedback."},
             "scheduled_at": datetime.now(UTC).isoformat()}
    saved = save_publication(campaign_board, "demo", author, draft)
    if mode != "yolo":
        assert saved["status"] == "pending_approval" and saved["task_id"] is None
        with kbc.connect_closing() as conn:
            assert not kb.list_tasks(conn, assignee=publisher)
        approval = (campaign_board, "demo", saved["id"], saved["revision"], "owner")
        saved = approve_publication(*approval, schedule_version=saved["schedule_version"])
        assert approve_publication(*approval, schedule_version=saved["schedule_version"])["task_id"] == saved["task_id"]

    with kbc.connect_closing() as conn:
        tasks = kb.list_tasks(conn, assignee=publisher)
        assert len(tasks) == 1 and tasks[0].created_by == "oma-publications" and tasks[0].id == saved["task_id"]
        assert tasks[0].body and saved["id"] in tasks[0].body and f"revision: {saved['revision']}" in tasks[0].body
        assert kb.claim_task(conn, tasks[0].id) is not None
    claimed = claim_publication(campaign_board, "demo", publisher, saved["id"], saved["revision"])
    assert claimed["content"] == draft["content"] and claimed["target"] == draft["target"]


def test_campaign_publisher_can_still_run_a_direct_live_edit(campaign_board):
    from hermes_cli.oma_campaigns.publications import list_publications

    with kbc.connect_closing() as conn:
        task_id = kb.create_task(conn, title="Update an authorized live excerpt", assignee="demo__publisher")
        assert kb.claim_task(conn, task_id) is not None
    assert list_publications(campaign_board, "demo")["publications"] == []


def test_non_campaign_board_with_similar_slug_keeps_general_decomposition(kanban_home):
    board = "campaign-planning_qa"
    kb.create_board(board)
    with kb.scoped_current_board(board), kbc.connect_closing() as conn:
        root_id = kb.create_task(conn, title="Plan a feature", assignee="editor", triage=True)
        with _patch_aux_client(jsonlib.dumps({"fanout": False, "title": "Plan a small feature"})):
            outcome = decomp.decompose_task(root_id)
        assert outcome.ok, outcome.reason
        root = kb.get_task(conn, root_id)
        assert root is not None and root.assignee == "editor"
