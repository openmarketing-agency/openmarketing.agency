"""Exercise OMA alerts, chat approvals, and blocker replies against real workspace state."""

import re
from types import SimpleNamespace
from unittest.mock import AsyncMock

import json

import pytest

from agent.runtime_scope import bind_profile_scope
from gateway.config import GatewayConfig, Platform, PlatformConfig
from gateway.oma_alert_actions import act, act_on_personal_alert, approve_discord_dm, intercept, item_code
from gateway.oma_notifications import Destination, OmaNotifications
from gateway.platforms.base import SendResult, coerce_plaintext_gateway_command
from gateway.platforms.event import MessageEvent
from gateway.session import SessionSource
from gateway.session_identity import canonical_identity
from hermes_cli import kanban_db
from hermes_cli.config import atomic_config_replace, atomic_config_write
from hermes_cli.kanban_db_connect import connect_closing


from hermes_cli.oma_campaigns import publications
from hermes_cli.oma_campaigns.source import read_mapping
from hermes_cli.oma_campaigns.storage import connect_campaign_data
from hermes_cli.oma_workspace.attention import AttentionItem, read_attention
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
    assert f"Review in OMA: {CONSOLE}/approvals/demo/{PUBLICATION}" in alert
    assert alert.endswith(f'Reply "approve" to this message, or send: approve {code}')
    blocker = send.await_args_list[3].args[1]
    assert blocker.startswith("⛔ A task is blocked\n\nConfirm account access (default)\n\nChoose the correct account.")
    assert "This task needs your input." in blocker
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


INCIDENT_ID = "11111111-1111-4111-8111-111111111111"
CONSOLE_PROMPTS = [
    ("run-1", "prompt-1", 1, "clarify", {"question": "Which audience should the post target?",
                                         "choices": ["Commuters", "Nurses"]}),
    ("run-2", "prompt-2", 1, "approval", {"description": "Restart the WordPress app",
                                          "command": "oma apps restart wordpress"}),
]


def _incident(state="open", last_seen=200):
    return {
        "id": INCIDENT_ID, "source": "infrastructure", "target": "docker",
        "app_id": None, "instance_id": None, "deployment_id": None, "first_seen": 100,
        "last_seen": last_seen, "occurrences": 1, "state": state,
        "evidence": {"reason": "docker_unavailable"}, "delivery": "pending", "task_id": None,
    }


def _attention_sources(home, monkeypatch, prompts):
    """A blocked incident, an onboarding plan ready for review, and Console prompts."""
    from gateway.platforms import api_server_authority_runs
    from hermes_cli import oma_maintenance
    from hermes_cli.oma_workspace.onboarding import BOARD, RESEARCH

    profile = home / "profiles" / "maintenance"
    profile.mkdir(parents=True)
    (profile / "config.yaml").write_text("{}\n")
    oma_maintenance.ensure()
    task_id = oma_maintenance.publish(_incident())["task_id"]
    with connect_closing(board="maintenance") as conn:
        assert kanban_db.block_task(conn, task_id, reason="Docker access requires the host operator.")
    kanban_db.create_board(BOARD)
    with connect_closing(board=BOARD) as conn:
        for index, card in enumerate(RESEARCH):
            task = kanban_db.create_task(conn, title=card, created_by=BOARD, idempotency_key=f"onboarding:{card}")
            conn.execute("UPDATE tasks SET status = 'done', completed_at = ? WHERE id = ?", (index + 1, task))
    monkeypatch.setattr(api_server_authority_runs, "console_attention_details", lambda _runner: tuple(prompts))
    return task_id


@pytest.mark.asyncio
async def test_incident_onboarding_and_console_alerts_carry_their_actions(workspace, monkeypatch):
    from hermes_cli import oma_maintenance

    home, source, generic_task = workspace
    prompts = list(CONSOLE_PROMPTS)
    incident_task = _attention_sources(home, monkeypatch, prompts)
    atomic_config_replace(home / "config.yaml", {"gateway": {"oma_notifications": {
        "console_url": CONSOLE, "destinations": [{"platform": "telegram", "chat_id": USER}],
    }}})
    send = AsyncMock(return_value=SendResult(success=True))
    buttons = AsyncMock(return_value=SendResult(success=True))
    adapter = SimpleNamespace(send=send, send_oma_alert=buttons)
    runner = SimpleNamespace(config=GatewayConfig(), adapters={Platform.TELEGRAM: adapter},
                             _thread_metadata_for_target=lambda *_args, **_kwargs: None)
    service = OmaNotifications(home)
    await service.tick(runner)
    delivered = [call.args[1] for call in buttons.await_args_list]
    assert [alert.kind for alert in delivered] == ["approval", "blocker", "incident", "input", "console_input", "tool_approval"]
    alerts = {alert.kind: alert for alert in delivered}
    assert "Confirm account access" in alerts["blocker"].button_text
    blockers, partial = read_attention(home, "blocker")
    assert not partial and {item.key[1] for item in blockers} == {generic_task, incident_task}
    actions = {kind: [button.action for button in alert.buttons] for kind, alert in alerts.items()}
    assert actions["incident"] == ["fix"] and actions["input"] == ["confirm", "comment"]
    assert actions["tool_approval"] == ["allow", "deny"] and actions["console_input"] == ["comment"]

    incident = alerts["incident"].button_text
    assert f"{CONSOLE}/incidents?incident={INCIDENT_ID}#incident-detail" in incident
    assert "docker" in incident and "Docker unavailable" in incident and "Check the Maintenance card" in incident
    assert alerts["incident"].buttons[0].label == "Retry Maintenance"
    assert f"{CONSOLE}/onboarding/progress" in alerts["input"].button_text
    assert "Reply to this message with the changes you want." in alerts["input"].button_text
    question = alerts["console_input"].button_text
    assert "Which audience should the post target?" in question and "1. Commuters\n2. Nurses" in question
    tool = alerts["tool_approval"].button_text
    assert "Restart the WordPress app" in tool and "Command:\noma apps restart wordpress" in tool
    assert "session or always stays in OMA" in tool
    assert "send: allow " in alerts["tool_approval"].plain_text and "send: fix " in alerts["incident"].plain_text
    send.assert_not_awaited()
    await OmaNotifications(home).tick(runner)
    assert buttons.await_count == len(delivered)

    oma_maintenance.publish(_incident("recovered", 300))
    (source / "brand").mkdir()
    (source / "brand" / ".onboarding.yaml").write_text("provisioning_job: confirmed\n")
    prompts.clear()
    assert read_attention(home, "incident") == read_attention(home, "input") == ([], False)
    await service.tick(runner)
    assert buttons.await_count == len(delivered)


