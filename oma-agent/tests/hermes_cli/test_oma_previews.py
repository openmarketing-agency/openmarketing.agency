"""Static previews: published once per version, listed newest first, and read back without leaving the folder."""

import json
import os

import pytest

from hermes_cli.oma_workspace import previews


@pytest.fixture
def home(tmp_path, monkeypatch):
    monkeypatch.setattr(previews, "get_default_hermes_root", lambda home=None: tmp_path)
    return tmp_path


def _site(tmp_path, html="<h1>Hi</h1>"):
    site = tmp_path / "site"
    (site / "css").mkdir(parents=True)
    (site / "index.html").write_text(html)
    (site / "css" / "main.css").write_text("h1{color:red}")
    (site / ".hidden").write_text("skip")
    return site


def test_each_publish_is_a_new_version_that_never_changes(home, tmp_path):
    site = _site(tmp_path)
    first = previews.publish("newsletter", "issue-template", site, title="Issue template")
    (site / "index.html").write_text("<h1>Second</h1>")
    second = previews.publish("newsletter", "issue-template", site)
    assert (first["version"], second["version"]) == (1, 2)
    assert {f["path"] for f in first["files"]} == {"index.html", "css/main.css"}, "hidden files are skipped"

    root = home / "oma"
    content, media = previews.read_preview_file(root, "newsletter", "issue-template", 1, "index.html")
    assert content == b"<h1>Hi</h1>" and media == "text/html; charset=utf-8"
    assert previews.read_preview_file(root, "newsletter", "issue-template", 2, "index.html")[0] == b"<h1>Second</h1>"
    assert previews.read_preview_file(root, "newsletter", "issue-template", 1, "css/main.css")[1].startswith("text/css")

    [listed] = previews.list_previews(root)
    assert listed["name"] == "issue-template" and [v["version"] for v in listed["versions"]] == [2, 1]
    assert listed["versions"][1]["title"] == "Issue template"


def test_a_single_file_publishes_as_its_own_entry(home, tmp_path):
    page = tmp_path / "report.html"
    page.write_text("<p>report</p>")
    meta = previews.publish("newsletter", "weekly-report", page)
    assert meta["entry"] == "report.html" and len(meta["files"]) == 1


def test_reads_stay_inside_the_published_version(home, tmp_path):
    previews.publish("newsletter", "issue-template", _site(tmp_path))
    root = home / "oma"
    (home / "secret.txt").write_text("no")
    version = root / "previews" / "newsletter" / "issue-template" / "v1"
    os.symlink(home / "secret.txt", version / "link.txt")
    for path in ("../../../../secret.txt", "link.txt", "preview.json", ".hidden", "css/../index.html", ""):
        with pytest.raises(previews.PreviewError):
            previews.read_preview_file(root, "newsletter", "issue-template", 1, path)
    with pytest.raises(previews.PreviewError):
        previews.read_preview_file(root, "../x", "issue-template", 1, "index.html")


def test_publishing_rejects_bad_names_and_a_missing_entry(home, tmp_path):
    site = _site(tmp_path)
    with pytest.raises(previews.PreviewError):
        previews.publish("Newsletter", "issue-template", site)
    with pytest.raises(previews.PreviewError):
        previews.publish("newsletter", "issue-template", site, entry="home.html")
    os.symlink(site, tmp_path / "linked")
    with pytest.raises(previews.PreviewError):
        previews.publish("newsletter", "issue-template", tmp_path / "linked")


def test_agents_publish_from_the_command_line(home, tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("OMA_CONSOLE_URL", "https://oma.example.test")
    capsys.readouterr()
    assert previews.main(["publish", "newsletter", "issue-template", str(_site(tmp_path)), "--title", "Issue"]) == 0
    printed = json.loads(capsys.readouterr().out)
    assert printed["url"] == "https://oma.example.test/previews/newsletter/issue-template?version=1"
    assert printed["version"] == 1 and printed["files"] == 2
    assert previews.main(["publish", "newsletter", "issue-template", str(tmp_path / "missing")]) == 2


def test_version_detail_marks_text_files_editable(home, tmp_path):
    previews.publish("newsletter", "issue-template", _site(tmp_path))
    detail = previews.version_detail(home / "oma", "newsletter", "issue-template", 1)
    assert {f["path"]: f["editable"] for f in detail["files"]} == {"index.html": True, "css/main.css": True}


def test_delete_a_version_or_the_whole_asset(home, tmp_path):
    site = _site(tmp_path)
    for _ in range(3):
        previews.publish("newsletter", "issue-template", site)
    root = home / "oma"
    assert previews.delete(root, "newsletter", "issue-template", 2) == {"versions": [1, 3]}
    assert [v["version"] for v in previews.list_previews(root)[0]["versions"]] == [3, 1]
    with pytest.raises(previews.PreviewError):
        previews.delete(root, "newsletter", "issue-template", 2)
    assert previews.delete(root, "newsletter", "issue-template") == {"versions": []}
    assert previews.list_previews(root) == []
    assert not [name for name in os.listdir(root / "previews" / "newsletter") if name.startswith(".")]
