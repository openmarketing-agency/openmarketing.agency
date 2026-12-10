"""Public files: copied world-readable under a fresh random ID, linked from the Console, and removable."""

import json
import os
import stat

import pytest

from hermes_cli.oma_workspace import public_files


@pytest.fixture
def static_dir(tmp_path, monkeypatch):
    root = tmp_path / "static"
    root.mkdir()
    monkeypatch.setenv("OMA_STATIC_DIR", str(root))
    monkeypatch.setenv("OMA_CONSOLE_URL", "https://oma.example.com")
    return root


def test_publish_prints_public_urls_for_world_readable_copies(static_dir, tmp_path, capsys):
    site = tmp_path / "launch"
    (site / "img").mkdir(parents=True)
    (site / "img" / "hero shot.png").write_bytes(b"png")
    (site / ".draft").write_text("skip")
    old = os.umask(0o077)  # The Agent runs with a private umask; the Console reads as another user.
    try:
        assert public_files.main(["publish", str(site)]) == 0
    finally:
        os.umask(old)
    output = json.loads(capsys.readouterr().out)
    assert output["url"] == f"https://oma.example.com/static/{output['id']}/img/hero%20shot.png"
    assert output["urls"] == [output["url"]]
    published = static_dir / output["id"]
    assert (published / "img" / "hero shot.png").read_bytes() == b"png"
    assert not (published / ".draft").exists()
    assert stat.S_IMODE((published / "img" / "hero shot.png").stat().st_mode) == 0o644
    assert {stat.S_IMODE(path.stat().st_mode) for path in (published, published / "img")} == {0o755}
    assert sorted(os.listdir(static_dir)) == [output["id"]]


def test_each_publish_gets_its_own_id_and_delete_takes_it_offline(static_dir, tmp_path):
    image = tmp_path / "card.png"
    image.write_bytes(b"one")
    first = public_files.publish(image)
    second = public_files.publish(image)
    assert first["id"] != second["id"]
    public_files.delete(first["id"])
    assert sorted(os.listdir(static_dir)) == [second["id"]]
    with pytest.raises(public_files.PublicFileError):
        public_files.delete("../static")


def test_refuses_symlinks_and_reports_a_missing_setup(static_dir, tmp_path, monkeypatch, capsys):
    secret = tmp_path / "secret.txt"
    secret.write_text("private")
    link = tmp_path / "link.txt"
    link.symlink_to(secret)
    assert public_files.main(["publish", str(link)]) == 2
    assert os.listdir(static_dir) == []
    monkeypatch.delenv("OMA_STATIC_DIR")
    assert public_files.main(["publish", str(secret)]) == 2
    assert "not set up" in capsys.readouterr().err