@pytest.mark.asyncio
async def test_incident_escalation_receipts_and_fix_follow_the_current_block(workspace, monkeypatch):
    from gateway.oma_alert_actions import remember_alert

    home, _, _ = workspace
    task_id = _attention_sources(home, monkeypatch, [])
    atomic_config_replace(home / "config.yaml", {"gateway": {"oma_notifications": {
        "destinations": [{"platform": "telegram", "chat_id": USER}],
    }}})
    send = AsyncMock(return_value=SendResult(success=True, message_id="fixture"))
    runner = SimpleNamespace(config=GatewayConfig(), adapters={Platform.TELEGRAM: SimpleNamespace(send_oma_alert=send)},
                             _thread_metadata_for_target=lambda *_args, **_kwargs: None)
    service = OmaNotifications(home)
    old_item = AttentionItem(("host", INCIDENT_ID, 0), "docker", "")
    old_code = item_code("incident", old_item)
    path, _ = service._receipts()
    path.parent.mkdir(parents=True, exist_ok=True)
    receipt = service.settings().destinations[0].receipt("incident", old_item)
    path.write_text(json.dumps([receipt]))
    remember_alert(home, "incident", old_item, "telegram", USER, "legacy")

    def incident_alerts():
        return [call.args[1] for call in send.await_args_list if call.args[1].kind == "incident"]

    await service.tick(runner)
    [first] = incident_alerts()
    assert first.code != old_code
    await OmaNotifications(home).tick(runner)
    assert incident_alerts() == [first]
    with connect_closing(board="maintenance") as conn:
        assert kanban_db.unblock_task(conn, task_id)
        assert kanban_db.block_task(conn, task_id, kind="needs_input", reason="A second blocker needs help.")
    await OmaNotifications(home).tick(runner)
    _, second = incident_alerts()
    assert second.code not in (old_code, first.code)
    await OmaNotifications(home).tick(runner)
    assert incident_alerts() == [first, second]

    for code in (old_code, first.code):
        stale = await act("telegram", USER, "Ana", "fix", code)
        assert not stale.ok and stale.final and "latest" in stale.message
    with connect_closing(board="maintenance") as conn:
        task = kanban_db.get_task(conn, task_id)
        assert task and task.status == "blocked"
        assert kanban_db.list_comments(conn, task_id) == []
    valid = await act("telegram", USER, "Ana", "fix", second.code)
    assert valid.ok
    replay = await act("telegram", USER, "Ana", "fix", second.code)
    assert not replay.ok and replay.final
    with connect_closing(board="maintenance") as conn:
        task = kanban_db.get_task(conn, task_id)
        assert task and task.status == "ready"
        assert len(kanban_db.list_comments(conn, task_id)) == 1


@pytest.mark.asyncio
async def test_incident_repeat_of_same_block_notifies_triage_without_a_retry(workspace, monkeypatch):
    home, _, _ = workspace
    task_id = _attention_sources(home, monkeypatch, [])
    atomic_config_replace(home / "config.yaml", {"gateway": {"oma_notifications": {
        "console_url": CONSOLE, "destinations": [{"platform": "telegram", "chat_id": USER}],
    }}})
    result = SendResult(success=True, message_id="fixture")
    send = AsyncMock(return_value=result)
    buttons = AsyncMock(return_value=result)
    runner = SimpleNamespace(config=GatewayConfig(),
                             adapters={Platform.TELEGRAM: SimpleNamespace(send=send, send_oma_alert=buttons)},
                             _thread_metadata_for_target=lambda *_args, **_kwargs: None)
    await OmaNotifications(home).tick(runner)
    [retry] = [call.args[1] for call in buttons.await_args_list if call.args[1].kind == "incident"]
    assert (await act("telegram", USER, "Ana", "fix", retry.code)).ok
    with connect_closing(board="maintenance") as conn:
        assert kanban_db.block_task(conn, task_id, reason="Still needs the host operator.")
        task = kanban_db.get_task(conn, task_id)
        # A re-blocked task waits for a person; the repeat count, not a triage move, marks the handoff.
        assert task and task.status == "blocked" and task.block_recurrences == 2
    buttons.reset_mock()
    await OmaNotifications(home).tick(runner)
    await OmaNotifications(home).tick(runner)
    send.assert_awaited_once()
    [handoff] = send.await_args_list
    text = handoff.args[1]
    assert "needs operator review" in text
    assert f"{CONSOLE}/incidents?incident={INCIDENT_ID}#incident-detail" in text
    assert "Retry Maintenance" not in text and "send: fix" not in text
    buttons.assert_not_awaited()
    stale = await act("telegram", USER, "Ana", "fix", retry.code)
    assert not stale.ok and stale.final


