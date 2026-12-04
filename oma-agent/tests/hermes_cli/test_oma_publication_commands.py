"""Publisher task bodies hand off the exact revision through the runtime launcher."""

import re

import pytest

from hermes_cli.oma_campaigns.publications import _task_body


def test_publisher_task_uses_runtime_launcher():
    body = _task_body("pub-example", 3)
    commands = re.findall(r"`hermes --run-module hermes_cli\.oma_campaigns\.publications ([^`]+)`", body)
    assert commands == ["claim pub-example 3", "finish pub-example 3", "retry pub-example 3"]
    assert "Pass JSON on stdin with `claim_token` from claim" in body
    assert "If claim refuses, do not publish" in body
    assert "marks the publication published" in body
