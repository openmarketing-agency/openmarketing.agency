"""The same OMA alert flows on every supported chat platform, through each platform's real adapter.

Each fake channel (``oma_fake_channels.py`` beside this file) replaces only the platform's network client,
so these tests cover what reaches the person, how they act on it, and what then changes in OMA.
"""

import json

import pytest

from gateway.oma_notifications import OmaNotifications
from hermes_cli import kanban_db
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
APPROVAL = "📝 A publication needs approval"
BLOCKER = "⛔ A task is blocked"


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
