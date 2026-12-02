"""Publisher task bodies hand off the exact revision through the runtime launcher."""

import re

import pytest

from hermes_cli.oma_campaigns.publications import _task_body


@pytest.mark.parametrize(("managed", "expected"), [
    (None, ["claim pub-example 3", "finish pub-example 3"]),
    ("wordpress", ["deliver pub-example 3", "show pub-example"]),
    ("ghost", ["deliver pub-example 3", "show pub-example"]),
])
def test_publisher_task_uses_runtime_launcher(managed, expected):
    body = _task_body("pub-example", 3, managed=managed)
    commands = re.findall(r"`hermes --run-module hermes_cli\.oma_campaigns\.publications ([^`]+)`", body)
    assert commands == expected
    if not managed:
        assert "Pass JSON on stdin with `claim_token` from claim" in body
        assert "If claim refuses, do not publish" in body