@pytest.mark.asyncio
async def test_alert_chat_answers_console_prompts_fixes_incidents_and_confirms_onboarding(workspace, monkeypatch):
    from gateway import oma_alert_actions
    from gateway.platforms import api_server_authority_runs
    from hermes_cli.oma_workspace import onboarding
    from persistence import AuthorityRefusal

    home, _, _ = workspace
    incident_task = _attention_sources(home, monkeypatch, CONSOLE_PROMPTS)
    configure(home)
    ids = iter(range(1, 100))
    send = AsyncMock(side_effect=lambda *a, **kw: SendResult(success=True, message_id=f"m{next(ids)}"))
    api = SimpleNamespace()
    runner = SimpleNamespace(
        config=GatewayConfig(platforms={Platform.TELEGRAM: PlatformConfig(enabled=True)}),
        adapters={Platform.TELEGRAM: SimpleNamespace(send=send), Platform.API_SERVER: api},
        _thread_metadata_for_target=lambda platform, chat, thread, **kw: {"thread_id": thread} if thread else None,
    )
    await OmaNotifications(home).tick(runner)
    oma_alert_actions.bind_runner(runner)
    sent = {call.args[0] + call.args[1].split("\n")[0]: f"m{index}" for index, call in enumerate(send.await_args_list, 1)}
    group = "-100123456789"
    codes = {kind: item_code(kind, item) for kind in ("incident", "input")
             for item in read_attention(home, kind)[0]}
    tool_code = next(code for code in oma_alert_actions._load(home) if oma_alert_actions._load(home)[code]["kind"] == "tool_approval")
    question_code = next(code for code in oma_alert_actions._load(home) if oma_alert_actions._load(home)[code]["kind"] == "console_input")

    # Console prompts are answered with the same call the Console makes.
    respond = AsyncMock(return_value={"status": "resolved"})
    monkeypatch.setattr(api_server_authority_runs, "respond_run", respond)
    assert "does not apply" in (await act("telegram", group, "Ana", "deny", question_code, thread_id="22")).message
    allowed = await act("telegram", group, "Ana", "allow", tool_code, thread_id="22")
    assert allowed.ok and allowed.final and allowed.message == "✅ Approved once by Ana (telegram)."
    assert respond.await_args.args == (api, "run-2", {"request_id": "prompt-2", "execution_generation": 1,
                                                      "choice": "once"})
    assert respond.await_args.kwargs == {"kind": "approval"}
    answer = await intercept(chat_event("2", reply_to=sent[group + "💬 An OMA Console chat needs your input"]))
    assert answer == "💬 Answer sent by Ana (telegram)."
    assert respond.await_args.args[2] == {"request_id": "prompt-1", "execution_generation": 1, "answer": "Nurses"}
    assert respond.await_args.kwargs == {"kind": "clarify"}
    respond.side_effect = AuthorityRefusal("approval_not_pending")
    late = await act("telegram", group, "Ana", "deny", tool_code)
    # The approval closed when it was answered: a late answer gets how it was answered.
    assert not late.ok and late.final and late.message == "✅ Approved once."
    assert "approve" in await intercept(chat_event("maybe", reply_to=sent[group + "🔔 An OMA Console action needs approval"]))

    # An incident reply retries the blocked work, not authorizes a disruptive restart.
    fixed = await intercept(chat_event("fix", reply_to=sent[group + "⚠️ Maintenance needs help with an OMA incident"]))
    assert fixed.startswith("🛠️ Ana (telegram) asked Maintenance to retry this incident.")
    with connect_closing(board="maintenance") as conn:
        [note] = kanban_db.list_comments(conn, incident_task)
    assert note.author == "Ana (telegram)" and "smallest fix" in note.body
    assert "does not apply" in (await act("telegram", group, "Ana", "approve", codes["incident"])).message

    # The onboarding plan: changes start a revision; confirming runs the same confirmation as OMA.
    calls = []

    def fake_run(_home, action, *args):
        if action == "revise":
            calls.append((action, json.loads(open(args[1]).read())))
        else:
            calls.append((action, list(args)))
        return onboarding.onboarding_progress(_home)

    monkeypatch.setattr(onboarding, "_run", fake_run)
    plan_message = sent[group + "📋 Your onboarding plan is ready for review"]
    changed = await intercept(chat_event("Lead with Reddit instead of TikTok.", reply_to=plan_message))
    assert changed.startswith("📝 Ana (telegram) asked for changes.")
    assert calls == [("revise", {"author": "Ana (telegram)", "text": "Lead with Reddit instead of TikTok."})]
    confirmed = await act("telegram", group, "Ana", "confirm", codes["input"])
    assert confirmed.ok and confirmed.final and confirmed.message.startswith("✅ Plan confirmed by Ana (telegram).")
    assert calls[-1] == ("confirm", ["--keep-paused"])
    refused = await act("telegram", "-100999", "Ana", "confirm", codes["input"])
    assert not refused.ok and "not set up" in refused.message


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
    assert f"{CONSOLE}/approvals/demo/{PUBLICATION}" in reply
    assert "bbbbbbbb" not in reply

    event = event_for(runner, home, "/blockers", thread="33")
    handled, reply = await runner._hm_busy_slash_or_photo(event, event.source, "busy")
    assert handled and "Choose the correct account." in reply
    assert f"{CONSOLE}/approvals?task=default%2F{task}" in reply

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
async def test_existing_telegram_connection_sends_alerts_without_saving_again(workspace):
    from gateway.run import GatewayRunner

    home, _, _ = workspace
    (home / ".env").write_text(f"TELEGRAM_ALLOWED_USERS={USER}\nTELEGRAM_BOT_TOKEN=fixture\n")
    runner = object.__new__(GatewayRunner)
    runner.config = GatewayConfig(
        multiplex_profiles=False, platforms={Platform.TELEGRAM: PlatformConfig(enabled=True)},
    )
    send = AsyncMock(return_value=SendResult(success=True))
    runner.adapters = {Platform.TELEGRAM: SimpleNamespace(send=send, is_connected=True)}
    runner._thread_metadata_for_target = lambda *_args, **_kwargs: None
    await runner._oma_channel_service().tick(runner)
    assert [call.args[0] for call in send.await_args_list] == [USER, USER]

    assert "Pending approvals" in await runner._handle_approval_command(event_for(runner, home, "/approval"))
    assert "Choose the correct account." in await runner._handle_blockers_command(event_for(runner, home, "/blockers"))


