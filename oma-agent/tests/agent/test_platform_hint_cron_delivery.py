"""A cron agent's system prompt carries its delivery channel's hint.

Cron agents run as platform ``cron`` but the final response lands on the job's ``deliver``
channel. Without the destination hint the model never learns that MEDIA: tags become native
attachments there, and ``platform_hints.<channel>.append`` never reached scheduled jobs
(community report: Slack-delivered cron jobs stopped sending attachments).
"""

import types

import pytest

from agent.prompt_builder import PLATFORM_HINTS
from agent.system_prompt import platform_hint
from gateway import draft_pictures, reply_buttons
from gateway.platform_registry import platform_registry
from gateway.session_context import _VAR_MAP
from hermes_cli.plugins import discover_plugins

EXTRA = "Always attach the report as a .pdf."


def _agent(platform, overrides=None):
    return types.SimpleNamespace(platform=platform, _platform_hint_overrides=overrides or {})


@pytest.fixture
def deliver_to(monkeypatch):
    var = _VAR_MAP["HERMES_CRON_AUTO_DELIVER_PLATFORM"]
    token = var.set("slack")
    monkeypatch.delenv("HERMES_DESKTOP_TERMINAL", raising=False)
    discover_plugins()  # messaging hints ship on each plugin's PlatformEntry
    yield
    var.reset(token)


def test_cron_agent_gets_delivery_channel_hint_with_its_override(deliver_to):
    hint = platform_hint(_agent("cron", {"slack": {"append": EXTRA}}))
    assert hint.startswith(PLATFORM_HINTS["cron"])
    assert platform_registry.get("slack").platform_hint in hint
    assert EXTRA in hint
    # The cron hint's own override channel is untouched by the destination's.
    assert platform_hint(_agent("cron", {"cron": {"replace": "X"}})).startswith("X\n\n")


def test_delivery_target_only_applies_to_cron_agents(deliver_to):
    telegram = platform_registry.get("telegram")
    assert platform_hint(_agent("telegram")) == " ".join(
        [telegram.platform_hint, reply_buttons.PROMPT_NOTE, draft_pictures.PROMPT_NOTE])
    _VAR_MAP["HERMES_CRON_AUTO_DELIVER_PLATFORM"].set("")
    assert platform_hint(_agent("cron")) == PLATFORM_HINTS["cron"]


def test_reply_notes_stay_with_the_chat_not_its_cron_deliveries(deliver_to):
    """A delivered cron report shows a buttons line as plain text, so only the chat's own prompt has the notes."""
    _VAR_MAP["HERMES_CRON_AUTO_DELIVER_PLATFORM"].set("telegram")
    delivered = platform_hint(_agent("cron"))
    assert "Delivery destination (telegram): You are on Telegram." in delivered
    assert reply_buttons.PROMPT_NOTE not in delivered and draft_pictures.PROMPT_NOTE not in delivered
    assert reply_buttons.PROMPT_NOTE in platform_hint(_agent("telegram"))
