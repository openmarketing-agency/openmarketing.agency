"""Console links: one address per screen, the same paths as oma-console/lib/console-links.ts."""

import json

from hermes_cli.oma_workspace import links


def test_each_screen_has_its_own_path():
    assert links.approval_path("newsletter", "a" * 32) == "/approvals/newsletter/" + "a" * 32
    assert links.approvals_path() == "/approvals"
    assert links.approvals_path("newsletter") == "/approvals?campaign=newsletter"
    assert links.task_path("campaign-newsletter", "t_1") == "/tasks?task=campaign-newsletter%2Ft_1#task-detail"
    assert links.blocked_task_path("campaign-newsletter", "t_1") == "/approvals?task=campaign-newsletter%2Ft_1"
    assert links.campaign_path("newsletter") == "/campaigns/newsletter"
    assert links.campaign_path("newsletter", "analytics") == "/campaigns/newsletter?view=analytics"
    assert links.chat_path("abc 1") == "/chat?chat=abc+1"
    assert links.approval_path("a/b", "c?d") == "/approvals/a%2Fb/c%3Fd", "IDs never change the path"
    assert links.task_run_path("campaign-newsletter", "t_1", 3) == "/tasks/campaign-newsletter/t_1/runs/3"
    assert links.preview_path("newsletter", "issue-template") == "/previews/newsletter/issue-template"
    assert links.preview_path("newsletter", "issue-template", 3) == "/previews/newsletter/issue-template?version=3"


def test_links_use_the_console_address_only_when_it_is_safe(monkeypatch, tmp_path):
    monkeypatch.setenv("OMA_CONSOLE_URL", "https://oma.example.test/")
    assert links.link("/approvals") == "https://oma.example.test/approvals"
    for unsafe in ("http://oma.example.test", "https://oma.example.test/path", "javascript:alert(1)", "https://a@b.test"):
        monkeypatch.setenv("OMA_CONSOLE_URL", unsafe)
        assert links.link("/approvals") == "/approvals", unsafe
    monkeypatch.setenv("OMA_CONSOLE_URL", "http://localhost:3000")
    assert links.link("/tasks") == "http://localhost:3000/tasks"


def test_without_an_env_address_the_root_config_supplies_it(monkeypatch, tmp_path):
    monkeypatch.delenv("OMA_CONSOLE_URL", raising=False)
    (tmp_path / "config.yaml").write_text("gateway:\n  oma_notifications:\n    console_url: https://console.example.test\n")
    monkeypatch.setattr(links, "get_default_hermes_root", lambda home=None: tmp_path)
    assert links.link("/approvals", tmp_path) == "https://console.example.test/approvals"
    (tmp_path / "config.yaml").write_text("gateway: {}\n")
    assert links.link("/approvals", tmp_path) == "/approvals"


def test_agents_print_a_link_from_the_command_line(monkeypatch, capsys):
    monkeypatch.setenv("OMA_CONSOLE_URL", "https://oma.example.test")
    assert links.main(["approval", "newsletter", "b" * 32]) == 0
    assert json.loads(capsys.readouterr().out) == {"url": "https://oma.example.test/approvals/newsletter/" + "b" * 32}
    assert links.main(["campaign", "newsletter", "analytics"]) == 0
    assert json.loads(capsys.readouterr().out)["url"].endswith("/campaigns/newsletter?view=analytics")
    assert links.main(["task", "campaign-newsletter", "bad\nid"]) == 2