@pytest.mark.asyncio
async def test_connected_personal_channels_receive_both_alerts_and_retry(workspace):
    home, _, _ = workspace
    (home / ".env").write_text(
        "DISCORD_BOT_TOKEN=fixture\nDISCORD_ALLOWED_USERS=123456789012345678\n"
        "SLACK_BOT_TOKEN=fixture\nSLACK_APP_TOKEN=fixture\nSLACK_ALLOWED_USERS=U123456\n"
        "SIGNAL_HTTP_URL=http://127.0.0.1:8080\nSIGNAL_ACCOUNT=+15555550100\n"
        "SIGNAL_ALLOWED_USERS=+15555550101\n"
    )
    targets = {
        Platform.DISCORD: ("123456789012345678", "223456789012345678"),
        Platform.SLACK: ("U123456", "D123456"),
        Platform.SIGNAL: ("+15555550101", "+15555550101"),
        Platform.WHATSAPP: ("", "15555550102@s.whatsapp.net"),
    }
    adapters = {}
    for platform, (_, chat_id) in targets.items():
        sent = SendResult(success=True, message_id="123456789012345679")
        if platform == Platform.SIGNAL:
            sent = SendResult(success=True, raw_response={"timestamp": 1234567890000})
        adapter = adapters[platform] = SimpleNamespace(
            is_connected=True, send=AsyncMock(return_value=sent),
            oma_notification_dm=AsyncMock(return_value=chat_id),
        )
        if platform in {Platform.SLACK, Platform.DISCORD}:
            adapter.send_oma_alert = AsyncMock(return_value=sent)
        if platform == Platform.SLACK:
            adapter.oma_notification_scope = lambda _chat: "T123456"
    runner = SimpleNamespace(
        config=GatewayConfig(platforms={platform: PlatformConfig(enabled=True) for platform in adapters}),
        adapters=adapters,
        _thread_metadata_for_target=lambda *_args, **_kwargs: None,
    )
    discord = adapters[Platform.DISCORD]
    discord.send_oma_alert.side_effect = [
        SendResult(success=False),
        SendResult(success=True, message_id="123456789012345679"),
        SendResult(success=True, message_id="123456789012345680"),
    ]
    await OmaNotifications(home).tick(runner)
    assert [call.args[1].kind for call in discord.send_oma_alert.await_args_list] == ["approval", "blocker"]

    service = OmaNotifications(home)
    await service.tick(runner)
    for platform, (user_id, chat_id) in targets.items():
        adapter = adapters[platform]
        if platform != Platform.SIGNAL:
            assert adapter.oma_notification_dm.await_args_list[0].args == (user_id,)
        alerts = [(call.args[0], call.args[1]) for call in adapter.send.await_args_list]
        assert all(destination == chat_id for destination, _ in alerts)
        if platform == Platform.DISCORD:
            assert len(alerts) == 1 and "Choose the correct account." in alerts[0][1]
            _, blocker_card, publication_card = adapter.send_oma_alert.await_args_list
            assert publication_card.args[0] == blocker_card.args[0] == chat_id
            assert [button.label for button in publication_card.args[1].buttons] == ["Approve and queue"]
            assert publication_card.kwargs["metadata"]["oma_discord_dm_approval"] is True
            assert [button.label for button in blocker_card.args[1].buttons] == ["Comment", "Unblock"]
            assert blocker_card.kwargs["metadata"]["oma_personal_alert"] is True
        elif platform == Platform.SLACK:
            assert len(alerts) == 2
            assert DRAFT["content"]["text"] in alerts[0][1]
            assert "Choose the correct account." in alerts[1][1]
            assert [call.args[1].kind for call in adapter.send_oma_alert.await_args_list] == ["approval", "blocker"]
            assert adapter.send_oma_alert.await_args.kwargs["metadata"]["scope_id"] == "T123456"
        else:
            assert DRAFT["content"]["text"] in alerts[0][1]
            assert "A publication needs approval" in alerts[1][1]
            assert "Choose the correct account." in alerts[2][1]
            assert "send: approve " in alerts[1][1] and "send: comment " in alerts[3][1]
        if platform == Platform.WHATSAPP:
            assert all(call.kwargs["metadata"]["oma_whatsapp_self_chat"] is True
                       for call in adapter.send.await_args_list)
        adapter.send.reset_mock()
    await service.tick(runner)
    for adapter in adapters.values():
        adapter.send.assert_not_awaited()
    assert discord.send_oma_alert.await_count == 3


