"""Composio connection answers are reused between checks, and asked again when stale or on request."""

import pytest

from hermes_cli.oma_workspace import composio_status
from hermes_cli.oma_workspace.custom_mcp import MCPCheckError

URL = "https://connect.composio.dev/mcp"
KEY = {"x-api-key": "ak_fixture"}


@pytest.fixture
def composio(monkeypatch):
    """Counts Composio lookups; ``reported`` is what Composio says, ``now`` the clock."""
    state = {"probes": [], "reported": {"github": True}, "now": 1000.0, "fail": False}

    def check(_url, _headers, toolkits, *, names):
        state["probes"].append(toolkits)
        if state["fail"]:
            raise MCPCheckError("Composio is unavailable.")
        return {slug: state["reported"][slug] for slug in toolkits if slug in state["reported"]}

    monkeypatch.setattr(composio_status, "_ANSWERS", {})
    monkeypatch.setattr(composio_status, "toolkit_connections", check)
    monkeypatch.setattr(composio_status, "monotonic", lambda: state["now"])
    return state


def test_a_repeat_check_reuses_the_answer_until_asked_fresh(composio):
    assert composio_status.lookup(URL, KEY, ["github", "gmail"]) == ({"github": True, "gmail": False}, None)
    assert composio_status.lookup(URL, KEY, ["github"]) == ({"github": True}, None)
    assert composio_status.lookup(URL, KEY, ["gmail", "github"]) == ({"gmail": False, "github": True}, None)
    assert len(composio["probes"]) == 1

    composio["reported"]["gmail"] = True
    assert composio_status.lookup(URL, KEY, ["gmail"], fresh=True) == ({"gmail": True}, None)
    assert len(composio["probes"]) == 2
    # A toolkit no check has asked about yet is asked about.
    composio_status.lookup(URL, KEY, ["slack"])
    assert composio["probes"][-1] == ["slack"]


def test_an_unconnected_answer_goes_stale_sooner_than_a_connected_one(composio):
    composio_status.lookup(URL, KEY, ["github", "gmail"])
    composio["now"] += composio_status.UNCONNECTED_TTL + 1
    assert composio_status.lookup(URL, KEY, ["github"]) == ({"github": True}, None)
    assert len(composio["probes"]) == 1
    composio["reported"]["gmail"] = True
    assert composio_status.lookup(URL, KEY, ["gmail"]) == ({"gmail": True}, None), "signing in shows within a minute"
    composio["now"] += composio_status.CONNECTED_TTL + 1
    composio["reported"]["github"] = False
    assert composio_status.lookup(URL, KEY, ["github"]) == ({"github": False}, None)
    assert len(composio["probes"]) == 3


def test_answers_belong_to_one_router_and_key(composio):
    composio_status.lookup(URL, KEY, ["github"])
    composio_status.lookup(URL, {"x-api-key": "ak_other"}, ["github"])
    composio_status.lookup("https://other.composio.dev/mcp", KEY, ["github"])
    assert len(composio["probes"]) == 3


def test_a_failed_check_is_not_remembered(composio):
    composio["fail"] = True
    assert composio_status.lookup(URL, KEY, ["github"]) == ({}, "Composio is unavailable.")
    composio["fail"] = False
    assert composio_status.lookup(URL, KEY, ["github"]) == ({"github": True}, None)
    assert len(composio["probes"]) == 2


def test_while_another_check_runs_an_older_answer_beats_an_error(composio, monkeypatch):
    class Busy:
        def acquire(self, timeout):
            return False

    composio_status.lookup(URL, KEY, ["github"])
    composio["now"] += composio_status.CONNECTED_TTL + 1
    monkeypatch.setattr(composio_status, "_PROBE", Busy())
    assert composio_status.lookup(URL, KEY, ["github"], fresh=True) == ({"github": True}, None)
    _, busy = composio_status.lookup(URL, KEY, ["gmail"])
    assert busy and busy.startswith("Another Composio connection check is running")
    assert composio_status.lookup(URL, KEY, []) == ({}, None)
