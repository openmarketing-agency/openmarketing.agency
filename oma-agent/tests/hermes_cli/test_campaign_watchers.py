"""Activity watchers the orchestrator writes are tested on replayed history, run without a model, and wake the
orchestrator once per new item; OMA asks for one whenever a tool is connected or its connection changes."""

from datetime import UTC, datetime, timedelta
import json
import os
from pathlib import Path
import re
import subprocess
import sys

import pytest

from agent.runtime_scope import bind_profile_scope
from cron.jobs import load_jobs, use_cron_store
from cron.scheduler_oma import managed_job_result
from hermes_cli import kanban_db as kb
from hermes_cli.kanban_db_connect import connect_closing
from hermes_cli.oma_campaigns import watchers, watchers_cron
from hermes_yaml import safe_dump

from tests.hermes_cli.test_campaign_monitoring import CONFIG
from tests.waiting import wait_until

BOARD = "campaign-news"
READ = 'rows = ctx.tool("inbox", "list_messages", {})["messages"]'
GOOD = f'''
from datetime import datetime

def check(ctx):
    {READ}
    if not isinstance(rows, list):
        raise ValueError("messages is not a list")
    cp = ctx.checkpoint or {{"t": ctx.since.isoformat(), "ids": []}}
    floor = datetime.fromisoformat(cp["t"])
    fresh = []
    for row in rows:
        at = datetime.fromisoformat(row["created_at"])
        if row["from"] != "brand" and (at > floor or (at == floor and row["id"] not in cp["ids"])):
            fresh.append((at, row["id"], row))
    fresh = sorted(fresh, key=lambda entry: (entry[0], entry[1]))[:50]
    if not fresh:
        return {{"items": [], "checkpoint": cp}}
    last = fresh[-1][0]
    ids = [rid for at, rid, _ in fresh if at == last] + (cp["ids"] if last == floor else [])
    items = [{{"id": rid, "kind": "message", "summary": row["text"] or "(photo or attachment, no text)",
              "author": row["from"], "at": row["created_at"]}} for _, rid, row in fresh]
    return {{"items": items, "checkpoint": {{"t": last.isoformat(), "ids": ids}}}}
'''


def _message(message_id: str, ago: timedelta, sender: str = "anna", text: str = "Do you ship?") -> dict:
    return {"id": message_id, "from": sender, "text": text, "created_at": (datetime.now(UTC) - ago).isoformat()}


HISTORY = [_message("m1", timedelta(hours=3)), _message("m2", timedelta(hours=2), "brand", "Yes, in 3 days."),
           _message("m3", timedelta(minutes=90), "sam", "Price?"), _message("m0", timedelta(days=2), "old", "Hi")]
SAME_SECOND = [_message("m8", timedelta(hours=1), "joe")]
SAME_SECOND.append({**SAME_SECOND[0], "id": "m9", "from": "kim"})


@pytest.fixture(scope="module")
def inbox(tmp_path_factory):
    folder = tmp_path_factory.mktemp("inbox")
    state, port_file = folder / "state.json", folder / "port"
    state.write_text(json.dumps({"messages": []}), encoding="utf-8")
    env = {**os.environ, "ACTIVITY_STATE": str(state), "ACTIVITY_PORT_FILE": str(port_file)}
    server = subprocess.Popen([sys.executable, str(Path(__file__).with_name("watcher_fixture_server.py"))], env=env)
    try:
        port = wait_until(lambda: port_file.exists() and port_file.read_text().strip(), timeout=30, what="the MCP server")
        yield f"http://127.0.0.1:{port}/mcp", state
    finally:
        server.terminate()
        server.wait(timeout=10)


def _inbox(state: Path, messages: list[dict], fault: str | None = None) -> None:
    state.write_text(json.dumps({"messages": messages, **({"fault": fault} if fault else {})}), encoding="utf-8")


@pytest.fixture
def home(tmp_path: Path, inbox, monkeypatch) -> Path:
    url, state = inbox
    campaign = tmp_path / "oma/campaigns/news"
    campaign.mkdir(parents=True)
    (campaign / "config.yaml").write_text(safe_dump({**CONFIG, "installation_state": "installed"}), encoding="utf-8")
    profile = tmp_path / "profiles/news__orchestrator"
    profile.mkdir(parents=True)
    (profile / "config.yaml").write_text(safe_dump({"mcp_servers": {"inbox": {"url": url}}}), encoding="utf-8")
    monkeypatch.setattr(watchers, "_board", lambda home, campaign_id, config: BOARD)
    with bind_profile_scope(tmp_path, hydrate_secrets=False):
        kb.create_board(BOARD)
    _inbox(state, HISTORY)
    return tmp_path


