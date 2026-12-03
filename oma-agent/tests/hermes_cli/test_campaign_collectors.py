"""Collectors the analyst writes run without a model, reach out only through ctx.tool, and return the dashboard's rows."""

from pathlib import Path

import pytest

from hermes_cli.oma_campaigns import collectors, monitoring
from hermes_cli.oma_campaigns.analytics import list_analytics
from hermes_yaml import safe_dump

from tests.hermes_cli.test_campaign_monitoring import CONFIG, PLAN

GOOD = '''
from datetime import timedelta

def collect(ctx):
    day = ctx.now.date()
    return [{"source": "listmonk", "account": ctx.campaign_id, "metric": "open_rate", "unit": "ratio", "dimensions": {"issue": "3"},
             "period_start": (day - timedelta(days=1)).isoformat(), "period_end": day.isoformat(), "value": 0.42}]
'''


@pytest.fixture
def home(tmp_path: Path) -> Path:
    campaign = tmp_path / "oma/campaigns/news"
    campaign.mkdir(parents=True)
    (campaign / "config.yaml").write_text(safe_dump(CONFIG), encoding="utf-8")
    monitoring.save_plan(tmp_path, "news", PLAN, "abc")
    profile = tmp_path / "profiles/news__analyst"
    profile.mkdir(parents=True)
    (profile / "config.yaml").write_text(safe_dump({"mcp_servers": {}}), encoding="utf-8")
    return tmp_path


@pytest.mark.parametrize(("code", "problem"), [
    ("import os\ndef collect(ctx): return []", "Import `os`"),
    ("import subprocess\ndef collect(ctx): return []", "Import `subprocess`"),
    ("def collect(ctx): return open('/etc/passwd').read()", "`open`"),
    ("def collect(ctx): return ().__class__.__bases__", "Private attributes"),
    ("def collect(ctx): return eval('1')", "`eval`"),
    ("def other(ctx): return []", "def collect"),
    ("def collect(ctx) return []", "Line 1"),
])
def test_save_refuses_code_that_reaches_past_ctx_tool(home, code, problem):
    with pytest.raises(collectors.CollectorError, match=problem):
        collectors.save_collector(home, "news", "open-rate", code)


def test_rows_must_match_the_measure_and_schema():
    measure = PLAN["measures"][0]
    row = {"source": "listmonk", "account": "news", "metric": "open_rate", "unit": "ratio", "dimensions": {},
           "period_start": "2026-12-01", "period_end": "2026-12-02", "value": 0.5}
    assert collectors.validate_rows([row], measure, "news") == [row]
    for broken, problem in (({**row, "metric": "opens"}, "`metric` must be 'open_rate'"),
                            ({**row, "value": "0.5"}, "finite number"), ({**row, "value": True}, "finite number"),
                            ({**row, "period_end": "2026-12-01"}, "positive duration"),
                            ({**row, "account": "list-1"}, "`account` must be 'news'"),
                            ({key: value for key, value in row.items() if key != "unit"}, "exactly source")):
        with pytest.raises(collectors.CollectorError, match=problem):
            collectors.validate_rows([broken], measure, "news")


def test_only_tested_unchanged_code_runs_on_refresh(home):
    profile = home / "profiles/news__analyst"
    assert collectors.save_collector(home, "news", "open-rate", GOOD)["tested"] is False
    assert collectors.run_collectors(home, profile, "news") is None  # Saved but untested: nothing runs.

    passed = collectors.try_collector(home, profile, "news", "open-rate")
    assert passed["passed"] and passed["rows"][0]["value"] == 0.42
    assert list_analytics(home, "news")["observations"] == []  # A test saves no rows.

    result = collectors.run_collectors(home, profile, "news")
    assert result["results"][0] == {"measure": "open-rate", "saved": 1} and "open-rate" not in result["failed"]
    assert [row["value"] for row in list_analytics(home, "news")["observations"]] == [0.42]

    collectors.save_collector(home, "news", "open-rate", GOOD.replace("0.42", "0.9"))
    assert collectors.run_collectors(home, profile, "news") is None  # Changed code waits for a new test.


