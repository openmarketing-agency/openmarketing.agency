"""The trusted workspace owns the lifetime of managed WordPress delivery."""

import sys
from types import SimpleNamespace

import pytest

from hermes_cli.oma_workspace import server


@pytest.mark.parametrize("configured", [False, True])
def test_only_configured_workspace_starts_and_stops_wordpress_worker(tmp_path, monkeypatch, configured):
    root = tmp_path / "oma"
    root.mkdir()
    key = tmp_path / "workspace.key"
    key.write_text("c" * 64)
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    monkeypatch.setenv("OMA_WORKSPACE_API_KEY_FILE", str(key))
    if configured:
        monkeypatch.setenv("OMA_CONNECTOR_PRIVATE_DIR", str(tmp_path / "connector-private"))
    else:
        monkeypatch.delenv("OMA_CONNECTOR_PRIVATE_DIR", raising=False)
    monkeypatch.setattr(server, "pending_campaign_pauses", lambda home: ())
    monkeypatch.setattr(server.os, "umask", lambda mode: 0)
    events = []

    class Listener:
        def __init__(self, address, home, token):
            self.root = home
            self.edit_lock = object()

        def __enter__(self):
            return self

        def __exit__(self, *_):
            events.append("closed")

        def serve_forever(self):
            events.append("serving")
            raise KeyboardInterrupt

    def start(home, *, edit_lock):
        assert home == root
        assert edit_lock is not None
        events.append("started")
        return SimpleNamespace(stop=lambda: events.append("stopped"))

    monkeypatch.setattr(server, "WorkspaceHTTPServer", Listener)
    monkeypatch.setitem(sys.modules, "hermes_cli.oma_workspace.wordpress_worker", SimpleNamespace(start_wordpress_worker=start))

    with pytest.raises(KeyboardInterrupt):
        server.main()

    assert events == (["started", "serving", "stopped", "closed"] if configured else ["serving", "closed"])