@pytest.mark.asyncio
@pytest.mark.parametrize("platform", [Platform.SLACK, Platform.SIGNAL, Platform.WHATSAPP])
async def test_automatic_personal_alerts_accept_approval_comments_and_console_answers(workspace, bundle, monkeypatch, platform):
    from gateway import oma_alert_actions
    from gateway.authz_mixin import _principal_matches_allowlist
    from gateway.platforms import api_server_authority_runs

    home, source, task = workspace
    config = source / "campaigns" / "demo" / "config.yaml"
    atomic_config_write(config, {**read_mapping(config), "model": "provider/test-model"})
    assert bundle[2](["install", "demo"]) == 0
    (home / ".env").write_text(
        "SLACK_BOT_TOKEN=fixture\nSLACK_APP_TOKEN=fixture\nSLACK_ALLOWED_USERS=U123456\n"
        "SIGNAL_HTTP_URL=http://127.0.0.1:8080\nSIGNAL_ACCOUNT=+15555550100\n"
        "SIGNAL_ALLOWED_USERS=AAAAAAAA-0000-0000-0000-000000000001\n"
    )
    slack = platform == Platform.SLACK
    signal = platform == Platform.SIGNAL
    signal_id = "aaaaaaaa-0000-0000-0000-000000000001"
    wa_id = "15555550100@s.whatsapp.net"
    chat = "D123456" if slack else signal_id if signal else wa_id
    user = "U123456" if slack else chat
    scope = "T123456" if slack else ""
    ids = iter(range(1234567890001, 1234567890020))

    async def send(_chat_id, _content, *, metadata):
        assert metadata["oma_personal_alert"] is True
        msg_id = next(ids)
        if signal:
            return SendResult(success=True, raw_response={"timestamp": msg_id})
        return SendResult(success=True, message_id=str(msg_id))

    class NativeAdapter(SimpleNamespace):
        pass

    adapter = NativeAdapter(
        platform=platform, is_connected=True, send=send, oma_notification_dm=AsyncMock(return_value=chat),
    )
    if slack:
        adapter.oma_notification_scope = lambda _chat: scope
        adapter.send_oma_alert = send
    runner = SimpleNamespace(
        config=GatewayConfig(multiplex_profiles=False), adapters={platform: adapter, Platform.API_SERVER: object()},
        _owning_profile=lambda *_args: (True, "default"),
        _thread_metadata_for_target=lambda *_args, **_kwargs: None,
    )
    monkeypatch.setattr(oma_alert_actions, "_RUNNER", runner)
    pending = list(CONSOLE_PROMPTS)
    monkeypatch.setattr(api_server_authority_runs, "console_attention_details", lambda _runner: tuple(pending))
    respond = AsyncMock(return_value={"status": "resolved"})
    monkeypatch.setattr(api_server_authority_runs, "respond_run", respond)
    await OmaNotifications(home).tick(runner)
    records = {record["kind"]: (code, record["personal_deliveries"][platform.value][3])
               for code, record in oma_alert_actions._load(home).items()}
    assert set(records) == {"approval", "blocker", "console_input", "tool_approval"}

    def incoming(text, kind, *, wrong_chat=False):
        # Signal may surface a phone sender even when the Console saved their UUID.
        # WhatsApp may expose the LID while the bridge proves the same account's phone JID.
        sender = "+15555550100" if signal else user if slack else "12345678"
        origin = SessionSource(
            platform, "+15555550100" if signal else chat if slack else "12345678@lid",
            chat_type="group" if wrong_chat else "dm", user_id=sender, user_name="Ana",
            user_id_alt=signal_id if signal else None if slack else wa_id, scope_id=scope or None,
        )
        assert canonical_identity(origin, runner=runner, adapter=adapter, primary_home=home)
        if signal and not wrong_chat:
            assert _principal_matches_allowlist(origin, sender, {signal_id.upper()})
        elif not (signal or slack or wrong_chat):
            assert _principal_matches_allowlist(origin, sender, {"15555550100"})
        return MessageEvent(text=text, source=origin, reply_to_message_id=records[kind][1],
                            metadata={"whatsapp_self_chat": wa_id} if not (signal or slack) else {})

    code, message_id = records["approval"]
    denied = await act_on_personal_alert(platform.value, chat, "another-user", message_id, "Other", "approve", code, scope_id=scope)
    assert not denied.ok
    atomic_config_replace(home / "config.yaml", {"platforms": {platform.value: {"enabled": False}}})
    denied = await act_on_personal_alert(platform.value, chat, user, message_id, "Ana", "approve", code, scope_id=scope)
    assert not denied.ok
    atomic_config_replace(home / "config.yaml", {})
    refused = await intercept(incoming("approve", "approval", wrong_chat=True))
    assert refused is None or "could not verify" in refused
    if slack:
        denied = await act_on_personal_alert(platform.value, chat, user, message_id, "Ana", "approve", code, scope_id="T654321")
        assert not denied.ok
        result = await act_on_personal_alert(platform.value, chat, user, message_id, "Ana", "approve", code, scope_id=scope)
        assert result.ok
    else:
        assert "Approved by Ana" in await intercept(incoming("approve", "approval"))
    assert read_attention(home, "approval") == ([], False)

    comment = incoming("restart gateway", "blocker")
    coerce_plaintext_gateway_command(comment)
    assert comment.text == "/restart"
    assert "Comment added" in await intercept(comment)
    with connect_closing(board="default") as conn:
        assert [comment.body for comment in kanban_db.list_comments(conn, task)] == ["restart gateway"]
    assert await intercept(incoming("/stop", "console_input")) is None
    assert "Answer sent" in await intercept(incoming("/campaign/assets", "console_input"))
    assert respond.await_args.args[2] == {
        "request_id": "prompt-1", "execution_generation": 1, "answer": "/campaign/assets",
    }
    pending.pop(0)
    # A late answer gets how the question was answered, and is not sent again.
    assert await intercept(incoming("Commuters", "console_input")) == "✅ Answered: /campaign/assets"
    assert respond.await_count == 1
    assert "Approved once" in await intercept(incoming("approve", "tool_approval"))
    assert respond.await_args.args[2] == {"request_id": "prompt-2", "execution_generation": 1, "choice": "once"}
    assert await intercept(incoming("deny", "tool_approval")) == "✅ Approved once."
    assert respond.await_count == 2

    if slack:
        # A manual destination in the same DM still accepts replies to its own alert.
        atomic_config_replace(home / "config.yaml", {"gateway": {"oma_notifications": {"destinations": [
            {"platform": "slack", "chat_id": chat, "user_id": user, "allow_actions": True},
        ]}}})
        old_reply = incoming("Use the existing account.", "blocker")
        assert "no longer set up" in await intercept(old_reply)
        (item,) = read_attention(home, "blocker")[0]
        new_message_id = "1234567890099"
        oma_alert_actions.remember_alert(home, "blocker", item, platform.value, chat, new_message_id)
        new_reply = incoming("Use the existing account.", "blocker")
        new_reply.reply_to_message_id = new_message_id
        assert "Comment added" in await intercept(new_reply)
        atomic_config_replace(home / "config.yaml", {})

    if slack:
        code, message_id = records["blocker"]
        result = await act_on_personal_alert(platform.value, chat, user, message_id, "Ana", "unblock", code, scope_id=scope)
        assert result.ok and result.final
    elif signal:
        assert "Unblocked by Ana" in await intercept(incoming("unblock", "blocker"))
    else:
        event = incoming(f"unblock {records['blocker'][0]}", "blocker")
        event.reply_to_message_id = None
        assert "Unblocked by Ana" in await intercept(event)
    assert read_attention(home, "blocker") == ([], False)


