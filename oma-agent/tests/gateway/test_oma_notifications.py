"""Exercise OMA alerts, chat approvals, and blocker replies against real workspace state."""

import re
from types import SimpleNamespace
from unittest.mock import AsyncMock

import json

import pytest

from agent.runtime_scope import bind_profile_scope
from gateway.config import GatewayConfig, Platform, PlatformConfig
from gateway.oma_alert_actions import act, intercept, item_code
from gateway.oma_notifications import OmaNotifications
from gateway.platforms.base import SendResult
from gateway.platforms.event import MessageEvent
from gateway.session import SessionSource
from gateway.session_identity import canonical_identity
from hermes_cli import kanban_db
from hermes_cli.config import atomic_config_replace, atomic_config_write
from hermes_cli.kanban_db_connect import connect_closing


from hermes_cli.oma_campaigns import publications
from hermes_cli.oma_campaigns.source import read_mapping
from hermes_cli.oma_campaigns.storage import connect_campaign_data
from hermes_cli.oma_workspace.attention import read_attention
from hermes_cli.oma_workspace.channels import update_channel_settings
from tests import oma_campaign_fixtures

bundle = oma_campaign_fixtures.bundle
PUBLICATION = "a" * 32
CONSOLE = "https://oma.example.test"
USER = "123456789"
IMAGE = "https://cdn.example.test/clog.png"
DRAFT = {
    "platform": "instagram", "kind": "post", "account": {"id": "acct", "handle": "clozva"},
    "content": {
        "title": "Instagram charm keyword post", "text": "Charms, your mix.\n\nComment CHARM for the guide.",
        "media": [{"asset_id": "img1", "kind": "image", "url": IMAGE}],
    },
}


@pytest.fixture
def workspace(bundle):
    home, source, _ = bundle
    with connect_campaign_data(source / "campaigns" / "demo", write=True) as conn:
        conn.execute(
            "INSERT INTO publications(id, revision, status, created_at, updated_at) "
            "VALUES (?, 1, 'pending_approval', '', ''), (?, 1, 'draft', '', '')",
            (PUBLICATION, "b" * 32),
        )
        conn.execute("INSERT INTO publication_revisions VALUES (?, 1, ?)", (PUBLICATION, json.dumps(DRAFT)))
    with connect_closing(board="default") as conn:
        task = kanban_db.create_task(conn, title="Confirm account access", assignee="worker",
                                     body="Verify access to the brand account.")
        assert kanban_db.block_task(conn, task, kind="needs_input", reason="Choose the correct account.")
    return home, source, task


def configure(home, *, enabled=None, allow_actions=False):
    atomic_config_replace(home / "config.yaml", {"gateway": {"oma_notifications": {
        **({"enabled": enabled} if enabled is not None else {}),
        "console_url": CONSOLE,
        "destinations": [
            {"platform": "telegram", "chat_id": USER, "user_id": USER, "allow_actions": allow_actions},
            {"platform": "telegram", "chat_id": "-100123456789", "thread_id": "22"},
        ],
    }}})


def event_for(runner, home, command, *, user=USER, chat=USER, chat_type="dm", thread=None, platform=Platform.TELEGRAM):
    source = SessionSource(platform=platform, user_id=user, chat_id=chat, chat_type=chat_type, thread_id=thread)
    assert canonical_identity(source, runner=runner, primary_home=home) is not None
    return MessageEvent(text=command, source=source)


