"""The same OMA alert flows on every supported chat platform, through each platform's real adapter.

Each fake channel (``oma_fake_channels.py`` beside this file) replaces only the platform's network client,
so these tests cover what reaches the person, how they act on it, and what then changes in OMA.
"""

import json
from types import SimpleNamespace

import pytest

from gateway.config import Platform
from gateway.oma_notifications import OmaNotifications
from hermes_cli import kanban_db
from hermes_cli.kanban_db_dispatch import WORKER_OUTPUT_SEP
from hermes_cli.config import atomic_config_write
from hermes_cli.kanban_db_connect import connect_closing
from hermes_cli.oma_campaigns.source import read_mapping
from hermes_cli.oma_campaigns.storage import connect_campaign_data
from tests import oma_campaign_fixtures
from tests.plugins.platforms.oma_fake_channels import CHANNELS, configure, describe

bundle = oma_campaign_fixtures.bundle
CONSOLE = "https://oma.example.test"
PUBLICATION = "a" * 32
DRAFT = {
    "platform": "x", "kind": "post", "account": {"id": "acct", "handle": "clozva"},
    "content": {"title": "Launch day post", "text": "Charms, your mix.\n\nComment CHARM for the guide."},
}
APPROVAL = "📝 A draft is waiting for your approval"
BLOCKER = "❓ A task is waiting for your answer"
BLOCKED = "⛔ A task is blocked"
QUESTION = "💬 An OMA Console chat needs your input"
# A newsletter draft as the agent writes it: markup, a comment, a hidden preheader, a table layout.
NEWSLETTER = ('<!-- PRESENT: edition 7 --><table><tr><td><div style="display:none">Preheader for inboxes</div>'
              '<h1>Spring charms are here</h1><p>Mix &amp; match <b>five</b> new charms.</p>'
              '<p><a href="https://shop.example.test">Shop the drop</a></p></td></tr></table>')


@pytest.fixture
def workspace(bundle):
    home, source, cli = bundle
    config = source / "campaigns" / "demo" / "config.yaml"
    atomic_config_write(config, {**read_mapping(config), "model": "provider/test-model"})
    assert cli(["install", "demo"]) == 0  # approving queues the draft for the campaign's publisher
    with connect_campaign_data(source / "campaigns" / "demo", write=True) as conn:
        conn.execute("INSERT INTO publications(id, revision, status, created_at, updated_at) "
                     "VALUES (?, 1, 'pending_approval', '', '')", (PUBLICATION,))
        conn.execute("INSERT INTO publication_revisions VALUES (?, 1, ?)", (PUBLICATION, json.dumps(DRAFT)))
    with connect_closing(board="default") as conn:
        task = kanban_db.create_task(conn, title="Confirm account access", assignee="worker",
                                     body="Verify access to the brand account.")
        assert kanban_db.block_task(conn, task, kind="needs_input", reason="Choose the correct account.")
    return home, source, task


@pytest.fixture(params=sorted(CHANNELS))
def channel(request, workspace):
    if request.param == "discord":
        pytest.importorskip("discord")
    if request.param == "slack":
        pytest.importorskip("slack_bolt")
    if request.param == "telegram":
        pytest.importorskip("telegram")
    made = CHANNELS[request.param]()
    configure(workspace[0], [made], CONSOLE)
    return made


async def deliver(home, channel):
    await OmaNotifications(home).tick(channel.runner())


def publication_status(source) -> str:
    with connect_campaign_data(source / "campaigns" / "demo") as conn:
        return conn.execute("SELECT status FROM publications WHERE id = ?", (PUBLICATION,)).fetchone()[0]


@pytest.mark.asyncio
async def test_every_channel_gets_each_alert_once_with_a_way_to_act(channel, workspace):
    home, _, _ = workspace
    await deliver(home, channel)
    approval, blocker = channel.alert(APPROVAL), channel.alert(BLOCKER)
    assert "Launch day post" in approval.text and "Confirm account access" in blocker.text, describe(channel)
    assert f"{CONSOLE}/approvals/demo/{PUBLICATION}" in approval.text
    if channel.has_buttons:
        assert [label for label, _ in approval.buttons] == ["Approve and queue"], describe(channel)
        assert [label for label, _ in blocker.buttons] == ["Comment", "Unblock"]
    else:
        assert f"send: approve {approval.code}" in approval.text
        assert f"send: comment {blocker.code}" in blocker.text and f"send: unblock {blocker.code}" in blocker.text
    count = len(channel.sent)
    await deliver(home, channel)
    assert len(channel.sent) == count, describe(channel)