@pytest.mark.asyncio
async def test_discord_upgrades_pending_alerts_and_binds_actions_to_the_dm_message(workspace, bundle, monkeypatch):
    from gateway import oma_alert_actions
    from gateway.platforms import api_server_authority_runs

    home, source, task = workspace
    config = source / "campaigns" / "demo" / "config.yaml"
    atomic_config_write(config, {**read_mapping(config), "model": "provider/test-model"})
    assert bundle[2](["install", "demo"]) == 0
    user_id, chat_id, message_id = "123456789012345678", "223456789012345678", "323456789012345678"
    env = home / ".env"
    saved = f"DISCORD_BOT_TOKEN=fixture\nDISCORD_ALLOWED_USERS={user_id}\n"
    env.write_text(saved)
    sent_ids = {
        kind: str(int(message_id) + index)
        for index, kind in enumerate(("approval", "blocker", "console_input", "tool_approval"))
    }
    class NativeDiscord(SimpleNamespace):
        pass

    adapter = NativeDiscord(
        platform=Platform.DISCORD,
        is_connected=True,
        oma_notification_dm=AsyncMock(return_value=chat_id),
        send=AsyncMock(return_value=SendResult(success=True)),
        send_oma_alert=AsyncMock(side_effect=lambda _chat, alert, **_: SendResult(
            success=True, message_id=sent_ids[alert.kind],
        )),
    )
    runner = SimpleNamespace(
        config=GatewayConfig(multiplex_profiles=False), adapters={Platform.DISCORD: adapter, Platform.API_SERVER: object()},
        _owning_profile=lambda *_args: (True, "default"),
        _thread_metadata_for_target=lambda *_args, **_kwargs: None,
    )
    monkeypatch.setattr(oma_alert_actions, "_RUNNER", runner)
    monkeypatch.setattr(api_server_authority_runs, "console_attention_details", lambda _runner: tuple(CONSOLE_PROMPTS))
    respond = AsyncMock(return_value={"status": "resolved"})
    monkeypatch.setattr(api_server_authority_runs, "respond_run", respond)

    old_destination = Destination("discord", chat_id)
    item = read_attention(home, "approval")[0][0]
    blocker = read_attention(home, "blocker")[0][0]
    (source / "attention-receipts.json").write_text(json.dumps([
        old_destination.receipt("approval", item), old_destination.receipt("blocker", blocker),
    ]))
    await OmaNotifications(home).tick(runner)
    await OmaNotifications(home).tick(runner)
    cards = {call.args[1].kind: call.args[1] for call in adapter.send_oma_alert.await_args_list}
    assert set(cards) == set(sent_ids)
    assert adapter.send_oma_alert.await_count == len(sent_ids)
    assert [button.label for button in cards["blocker"].buttons] == ["Comment", "Unblock"]
    assert "preceding message" in cards["blocker"].button_text
    assert "Choose the correct account." in adapter.send.await_args.args[1]
    code = item_code("approval", item)

    for chat, user, message in ((user_id, user_id, message_id), (chat_id, chat_id, message_id), (chat_id, user_id, chat_id)):
        denied = await approve_discord_dm(chat, user, message, "Other", code)
        assert not denied.ok and not denied.final

    env.write_text(saved.replace(user_id, chat_id))
    assert not (await approve_discord_dm(chat_id, user_id, message_id, "Ana", code)).ok
    env.write_text(saved)
    atomic_config_replace(home / "config.yaml", {"platforms": {"discord": {"enabled": False}}})
    assert not (await approve_discord_dm(chat_id, user_id, message_id, "Ana", code)).ok
    atomic_config_replace(home / "config.yaml", {})
    adapter.is_connected = False
    assert not (await approve_discord_dm(chat_id, user_id, message_id, "Ana", code)).ok
    adapter.is_connected = True
    assert read_attention(home, "approval")[0] == [item]

    approved = await approve_discord_dm(chat_id, user_id, message_id, "Ana", code)
    assert approved.ok and approved.final
    assert not (await approve_discord_dm(chat_id, user_id, message_id, "Ana", code)).ok
    with connect_campaign_data(source / "campaigns" / "demo") as conn:
        row = conn.execute("SELECT status, approved_by FROM publications WHERE id = ?", (PUBLICATION,)).fetchone()
    assert tuple(row) == ("approved", "Ana (discord)")

    blocker_code = cards["blocker"].code
    wrong_message = await act_on_personal_alert(
        "discord", chat_id, user_id, message_id, "Ana", "unblock", blocker_code,
    )
    assert not wrong_message.ok and not wrong_message.final
    invalid_recipient = await act_on_personal_alert(
        "discord", chat_id, chat_id, sent_ids["blocker"], "Other", "comment", blocker_code, "Wrong user.",
    )
    assert not invalid_recipient.ok
    comment = await act_on_personal_alert(
        "discord", chat_id, user_id, sent_ids["blocker"], "Ana", "comment", blocker_code, "Use the brand account.",
    )
    assert comment.ok and not comment.final
    origin = SessionSource(Platform.DISCORD, chat_id, chat_type="dm", user_id=user_id, user_name="Ana")
    assert canonical_identity(origin, runner=runner, adapter=adapter, primary_home=home)
    reply = MessageEvent(text="Access granted.", source=origin, reply_to_message_id=sent_ids["blocker"])
    assert "Comment added" in await intercept(reply)
    with connect_closing(board="default") as conn:
        assert [comment.body for comment in kanban_db.list_comments(conn, task)] == [
            "Use the brand account.", "Access granted.",
        ]
        assert kanban_db.get_task(conn, task).status == "blocked"
    resumed = await act_on_personal_alert(
        "discord", chat_id, user_id, sent_ids["blocker"], "Ana", "unblock", blocker_code,
    )
    assert resumed.ok and resumed.final
    assert read_attention(home, "blocker") == ([], False)

    answer = await act_on_personal_alert(
        "discord", chat_id, user_id, sent_ids["console_input"], "Ana", "comment", cards["console_input"].code, "Nurses",
    )
    assert answer.ok and answer.final
    assert respond.await_args.args[2] == {"request_id": "prompt-1", "execution_generation": 1, "answer": "Nurses"}
    command = await act_on_personal_alert(
        "discord", chat_id, user_id, sent_ids["tool_approval"], "Ana", "deny", cards["tool_approval"].code,
    )
    assert command.ok and command.final
    assert respond.await_args.args[2] == {"request_id": "prompt-2", "execution_generation": 1, "choice": "deny"}