@pytest.mark.asyncio
async def test_alerts_default_on_for_configured_destinations_and_retry_unsent(workspace):
    home, source, task = workspace
    send = AsyncMock(return_value=SendResult(success=True))
    send_image = AsyncMock(return_value=SendResult(success=True))
    adapter = SimpleNamespace(send=send, send_image=send_image)
    runner = SimpleNamespace(
        config=GatewayConfig(platforms={Platform.TELEGRAM: PlatformConfig(enabled=True)}),
        adapters={Platform.TELEGRAM: adapter},
        _thread_metadata_for_target=lambda platform, chat, thread, **kw: {"thread_id": thread} if thread else None,
    )
    service = OmaNotifications(home)
    await service.tick(runner)
    send.assert_not_awaited()

    configure(home, enabled=False)
    await service.tick(runner)
    send.assert_not_awaited()

    configure(home)
    send.side_effect = [
        SendResult(success=False), SendResult(success=True),
        SendResult(success=True), SendResult(success=True),
    ]
    await service.tick(runner)
    assert send.await_count == 4
    chat, alert = send.await_args_list[1].args
    assert chat == "-100123456789"
    code = item_code("approval", read_attention(home, "approval")[0][0])
    assert alert.startswith("📝 A publication needs approval\n\nDemo · Instagram charm keyword post")
    assert "Instagram · Post · clozva" in alert and "No release time set." in alert
    assert "Charms, your mix.\nComment CHARM for the guide." in alert and "1 media attachment" in alert
    assert f"Review in OMA: {CONSOLE}/approvals#publication-demo-{PUBLICATION}" in alert
    assert alert.endswith(f'Reply "approve" to this message, or send: approve {code}')
    blocker = send.await_args_list[3].args[1]
    assert blocker.startswith("⛔ A task is blocked\n\nConfirm account access (default)\n\nChoose the correct account.")
    assert "send: comment " in blocker and "send: unblock " in blocker
    assert send_image.await_count == 1 and send_image.await_args.args == ("-100123456789", IMAGE)
    assert send.await_args_list[1].kwargs["metadata"]["thread_id"] == "22"

    send.side_effect = None
    await OmaNotifications(home).tick(runner)
    assert send.await_count == 5
    assert send.await_args.args[0] == USER
    await OmaNotifications(home).tick(runner)
    assert send.await_count == 5

    with connect_campaign_data(source / "campaigns" / "demo", write=True) as conn:
        conn.execute("UPDATE publications SET status = 'approved' WHERE id = ?", (PUBLICATION,))
    with connect_closing(board="default") as conn:
        assert kanban_db.unblock_task(conn, task)
    await OmaNotifications(home).tick(runner)
    assert send.await_count == 5
    assert read_attention(home, "approval") == ([], False)
    assert read_attention(home, "blocker") == ([], False)

    with connect_closing(board="default") as conn:
        assert kanban_db.block_task(conn, task, reason="Confirm the service account.")
    await OmaNotifications(home).tick(runner)
    assert send.await_count == 7


@pytest.mark.asyncio
async def test_busy_slash_lists_use_current_workspace_and_check_identity(workspace):
    from gateway.run import GatewayRunner

    home, _, task = workspace
    runner = object.__new__(GatewayRunner)
    runner.config = GatewayConfig(multiplex_profiles=False)
    runner._check_slash_access = lambda *_: None

    configure(home, enabled=False)
    assert "disabled for this Agent" in await runner._handle_blockers_command(event_for(runner, home, "/blockers"))
    configure(home)

    event = event_for(runner, home, "/approval")
    handled, reply = await runner._hm_busy_slash_or_photo(event, event.source, "busy")
    assert handled and "Pending approvals" in reply
    assert f"{CONSOLE}/approvals#publication-demo-{PUBLICATION}" in reply
    assert "bbbbbbbb" not in reply

    event = event_for(runner, home, "/blockers", thread="33")
    handled, reply = await runner._hm_busy_slash_or_photo(event, event.source, "busy")
    assert handled and "Choose the correct account." in reply
    assert f"{CONSOLE}/tasks?task=default%2F{task}#task-detail" in reply

    foreign_home = home / "profiles" / "other"
    with bind_profile_scope(foreign_home, hydrate_secrets=False):
        foreign_event = event_for(runner, foreign_home, "/blockers")
    assert "default OMA Agent" in await runner._handle_blockers_command(foreign_event)