def test_a_planned_measure_without_a_passing_collector_is_reported(home):
    profile = home / "profiles/news__analyst"
    collectors.save_collector(home, "news", "open-rate", GOOD)
    collectors.try_collector(home, profile, "news", "open-rate")
    assert collectors.collector_status(home, "news")["missing"] == ["click-rate", "unsubscribes"]
    result = collectors.run_collectors(home, profile, "news")
    assert result["failed"] == ["click-rate", "unsubscribes"]
    assert [item["error"] for item in result["results"][1:]] == [collectors.MISSING] * 2


def test_a_failing_collector_reports_why(home):
    profile = home / "profiles/news__analyst"
    for code, problem in (("def collect(ctx):\n    return ctx.tool('listmonk', 'list_campaigns')", "No MCP route named 'listmonk'"),
                          ("def collect(ctx):\n    return {'rows': []}", "must return a list"),
                          ("def collect(ctx):\n    while True: pass", "didn't finish"),
                          ("import json\ndef collect(ctx):\n    return json.loads('{')", "JSONDecodeError")):
        collectors.save_collector(home, "news", "open-rate", code)
        if "while" in code:
            collectors.TIMEOUT, saved = 2, collectors.TIMEOUT
        try:
            result = collectors.try_collector(home, profile, "news", "open-rate")
        finally:
            if "while" in code:
                collectors.TIMEOUT = saved
        assert not result["passed"] and problem in result["error"]
    assert collectors.collector_status(home, "news")["collectors"][0]["tested"] is False


def test_analyst_cards_write_then_test(home):
    body, test = monitoring._task_body(PLAN, "news"), monitoring._test_body(PLAN, "news")
    assert "def collect(ctx):" in body and "analytics-collector-save news" in body and "`issues-sent`" not in body
    assert "analytics-collector-test news" in test and "analytics-collect news" in test
    assert "this campaign's own audience" in body and "`missing` list must be empty" in test


def test_sync_can_read_the_app_inventory_but_not_provision(home, monkeypatch, tmp_path_factory):
    """Without the inventory, sync drops API-app routes (Listmonk), so the analyst can't reach Listmonk."""
    from hashlib import sha256

    from hermes_cli.oma_workspace import server

    record = home / "oma/campaigns/news/config.yaml"
    record.write_text(safe_dump({**CONFIG, "lifecycle_state": "paused"}), encoding="utf-8")
    private = tmp_path_factory.mktemp("connector-private")
    private.chmod(0o700)
    for name, value in (("OMA_CONNECTOR_PRIVATE_DIR", str(private)), ("OMA_WORKSPACE_PORT", "18643"),
                        ("OMA_APP_MANAGER_URL", "http://127.0.0.1:8644"),
                        ("OMA_APP_MANAGER_INVENTORY_KEY_FILE", "/keys/inventory.key"),
                        ("OMA_APP_MANAGER_PROVISION_KEY_FILE", "/keys/provision.key")):
        monkeypatch.setenv(name, value)
    monkeypatch.setattr(server, "ensure_bundled_campaign_routing", lambda *args, **kwargs: True)
    seen = {}

    class Stop(Exception):
        pass

    def run(root, command, env, **kwargs):
        seen.update(env)
        raise Stop

    monkeypatch.setattr(server, "run_campaign_command", run)
    with pytest.raises(Stop):
        server.sync_campaign_configuration(home / "oma", "news", {"revision": sha256(record.read_bytes()).hexdigest(),
                                                                  "env": {}})
    assert seen["OMA_APP_MANAGER_URL"] == "http://127.0.0.1:8644"
    assert seen["OMA_APP_MANAGER_INVENTORY_KEY_FILE"] == "/keys/inventory.key"
    assert "OMA_APP_MANAGER_PROVISION_KEY_FILE" not in seen