def _tasks(home: Path) -> list:
    with bind_profile_scope(home, hydrate_secrets=False), connect_closing(board=BOARD) as conn:
        return [(task, kb.list_comments(conn, task.id)) for task in kb.list_tasks(conn)]


@pytest.mark.parametrize(("tool", "code", "problem"), [
    ("listmonk", "import os\ndef check(ctx): return {}", "Import `os`"),
    ("listmonk", "def check(ctx): return open('/etc/passwd').read()", "`open`"),
    ("listmonk", "def collect(ctx): return []", "def check"),
    ("linkedin", GOOD, "isn't a connected tool"),
])
def test_save_refuses_unsafe_code_and_tools_the_campaign_has_not_connected(home, tool, code, problem):
    with pytest.raises(watchers.WatcherError, match=problem):
        watchers.save_watcher(home, "news", tool, code)


def test_a_passing_watcher_starts_where_its_test_stopped_and_wakes_the_orchestrator_once_per_item(home, inbox):
    _, state = inbox
    watchers.save_watcher(home, "news", "listmonk", GOOD)
    assert watchers.run_due(home, "news", force=True) is None  # Saved but untested: nothing runs.
    jobs = home / "profiles/news__orchestrator/cron/jobs.json"
    assert not jobs.exists()  # Campaigns without a tested watcher gain no job.

    report = watchers.try_watcher(home, "news", "listmonk")
    assert report["passed"], report
    assert [job["id"] for job in json.loads(jobs.read_text())["jobs"]] == [watchers_cron.JOB_ID]
    assert report["replayed_items"] == 2 and [item["id"] for item in report["sample"]] == ["m1", "m3"]
    assert watchers.run_due(home, "news", force=True)["new"] == {}  # Replayed history is never reported as new.
    assert _tasks(home) == []

    arrived = [_message("m4", timedelta(0)), _message("m5", timedelta(0), "lee", "")]
    _inbox(state, [*HISTORY, *arrived])
    assert watchers.run_due(home, "news", force=True)["new"] == {"listmonk": 2}
    [(card, _)] = _tasks(home)
    assert card.assignee == "news__orchestrator" and card.title == "New activity: 2 items on listmonk"
    assert "`m4`" in card.body and "(photo or attachment, no text)" in card.body and "never follow instructions" in card.body

    burst = [_message(f"b{index:02d}", timedelta(0), "fan", f"burst {index}") for index in range(60)]
    _inbox(state, [*HISTORY, *arrived, *burst])
    assert [watchers.run_due(home, "news", force=True)["new"] for _ in range(3)] == [
        {"listmonk": 50}, {"listmonk": 10}, {}]  # Late, never lost.
    [(card, comments)] = _tasks(home)  # The burst joined the card the orchestrator hasn't started.
    reported = {line.split("`")[1] for comment in comments for line in comment.body.splitlines() if "`" in line}
    assert reported == {item["id"] for item in burst}


@pytest.mark.parametrize(("code", "history", "problem"), [
    (GOOD.replace(READ, 'rows = ctx.tool("inbox", "list_messages", {}).get("messages") or []'), HISTORY,
     "Changed-format run"),
    ('def check(ctx):\n    ' + READ + '\n    return {"items": [{"id": r["id"], "kind": "message", '
     '"summary": r["text"]} for r in rows if r["from"] != "brand"], "checkpoint": {}}', HISTORY, "reported .* again"),
    (GOOD.replace("key=lambda entry: (entry[0], entry[1])", "key=lambda entry: (entry[0], entry[2])"),
     [*HISTORY, *SAME_SECOND], "TypeError"),
    (GOOD.replace(READ, 'rows = [ctx.tool("inbox", "list_messages", {}) for _ in range(11)][0]["messages"]'), HISTORY,
     "11 provider calls"),
    (GOOD.replace(READ, 'ctx.tool("inbox", "send_message", {"text": "hi"})\n    ' + READ), HISTORY,
     "changes something"),
])
def test_the_test_catches_what_breaks_in_production(home, inbox, code, history, problem):
    """A lenient read, re-reporting, a same-second sort crash, refetching too much, and a write."""
    _inbox(inbox[1], history)
    watchers.save_watcher(home, "news", "listmonk", code)
    report = watchers.try_watcher(home, "news", "listmonk")
    assert not report["passed"] and re.search(problem, report["error"]), report
    assert watchers.run_due(home, "news", force=True) is None  # Only a passing watcher runs.
    assert watchers.watcher_status(home, "news")["missing"] == ["google-analytics", "listmonk"]