@pytest.mark.asyncio
@pytest.mark.parametrize(("platform", "chat_id", "chat_type"), [
    (Platform.TELEGRAM, USER, "dm"),
    (Platform.DISCORD, USER, "dm"),
    (Platform.DISCORD, "456", "group"),
])
@pytest.mark.parametrize("dispatch_method", ["_hm_dispatch_idle_commands", "_hm_busy_slash_or_photo"])
async def test_attention_lists_need_no_notification_destination(
    workspace, monkeypatch, platform, chat_id, chat_type, dispatch_method,
):
    from gateway.run import GatewayRunner

    home, _, task = workspace
    runner = object.__new__(GatewayRunner)
    channel = PlatformConfig(enabled=True)
    runner.config = GatewayConfig(multiplex_profiles=False, platforms={platform: channel})
    runner._hm_command_hooks = AsyncMock(return_value=(False, None, None))
    dispatch = getattr(runner, dispatch_method)

    async def command(text):
        event = event_for(runner, home, text, platform=platform, chat=chat_id, chat_type=chat_type)
        handled, reply = await dispatch(event, event.source, "session")
        assert handled
        return reply

    assert not OmaNotifications(home).settings().destinations
    approvals = await command("/approval")
    assert "Pending approvals" in approvals and "Instagram charm keyword post" in approvals
    assert "/approval review" not in approvals
    for name in ("/blockers", "/blocker"):
        blockers = await command(name)
        assert "Confirm account access" in blockers and "/blockers show" not in blockers
    assert "authorized direct chat" in await command(f"/blockers show default/{task}")
    assert "authorized direct chat" in await command(f"/blockers reply default/{task} Comment")
    assert "authorized direct chat" in await command("/approval review demo/publication")
    assert "authorized direct chat" in await command("/approval confirm code")

    channel.extra.update(allow_admin_from=["987"], group_allow_admin_from=["987"])
    assert "/approval is admin-only here" in await command("/approval")
    channel.extra.update(user_allowed_commands=["approval"], group_user_allowed_commands=["approval"])
    assert "Pending approvals" in await command("/approval")

    monkeypatch.setattr("gateway.oma_notifications.load_managed_config",
                        lambda **_: {"gateway": {"oma_notifications": {"enabled": False}}})
    assert "disabled for this Agent" in await command("/approval")


def chat_event(text, *, chat="-100123456789", reply_to=None):
    source = SessionSource(platform=Platform.TELEGRAM, user_id="42", user_name="Ana", chat_id=chat, chat_type="group")
    return MessageEvent(text=text, source=source, reply_to_message_id=reply_to)


@pytest.mark.asyncio
async def test_telegram_console_connection_sends_alerts_in_a_dm(workspace):
    from gateway.run import GatewayRunner

    home, _, _ = workspace
    update_channel_settings(home, {
        "kind": "connection", "platform": "telegram",
        "values": {"allowedUsers": USER, "botToken": "123456:" + "T" * 30},
    })
    runner = object.__new__(GatewayRunner)
    runner.config = GatewayConfig(
        multiplex_profiles=False, platforms={Platform.TELEGRAM: PlatformConfig(enabled=True)},
    )
    send = AsyncMock(return_value=SendResult(success=True))
    runner.adapters = {Platform.TELEGRAM: SimpleNamespace(send=send)}
    runner._thread_metadata_for_target = lambda *_args, **_kwargs: None
    await runner._oma_channel_service().tick(runner)
    assert [call.args[0] for call in send.await_args_list] == [USER, USER]

    assert "Pending approvals" in await runner._handle_approval_command(event_for(runner, home, "/approval"))
    assert "Choose the correct account." in await runner._handle_blockers_command(event_for(runner, home, "/blockers"))


