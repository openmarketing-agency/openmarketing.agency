"""Which chat channels show reply buttons and send draft pictures, as their registrations declare them.

The flags decide the chat prompt's notes (agent/system_prompt.py), so a channel that loses one stops being told
to offer buttons or to link drafts, and one that gains one by mistake is told about controls it can't show.
"""

from types import SimpleNamespace

import pytest

from gateway.platform_registry import platform_registry, reply_capabilities
from hermes_cli.plugins import discover_plugins

PICTURES = {"bluebubbles", "buzz", "discord", "feishu", "google_chat", "line", "matrix", "mattermost", "photon",
            "qqbot", "signal", "simplex", "slack", "teams", "telegram", "weixin", "whatsapp", "whatsapp_cloud"}
BUTTONS = {"discord", "feishu", "google_chat", "line", "qqbot", "slack", "teams", "telegram", "whatsapp_cloud"}


@pytest.fixture(scope="module")
def entries():
    discover_plugins()
    return {entry.name: entry for entry in platform_registry.plugin_entries()}


def test_channels_declare_what_they_show(entries):
    assert {name for name, entry in entries.items() if entry.draft_pictures} == PICTURES
    assert {name for name, entry in entries.items() if entry.reply_buttons} == BUTTONS


def test_capabilities_follow_the_adapter_class():
    class Plain:
        pass

    class Rich:
        sends_draft_pictures = True

        def attach_reply_buttons(self, chat_id, result, labels):
            return None

    assert reply_capabilities(Plain) == {"reply_buttons": False, "draft_pictures": False}
    assert reply_capabilities(Rich) == {"reply_buttons": True, "draft_pictures": True}
    assert reply_capabilities(SimpleNamespace) == {"reply_buttons": False, "draft_pictures": False}