@pytest.mark.asyncio
async def test_automatic_alerts_keep_explicit_destinations_and_skip_unavailable_or_ambiguous_channels(workspace):
    home, _, _ = workspace
    (home / ".env").write_text(
        "DISCORD_BOT_TOKEN=fixture\nDISCORD_ALLOWED_USERS=123456789012345678\n"
        "SLACK_BOT_TOKEN=fixture\nSLACK_APP_TOKEN=fixture\nSLACK_ALLOWED_USERS=U123456,U234567\n"
    )
    atomic_config_replace(home / "config.yaml", {"gateway": {"oma_notifications": {
        "destinations": [{"platform": "discord", "chat_id": "223456789012345678"}],
    }}})
    discord, slack, whatsapp = [
        SimpleNamespace(is_connected=True, send=AsyncMock(return_value=SendResult(success=True)),
                        oma_notification_dm=AsyncMock())
        for _ in range(3)
    ]
    whatsapp.is_connected = False
    runner = SimpleNamespace(
        config=GatewayConfig(),
        adapters={Platform.DISCORD: discord, Platform.SLACK: slack, Platform.WHATSAPP: whatsapp},
        _thread_metadata_for_target=lambda *_args, **_kwargs: None,
    )
    await OmaNotifications(home).tick(runner)
    assert [call.args[0] for call in discord.send.await_args_list] == ["223456789012345678"] * 2
    for adapter in (discord, slack, whatsapp):
        adapter.oma_notification_dm.assert_not_awaited()
    slack.send.assert_not_awaited()
    whatsapp.send.assert_not_awaited()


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

    with connect_closing(board="default") as conn:
        assert kanban_db.block_task(conn, task, kind="capability", reason="Grant access to the account.")
    stale = await act("telegram", "-100123456789", "Ana", "unblock", blocker)
    assert not stale.ok and stale.final and "newer blocker" in stale.message
    assert read_attention(home, "blocker")[0][0].reason == "Grant access to the account."

    approved = await act("telegram", "-100123456789", "Ana", "approve", approval, thread_id="22")
    assert approved.ok and approved.final and approved.message.startswith("✅ Approved by Ana (telegram).")
    with connect_campaign_data(source / "campaigns" / "demo") as conn:
        row = conn.execute("SELECT status, approved_by FROM publications WHERE id = ?", (PUBLICATION,)).fetchone()
    assert tuple(row) == ("approved", "Ana (telegram)")
    assert read_attention(home, "approval") == ([], False)


@pytest.mark.asyncio
async def test_configured_google_chat_blocker_uses_the_printed_actions(workspace):
    home, _, task = workspace
    platform = Platform("google_chat")
    chat_id = "spaces/oma-test"
    atomic_config_replace(home / "config.yaml", {"gateway": {"oma_notifications": {
        "destinations": [{"platform": "google_chat", "chat_id": chat_id}],
    }}})
    send = AsyncMock(return_value=SendResult(success=True))
    runner = SimpleNamespace(
        config=GatewayConfig(platforms={platform: PlatformConfig(enabled=True)}),
        adapters={platform: SimpleNamespace(send=send)},
        _thread_metadata_for_target=lambda *_args, **_kwargs: None,
    )
    await OmaNotifications(home).tick(runner)
    code = item_code("blocker", read_attention(home, "blocker")[0][0])
    alert = next(call.args[1] for call in send.await_args_list if f"unblock {code}" in call.args[1])
    assert f"comment {code} <your note>" in alert
    source = SessionSource(platform, chat_id, chat_type="dm", user_id="users/oma-test", user_name="Ana")
    assert "Comment added" in await intercept(MessageEvent(text=f"comment {code} Check the brand account.", source=source))
    assert "Unblocked" in await intercept(MessageEvent(text=f"unblock {code}", source=source))
    with connect_closing(board="default") as conn:
        assert [comment.body for comment in kanban_db.list_comments(conn, task)] == ["Check the brand account."]
    assert read_attention(home, "blocker") == ([], False)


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


def test_a_launch_alert_carries_only_the_launch_page():
    from gateway.oma_alert_actions import build_alert

    item = AttentionItem(("demo", "a" * 32, 1), "Demo · Demo is live on Product Hunt", "/approvals/demo/x",
                         "https://www.producthunt.com/posts/demo")
    alert = build_alert("launch", item, "https://console.example")
    assert alert.buttons == () and not alert.reply_hint and not alert.typed_hint
    assert "https://www.producthunt.com/posts/demo" in alert.text and "Product Hunt" in alert.text


def test_malformed_managed_config_turns_alerts_off_instead_of_stopping_delivery(workspace, tmp_path, monkeypatch):
    """ruamel reads the managed config, so its parse error must disable alerts, not escape the tick loop."""
    home, _, _ = workspace
    configure(home)
    assert OmaNotifications(home).settings().enabled is True
    managed = tmp_path / "managed"
    managed.mkdir()
    (managed / "config.yaml").write_text("gateway: [unclosed\n", encoding="utf-8")
    monkeypatch.setenv("HERMES_MANAGED_DIR", str(managed))
    assert OmaNotifications(home).settings().enabled is False


def _console_alert_runner(**telegram):
    ids = iter(range(1, 100))
    send = AsyncMock(side_effect=lambda *a, **kw: SendResult(success=True, message_id=f"m{next(ids)}"))
    runner = SimpleNamespace(
        config=GatewayConfig(platforms={Platform.TELEGRAM: PlatformConfig(enabled=True)}),
        adapters={Platform.TELEGRAM: SimpleNamespace(send=send, **telegram), Platform.API_SERVER: SimpleNamespace()},
        _thread_metadata_for_target=lambda platform, chat, thread, **kw: {"thread_id": thread} if thread else None,
    )
    return runner, send