@pytest.mark.asyncio
async def test_alert_chat_can_approve_comment_and_unblock(workspace, bundle):
    home, source, task = workspace
    config = source / "campaigns" / "demo" / "config.yaml"
    atomic_config_write(config, {**read_mapping(config), "model": "provider/test-model"})
    assert bundle[2](["install", "demo"]) == 0
    configure(home)
    ids = iter(range(1, 100))
    send = AsyncMock(side_effect=lambda *a, **kw: SendResult(success=True, message_id=f"m{next(ids)}"))
    runner = SimpleNamespace(
        config=GatewayConfig(platforms={Platform.TELEGRAM: PlatformConfig(enabled=True)}),
        adapters={Platform.TELEGRAM: SimpleNamespace(send=send)},
        _thread_metadata_for_target=lambda platform, chat, thread, **kw: {"thread_id": thread} if thread else None,
    )
    await OmaNotifications(home).tick(runner)
    approval = item_code("approval", read_attention(home, "approval")[0][0])
    blocker = item_code("blocker", read_attention(home, "blocker")[0][0])
    sent = {call.args[0] + call.args[1].split("\n")[0]: f"m{index}" for index, call in enumerate(send.await_args_list, 1)}
    blocker_message = sent["-100123456789⛔ A task is blocked"]

    # Chats that are not alert destinations, and ordinary messages, stay with the agent.
    assert await intercept(chat_event(f"approve {approval}", chat="-100999")) is None
    assert await intercept(chat_event("approve")) is None
    assert await intercept(chat_event("hello", reply_to="unrelated")) is None
    refused = await act("telegram", "-100999", "Ana", "approve", approval)
    assert not refused.ok and "not set up" in refused.message

    # A blocker code cannot approve, and a reply to the blocker alert becomes a comment.
    assert "does not apply" in await intercept(chat_event(f"approve {blocker}"))
    reply = await intercept(chat_event("Use the brand account.", reply_to=blocker_message))
    assert reply.startswith("💬 Comment added by Ana (telegram)")
    with connect_closing(board="default") as conn:
        comments = kanban_db.list_comments(conn, task)
    assert [(c.author, c.body) for c in comments] == [("Ana (telegram)", "Use the brand account.")]
    assert (await intercept(chat_event(f"unblock {blocker}"))).startswith("▶️ Unblocked by Ana (telegram)")
    again = await act("telegram", "-100123456789", "Ana", "unblock", blocker)
    assert not again.ok and again.final and "no longer blocked" in again.message

    approved = await act("telegram", "-100123456789", "Ana", "approve", approval, thread_id="22")
    assert approved.ok and approved.final and approved.message.startswith("✅ Approved by Ana (telegram).")
    with connect_campaign_data(source / "campaigns" / "demo") as conn:
        row = conn.execute("SELECT status, approved_by FROM publications WHERE id = ?", (PUBLICATION,)).fetchone()
    assert tuple(row) == ("approved", "Ana (telegram)")
    assert read_attention(home, "approval") == ([], False)