@pytest.mark.asyncio
async def test_every_channel_approves_a_draft(channel, workspace):
    home, source, _ = workspace
    await deliver(home, channel)
    approval = channel.alert(APPROVAL)
    await channel.act(approval, "Approve and queue", "approve")
    assert publication_status(source) != "pending_approval", describe(channel)
    assert any(f"Approved by {'Ana'}" in message.shown for message in channel.sent), describe(channel)
    if channel.has_buttons and channel.platform.value != "whatsapp_cloud":
        assert approval.buttons == [], "the approved alert still offers its buttons"


@pytest.mark.asyncio
async def test_every_channel_comments_on_then_unblocks_a_task(channel, workspace):
    home, _, task = workspace
    await deliver(home, channel)
    blocker = channel.alert(BLOCKER)
    await channel.comment(blocker, "Use the brand account, not the founder's.")
    with connect_closing(board="default") as conn:
        comments = kanban_db.list_comments(conn, task)
    assert [comment.body for comment in comments] == ["Use the brand account, not the founder's."], describe(channel)
    assert comments[0].author.startswith("Ana")
    await channel.act(blocker, "Unblock", "unblock")
    with connect_closing(board="default") as conn:
        assert kanban_db.get_task(conn, task).status != "blocked", describe(channel)


def blocked_task(title: str, **block) -> str:
    """A task on the default board, blocked with ``block``; with no ``block`` it is created on hold."""
    with connect_closing(board="default") as conn:
        if not block:
            return kanban_db.create_task(conn, title=title, initial_status="blocked")
        task = kanban_db.create_task(conn, title=title, assignee="worker")
        assert kanban_db.block_task(conn, task, **block)
        return task


def shown(channel) -> str:
    """Everything OMA sent to the person, as they read it."""
    return "\n".join(message.shown for message in channel.alerts())


@pytest.mark.asyncio
async def test_every_channel_says_a_stopped_worker_in_plain_words(channel, workspace):
    home, _, _ = workspace
    blocked_task("Write the launch thread",
                 reason=f"pid 2718 exited with code 1{WORKER_OUTPUT_SEP}'Session: local-0f3a9c'")
    await deliver(home, channel)
    notice = channel.alert(BLOCKED)
    assert "Write the launch thread · Default" in notice.text, describe(channel)
    assert "The worker stopped before it finished." in notice.text
    for raw in ("pid 2718", "exited with code", "Session:", "local-0f3a9c", "Worker's last output"):
        assert raw not in shown(channel), f"{raw!r} reached the person: {describe(channel)}"


@pytest.mark.asyncio
async def test_every_channel_says_why_a_task_made_on_hold_waits(channel, workspace):
    home, _, _ = workspace
    blocked_task("Send the partner email")
    await deliver(home, channel)
    notice = channel.alert(BLOCKED)
    assert "This task starts on hold and waits for you." in notice.text, describe(channel)
    assert "initial_status" not in shown(channel)


@pytest.mark.asyncio
async def test_every_channel_shows_a_newsletter_draft_as_its_words(channel, workspace):
    home, source, _ = workspace
    newsletter = {"platform": "listmonk", "kind": "post", "account": {"id": "list"},
                  "content": {"title": "Edition 7", "text": NEWSLETTER}}
    with connect_campaign_data(source / "campaigns" / "demo", write=True) as conn:
        conn.execute("UPDATE publication_revisions SET draft = ? WHERE publication_id = ?",
                     (json.dumps(newsletter), PUBLICATION))
    await deliver(home, channel)
    approval = channel.alert(APPROVAL)
    assert "Spring charms are here" in approval.text, describe(channel)
    assert "Mix & match five new charms." in approval.text and "Shop the drop" in approval.text
    for markup in ("<", "PRESENT", "Preheader"):
        assert markup not in approval.text, f"{markup!r} reached the person: {describe(channel)}"


@pytest.mark.asyncio
async def test_every_channel_shows_each_console_choice_in_full(channel, workspace):
    home, _, _ = workspace
    choices = [f"Plan {n}: post the launch thread from the brand account at {n + 8}am, reply to every comment "
               f"for an hour, then pin the thread to the profile for the rest of the week (Recommended)"
               for n in range(1, 11)]
    runner = channel.runner()
    prompt = {"question": "Which launch plan should the social agent follow?", "choices": choices}
    runner.adapters[Platform.API_SERVER] = SimpleNamespace(
        _oma_console_prompts={"run-1": {("prompt-1", 1): ("clarify", prompt)}})
    await OmaNotifications(home).tick(runner)
    text = shown(channel)
    for number, choice in enumerate(choices, 1):
        assert f"{number}. {choice}" in text, f"choice {number} was cut: {describe(channel)}"
    if channel.has_buttons:
        assert any(label == "Answer" for message in channel.alerts(QUESTION) for label, _ in message.buttons)
    else:
        assert "send: comment " in text