@pytest.mark.asyncio
async def test_an_answered_console_prompt_closes_its_alert_in_every_chat(workspace, monkeypatch):
    from gateway import oma_alert_actions
    from gateway.oma_alert_actions import _code, comment_prompt, console_prompt_answered
    from gateway.platforms import api_server_authority_runs
    from persistence import AuthorityRefusal

    home, _, _ = workspace
    _attention_sources(home, monkeypatch, CONSOLE_PROMPTS)
    configure(home)
    close = AsyncMock()
    runner, send = _console_alert_runner(close_oma_alert=close)
    await OmaNotifications(home).tick(runner)
    oma_alert_actions.bind_runner(runner)
    sent = {call.args[0] + call.args[1].split("\n")[0]: f"m{index}" for index, call in enumerate(send.await_args_list, 1)}
    group, question, request = "-100123456789", "💬 An OMA Console chat needs your input", "🔔 An OMA Console action needs approval"

    # Answered in the Console: each chat's copy shows the answer in place of its buttons, once.
    await console_prompt_answered("run-1", "prompt-1", 1, "clarify", "Nurses")
    assert sorted(call.args[:2] for call in close.await_args_list) == sorted(
        [(USER, sent[USER + question]), (group, sent[group + question])])
    text, outcome = close.await_args.args[2:]
    assert text.startswith(question) and "Which audience should the post target?" in text
    assert "Reply to this message" not in text and outcome == "✅ Answered: Nurses"
    await console_prompt_answered("run-1", "prompt-1", 1, "clarify", "Commuters")
    assert close.await_count == 2

    # A late reply or tap gets how it was answered, and nothing more reaches the Console.
    respond = AsyncMock(return_value={"status": "resolved"})
    monkeypatch.setattr(api_server_authority_runs, "respond_run", respond)
    assert await intercept(chat_event("1", reply_to=sent[group + question])) == "✅ Answered: Nurses"
    tapped = await comment_prompt("telegram", group, _code("console_input", ("run-1", "prompt-1", 1)), thread_id="22")
    assert not tapped.ok and tapped.final and tapped.message == "✅ Answered: Nurses"
    respond.assert_not_awaited()

    # A request that ended without an answer says so plainly; an approval shows its choice.
    respond.side_effect = AuthorityRefusal("approval_not_pending")
    assert await intercept(chat_event("deny", reply_to=sent[group + request])) == (
        "This request is closed. Open OMA to see its chat.")
    await console_prompt_answered("run-2", "prompt-2", 1, "approval", "session")
    assert close.await_args.args[3] == "✅ Approved for this chat."


@pytest.mark.asyncio
async def test_alerts_and_their_answers_reach_the_private_chat_history(workspace, monkeypatch):
    import time

    from gateway import oma_alert_actions, oma_chat_notes
    from gateway.oma_alert_actions import note_tap
    from gateway.platforms import api_server_authority_runs
    from gateway.run import GatewayRunner

    home, _, _ = workspace
    _attention_sources(home, monkeypatch, CONSOLE_PROMPTS)
    configure(home)
    runner, send = _console_alert_runner()
    await OmaNotifications(home).tick(runner)
    oma_alert_actions.bind_runner(runner)
    monkeypatch.setattr(api_server_authority_runs, "respond_run", AsyncMock(return_value={"status": "resolved"}))
    private = [(index, call.args[1]) for index, call in enumerate(send.await_args_list, 1) if call.args[0] == USER]
    question = next(index for index, text in private if text.startswith("💬"))

    # The private chat answers the question; the inbound path keeps the reply and its answer.
    gateway = object.__new__(GatewayRunner)
    gateway.config = GatewayConfig(multiplex_profiles=False)
    reply = event_for(gateway, home, "2")
    reply.reply_to_message_id = f"m{question}"
    received = time.time()
    answer = await intercept(reply)
    assert answer == f"💬 Answer sent by {USER} (telegram)."
    said = '[Replying to your previous message: "Which audience should the post target?"]\n\n2'
    await oma_chat_notes.note_exchange(reply.source, said, answer, at=received)

    # The next turn writes it all into the chat's session, in the order the person saw it.
    store = SimpleNamespace(append_to_transcript=AsyncMock())
    await oma_chat_notes.write(SimpleNamespace(async_session_store=store), reply.source, "session-1")
    calls = store.append_to_transcript.await_args_list
    assert {call.args[0] for call in calls} == {"session-1"}
    rows = [(call.args[1]["role"], call.args[1]["content"]) for call in calls]
    assert len(rows) == len(private) + 3
    for (role, content), (_, sent_text) in zip(rows, private):
        assert role == "assistant" and sent_text.startswith(content)  # the alert, without its reply hint
    assert rows[len(private):] == [("user", said), ("assistant", "✅ Answered: Nurses"), ("assistant", answer)]

    # Written once; a group chat's alerts never enter a private history.
    store.append_to_transcript.reset_mock()
    await oma_chat_notes.write(SimpleNamespace(async_session_store=store), reply.source, "session-1")
    store.append_to_transcript.assert_not_awaited()
    assert oma_chat_notes.take(home, "telegram", "-100123456789") == []

    # A button tap in the private chat is kept with what it did.
    await note_tap("telegram", USER, "allow", "✅ Approved once by Ana (telegram).", at=time.time())
    assert [(note["role"], note["content"]) for note in oma_chat_notes.take(home, "telegram", USER)] == [
        ("user", '[Tapped "Approve once" on the alert above]'), ("assistant", "✅ Approved once by Ana (telegram).")]


def test_chat_notes_keep_the_newest_messages_of_the_last_week(workspace):
    import time

    from gateway import oma_chat_notes

    home, _, _ = workspace
    now = time.time()
    oma_chat_notes.add(home, "telegram", USER, "assistant", "a week old", at=now - 8 * 24 * 3600)
    for index in range(45):
        oma_chat_notes.add(home, "telegram", USER, "assistant", f"alert {index}", at=now - 45 + index)
    oma_chat_notes.add(home, "telegram", USER, "system", "not a chat message")
    notes = oma_chat_notes.take(home, "telegram", USER)
    assert [note["content"] for note in notes] == [f"alert {index}" for index in range(5, 45)]
    assert oma_chat_notes.take(home, "telegram", USER) == []