@pytest.mark.asyncio
async def test_private_telegram_details_precede_existing_native_actions(workspace):
    home, source, task = workspace
    full_text = "Opening.\n\n" + ("Long draft text. " * 65) + "\nThe last paragraph."
    draft = {**DRAFT, "content": {**DRAFT["content"], "text": full_text}}
    with connect_campaign_data(source / "campaigns" / "demo", write=True) as conn:
        conn.execute("UPDATE publication_revisions SET draft = ? WHERE publication_id = ?", (json.dumps(draft), PUBLICATION))
    with connect_closing(board="default") as conn:
        kanban_db.add_comment(conn, task, "Ana", "Ask the owner to grant access.")

    timeline = []

    async def send_details(chat, text, **kwargs):
        timeline.append((chat, "detail", text))
        return SendResult(success=True)

    async def send_card(chat, alert, **kwargs):
        timeline.append((chat, "card", alert))
        return SendResult(success=True, message_id=str(len(timeline)))

    runner = SimpleNamespace(
        config=GatewayConfig(platforms={Platform.TELEGRAM: PlatformConfig(enabled=True)}),
        adapters={Platform.TELEGRAM: SimpleNamespace(send=send_details, send_oma_alert=send_card)},
        _thread_metadata_for_target=lambda platform, chat, thread, **kw: {"thread_id": thread} if thread else None,
    )
    configure(home)
    await OmaNotifications(home).tick(runner)
    assert len(timeline) == 4
    assert all(kind == "card" and "The last paragraph." not in alert.text for _, kind, alert in timeline)

    configure(home, allow_actions=True)
    await OmaNotifications(home).tick(runner)
    [publication, approve, blocker, controls] = timeline[4:]
    assert all(entry[0] == USER for entry in (publication, approve, blocker, controls))
    assert [entry[1] for entry in (publication, approve, blocker, controls)] == ["detail", "card", "detail", "card"]
    assert full_text in publication[2] and "Destination: instagram · clozva" in publication[2]
    assert approve[2].buttons[0].action == "approve"
    assert "Verify access to the brand account." in blocker[2]
    assert "Ask the owner to grant access." in blocker[2]
    assert [button.action for button in controls[2].buttons] == ["comment", "unblock"]
    await OmaNotifications(home).tick(runner)
    assert len(timeline) == 8


@pytest.mark.asyncio
async def test_blockers_list_groups_boards_with_short_reasons_and_detail_commands(workspace):
    from gateway.run import GatewayRunner
    from plugins.platforms.telegram.telegram_markdown import to_markdown_v2

    home, _, default_task = workspace
    configure(home)
    board = "campaign-social"
    kanban_db.create_board(board, name="Social Community")
    publication = "e" * 32
    worker_log = (
        "pid 2718 exited with code 130 [owner admission settled interrupted] "
        "Worker's last output: 'Session: local-example-session'"
    )
    with connect_closing(board=board) as conn:
        interrupted = kanban_db.create_task(conn, title=f"Publish publication {publication}", priority=3)
        assert kanban_db.block_task(conn, interrupted, reason=worker_log)
        blocked_post = kanban_db.create_task(conn, title=f"Publish publication {'f' * 32}", priority=2)
        assert kanban_db.block_task(
            conn, blocked_post, reason=f"Publication {'f' * 32} rev 1 is an Instagram feed post with no media asset.",
        )
        for title in ("Check channel access", "Review publishing scope"):
            task = kanban_db.create_task(conn, title=title)
            assert kanban_db.block_task(conn, task, reason="Check the account permissions before continuing.")

    runner = object.__new__(GatewayRunner)
    runner.config = GatewayConfig(multiplex_profiles=False)
    first = await runner._handle_blockers_command(event_for(runner, home, "/blockers"))
    assert first.startswith("**Blocked tasks (5)**\n\nPage 1 of 2")
    assert f"**Default**\n\n**Confirm account access**\nChoose the correct account.\n`/blockers show default/{default_task}`" in first
    assert first.count("**Social Community**") == 1
    assert f"**Publish · eeeeeeee**\nThe worker was interrupted.\n`/blockers show {board}/{interrupted}`" in first
    assert "An Instagram feed post with no media asset." in first
    assert "local-example-session" not in first and publication not in first
    assert "Next · `/blockers 2`" in first
    assert "*Social Community*" in to_markdown_v2(first)

    second = await runner._handle_blockers_command(event_for(runner, home, "/blockers 2"))
    assert "Page 2 of 2" in second and "Previous · `/blockers 1`" in second
    assert "Next ·" not in second
    detail = await runner._handle_blockers_command(event_for(runner, home, f"/blockers show {board}/{interrupted}"))
    assert worker_log in detail


