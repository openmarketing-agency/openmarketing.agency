import pytest

from gateway.config import Platform
from gateway.platforms.event import MessageType
from gateway.relay.ws_transport import _event_from_wire


def _wire(text: str, *, platform: str = "slack", message_type: str = "command") -> dict:
    return {
        "text": text,
        "message_type": message_type,
        "source": {
            "platform": platform,
            "chat_id": "D123",
            "chat_type": "dm",
            "user_id": "U123",
        },
    }


@pytest.mark.parametrize(
    ("wire_text", "expected"),
    [
        ("/hermes sethome", "/sethome"),
        ("/hermes\tsethome", "/sethome"),
        (
            "/hermes model gpt-5.6 --provider openai",
            "/model gpt-5.6 --provider openai",
        ),
        ("/hermes", "/help"),
    ],
)
def test_slack_relay_parent_becomes_gateway_command(wire_text: str, expected: str):
    event = _event_from_wire(_wire(wire_text))

    assert event.text == expected
    assert event.message_type == MessageType.COMMAND
    assert event.source.platform == Platform.SLACK
    assert event.source.delivered_via_upstream_relay is True

@pytest.mark.parametrize(
    ("typed", "expected", "expected_type"),
    [
        ("!sethome", "/sethome", MessageType.COMMAND),
        ("!discard", "/discard", MessageType.COMMAND),
        ("  !queue  use  spaces  ", "/queue  use  spaces  ", MessageType.COMMAND),
        ("!unknown-channel-command", "!unknown-channel-command", MessageType.TEXT),
    ],
)
def test_slack_relay_typed_message_normalizes_known_commands(typed, expected, expected_type):
    event = _event_from_wire(_wire(typed, message_type="text"))

    assert event.text == expected
    assert event.message_type == expected_type