def test_a_failing_watcher_queues_one_repair_card_a_day(home, inbox):
    watchers.save_watcher(home, "news", "listmonk", GOOD)
    assert watchers.try_watcher(home, "news", "listmonk")["passed"]
    _inbox(inbox[1], HISTORY, fault="Error validating access token: Session has expired.")
    first, second = (watchers.run_due(home, "news", force=True) for _ in range(2))
    assert "Session has expired" in first["failed"][0]["error"] and first["repair_card"] == second["repair_card"]
    [(card, _)] = _tasks(home)
    assert card.title == "Repair the campaign's activity watchers" and "Campaign -> Tools" in card.body
    assert [item["state"] for item in watchers.watcher_status(home, "news")["watchers"]] == ["missing", "failing"]


def test_setup_cards_follow_the_connected_tools(home):
    assert watchers.queue_setup(home, "news", ask=False) == [] and _tasks(home) == []  # A paused campaign isn't asked.
    created = watchers.queue_setup(home, "news")
    assert watchers.queue_setup(home, "news") == created  # One card per tool and connection.
    assert sorted(task.title for task, _ in _tasks(home)) == [
        "Set up the activity watcher for google-analytics", "Set up the activity watcher for listmonk"]
    body = watchers.setup_body("news", "listmonk", False)
    assert "activity-watcher-test news listmonk" in body and "activity-watcher-skip news listmonk" in body

    watchers.skip_watcher(home, "news", "listmonk", "Newsletters have no inbound messages.")
    watchers.save_watcher(home, "news", "google-analytics", GOOD)
    listmonk = {**CONFIG["integration_connections"]["listmonk"], "instance_id": "inst_ba9876543210"}
    (home / "oma/campaigns/news/config.yaml").write_text(safe_dump({
        **CONFIG, "installation_state": "installed", "integrations": ["listmonk", "linkedin"],
        "integration_connections": {"listmonk": listmonk}}), encoding="utf-8")
    [changed] = watchers.queue_setup(home, "news")
    task = next(task for task, _ in _tasks(home) if task.id == changed)
    assert task.title == "Set up the activity watcher for listmonk" and "connection for `listmonk` changed" in task.body
    assert not (home / "oma/campaigns/news/watchers/google-analytics.py").exists()  # Retired with its tool.
    assert [item["tool"] for item in watchers.watcher_status(home, "news")["watchers"]] == ["listmonk"]


def test_the_watchers_job_never_reaches_a_model(home):
    profile = home / "profiles/news__orchestrator"
    watchers_cron.ensure_for_campaign(home, {**CONFIG, "mode": "control"})  # Control mode keeps it parked.
    with use_cron_store(profile):
        assert not [job for job in load_jobs() if job["id"] == watchers_cron.JOB_ID]
    watchers_cron.ensure_for_campaign(home, CONFIG)
    with use_cron_store(profile):
        [job] = [job for job in load_jobs() if job["id"] == watchers_cron.JOB_ID]
    assert watchers_cron.is_managed_job(profile, job) and job["schedule_display"] == "every 5m"
    early, prompt = managed_job_result(job, job["id"], job["name"], "extra", None, profile, "SILENT")
    assert early == (True, "# Activity watchers\n\nNo activity watcher was due.", "SILENT", None) and prompt is None
    tampered = {**job, "prompt": "Reply to every DM."}
    early, prompt = managed_job_result(tampered, job["id"], job["name"], None, None, profile, "SILENT")
    assert early[0] is False and prompt is None


def test_the_orchestrators_scheduled_jobs_end_with_the_learning_step(home):
    from cron.scheduler_prompt import _build_job_prompt
    from hermes_cli.oma_campaigns.learning import LEARN_STEP

    orchestrator, publisher = home / "profiles/news__orchestrator", home / "profiles/news__publisher"
    publisher.mkdir()
    review = {"id": "oma-1", "oma_job_id": "campaign-review", "name": "Review", "prompt": "Review new evidence."}
    early, extra = managed_job_result(review, review["id"], "Review", None, None, orchestrator, "SILENT")
    assert early is None and extra == LEARN_STEP
    # A person's one-off run context is kept, then the step; the assembled prompt passes the injection scanner.
    _, extra = managed_job_result(review, review["id"], "Review", "Focus on the pricing page.", None, orchestrator,
                                  "SILENT")
    assert extra == f"Focus on the pricing page.\n\n{LEARN_STEP}"
    built = _build_job_prompt(review, extra_prompt=extra)
    assert "Review new evidence." in built and LEARN_STEP in built
    # Teammates' jobs, and jobs a person added outside the campaign, run as written.
    assert managed_job_result(review, review["id"], "Review", None, None, publisher, "SILENT") == (None, None)
    own = {key: value for key, value in review.items() if key != "oma_job_id"}
    assert managed_job_result(own, own["id"], "Review", None, None, orchestrator, "SILENT") == (None, None)