@pytest.mark.asyncio
async def test_channel_approval_confirms_the_reviewed_revision_and_schedule_once(bundle):
    from gateway.run import GatewayRunner

    home, root, cli = bundle
    campaign_file = root / "campaigns/demo/config.yaml"
    atomic_config_write(campaign_file, {**read_mapping(campaign_file), "model": "provider/test-model"})
    assert cli(["install", "demo"]) == 0
    assert cli(["lifecycle", "demo", "resumed"]) == 0
    scheduled_at = "2035-01-01T05:00:00+00:00"
    draft = {"kind": "post", "platform": "x", "account": {"id": "fixture"},
             "content": {"text": "Exact text to review."}, "scheduled_at": scheduled_at}
    saved = publications.save_publication(home, "demo", "demo__worker", draft)
    ident = saved["id"]
    runner = object.__new__(GatewayRunner)
    runner.config = GatewayConfig(multiplex_profiles=False)
    runner._check_slash_access = lambda *_: None

    async def command(text, **source):
        event = event_for(runner, home, text, **source)
        handled, reply = await runner._hm_busy_slash_or_photo(event, event.source, "busy")
        assert handled
        return reply

    configure(home)
    review = f"/approval review demo/{ident}"
    assert "read-only" in await command(review)
    configure(home, allow_actions=True)
    assert review in await command("/approval")
    preview = await command(review)
    assert "Exact text to review." in preview and scheduled_at in preview
    code = re.search(r"/approval confirm ([\w-]+)", preview)[1]
    assert "invalid or expired" in await command(f"/approval confirm {code}", thread="33")
    assert "authorized direct chat" in await command(f"/approval confirm {code}", user="999")

    new_time = "2035-01-01T06:00:00+00:00"
    publications.change_publication_schedule(home, "demo", ident, 1, saved["schedule_version"],
                                             "pending_approval", new_time)
    assert "release time changed" in await command(f"/approval confirm {code}")

    preview = await command(review)
    code = re.search(r"/approval confirm ([\w-]+)", preview)[1]
    assert new_time in preview
    publications.save_publication(home, "demo", "demo__worker", {**draft, "scheduled_at": new_time},
                                  publication_id=ident, revision=1)
    assert "publication changed" in await command(f"/approval confirm {code}")

    preview = await command(review)
    assert "revision 2" in preview
    code = re.search(r"/approval confirm ([\w-]+)", preview)[1]
    assert "Approved revision 2" in await command(f"/approval confirm {code}")
    assert "invalid or expired" in await command(f"/approval confirm {code}")
    approved = publications.get_publication(home, "demo", "demo__worker", ident)
    assert approved["approval"]["by"] == f"telegram:{USER}"
    assert approved["scheduled_at"] == new_time
    with connect_closing(board="campaign-demo") as conn:
        assert [task.id for task in kanban_db.list_tasks(conn)] == [approved["task_id"]]


@pytest.mark.asyncio
async def test_channel_blocker_reply_preserves_message_and_does_not_resume(workspace):
    from gateway.run import GatewayRunner

    home, _, task_id = workspace
    configure(home, allow_actions=True)
    runner = object.__new__(GatewayRunner)
    runner.config = GatewayConfig(multiplex_profiles=False)
    runner._check_slash_access = lambda *_: None
    message = "Use the main account — access is ready.\nThe owner confirmed."
    event = event_for(runner, home, f"/blocker reply default/{task_id} {message}")
    handled, reply = await runner._hm_busy_slash_or_photo(event, event.source, "busy")
    assert handled and reply == "Reply added to the blocked task."
    with connect_closing(board="default") as conn:
        assert kanban_db.get_task(conn, task_id).status == "blocked"
        [comment] = kanban_db.list_comments(conn, task_id)
        assert comment.author == f"telegram:{USER}" and comment.body == message
        assert kanban_db.unblock_task(conn, task_id)

    assert "no longer blocked" in await runner._handle_blockers_command(event)
    with connect_closing(board="default") as conn:
        assert len(kanban_db.list_comments(conn, task_id)) == 1
