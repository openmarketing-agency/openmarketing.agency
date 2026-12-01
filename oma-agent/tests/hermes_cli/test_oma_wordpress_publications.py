"""Managed WordPress publication through a local REST fixture and a real Kanban board."""

from base64 import b64encode
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from threading import Lock, Thread
from urllib.parse import parse_qs, urlsplit

import pytest

from agent.runtime_scope import bind_profile_scope
from hermes_cli import kanban_db
from hermes_cli.config import atomic_config_replace, atomic_config_write
from hermes_cli.kanban_db_connect import connect_closing
from hermes_cli.oma_campaigns import publications
from hermes_cli.oma_campaigns.source import read_mapping
from hermes_cli.oma_campaigns.storage import connect_campaign_data
from tests import oma_campaign_fixtures

bundle = oma_campaign_fixtures.bundle

BINDING = {"source": "oma-managed", "app_id": "wordpress", "instance_id": "inst_0123456789ab",
           "deployment_id": "74f98ef1-888f-4fb8-ad4e-89eb1c38ff1c"}
POST = {"kind": "post", "platform": "wordpress", "content": {"title": "Fish & chips", "text": "<p>Saved copy.</p>"}}
AUTHOR = "demo__worker"
PUBLISHER = "demo__publisher"


@pytest.fixture
def wordpress():
    requests, posts = [], {}
    faults = {}
    prefix = "/wp/v2/posts"
    header = "Basic " + b64encode(b"fixture-user:fixture-password").decode()

    class Handler(BaseHTTPRequestHandler):
        def route(self):
            if self.headers.get("Authorization") != header:
                self.send_error(401)
                return
            request_url = urlsplit(self.path)
            query = parse_qs(request_url.query)
            path = query.get("rest_route", [""])[0]
            if self.command == "GET" and request_url.path == "/blog/" and path == "/wp/v2/users/me" and query.get("context") == ["edit"]:
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(b'{"capabilities":{"edit_posts":true,"publish_posts":true}}')
                return
            if request_url.path != "/blog/" or not path.startswith(prefix) or query.get("context") != ["edit"]:
                self.send_error(400)
                return
            data = json.loads(self.rfile.read(int(self.headers["Content-Length"]))) if self.command == "POST" else None
            requests.append((self.command, path, data))
            if path == prefix and data and data["status"] == "draft":
                post_id = len(posts) + 1
                posts[post_id] = {"id": post_id, "status": "draft", "title": {"raw": data["title"]},
                                  "content": {"raw": data["content"]}, "link": f"{url}/?p={post_id}"}
                fault = "create"
            elif path == f"{prefix}/1" and data == {"status": "publish"}:
                posts[1]["status"] = "publish"
                fault = "publish"
            elif path == f"{prefix}/1" and data is None:
                fault = "read"
            else:
                self.send_error(400)
                return
            if faults.get(fault):
                self.connection.close()
                return
            payload = json.dumps(posts[max(posts)]).encode()
            self.send_response(201 if fault == "create" else 200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        do_POST = do_GET = route

        def log_message(self, format, *args):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as listener:
        url = f"http://fixture.localhost:{listener.server_port}/blog"
        thread = Thread(target=listener.serve_forever, daemon=True)
        thread.start()
        try:
            yield url, requests, posts, faults
        finally:
            listener.shutdown()
            thread.join()


def configure(bundle, mode):
    from hermes_cli.oma_workspace.wordpress_journal import record_wordpress_binding, record_wordpress_mode

    home, source, cli = bundle
    path = source / "campaigns/demo/config.yaml"
    atomic_config_write(path, {**read_mapping(path), "model": "provider/test-model", "mode": mode,
                              "integrations": ["wordpress"], "integration_connections": {"wordpress": BINDING}})
    assert cli(["install", "demo"]) == 0
    assert cli(["lifecycle", "demo", "resumed"]) == 0
    record_wordpress_binding(home, "demo", BINDING, None)
    record_wordpress_mode(home, "demo", mode)
    return home, path


@pytest.fixture
def private_directory(tmp_path, monkeypatch):
    private = tmp_path / "private"
    private.mkdir(mode=0o700)
    monkeypatch.setenv("OMA_CONNECTOR_PRIVATE_DIR", str(private))
    return private


def saved_and_queued(home, mode):
    saved = publications.save_publication(home, "demo", AUTHOR, POST)
    assert saved["destination"] == BINDING
    assert saved["content"] == POST["content"]
    ident = saved["id"]
    if mode != "yolo":
        assert saved["status"] == "pending_approval"
        with pytest.raises(publications.PublicationError):
            publications.queue_wordpress_delivery(home, "demo", PUBLISHER, ident, 1)
        saved = publications.approve_publication(home, "demo", ident, 1, "human-owner")
    else:
        assert saved["approval"]["source"] == "automatic"
    with connect_closing(board="campaign-demo") as conn:
        task = kanban_db.claim_task(conn, saved["task_id"])
        assert task is not None and task.assignee == PUBLISHER
        assert f"deliver {ident} 1" in (task.body or "")
    return saved


@pytest.mark.parametrize("mode", ["approve", "control", "yolo"])
def test_managed_wordpress_queues_and_reads_back_verified_receipt(bundle, wordpress, private_directory, monkeypatch, capsys, mode):
    from hermes_cli.oma_workspace import integration_bindings, server, wordpress_worker

    home, source, cli = bundle
    path = source / "campaigns/demo/config.yaml"
    atomic_config_write(path, {**read_mapping(path), "model": "provider/test-model", "integrations": ["wordpress"]})
    assert cli(["install", "demo"]) == 0
    monkeypatch.setenv("PYTHONPATH", str(Path(server.__file__).resolve().parents[2]))
    server.update_campaign_mode(source, "demo", {"revision": sha256(path.read_bytes()).hexdigest(), "mode": mode})
    url, requests, posts, _ = wordpress
    deployment = {"deployment_id": BINDING["deployment_id"], "deployment_name": "My Site", "state": "running", "url": url}
    monkeypatch.setattr(integration_bindings, "load_inventory", lambda: {
        "initialized": True, "instance_id": BINDING["instance_id"], "apps": [{"app_id": "wordpress", "deployment": deployment}],
    })
    integration_bindings.save_credentials(home, BINDING, url, integration_bindings.WordPressCredentials("fixture-user", "fixture-password"))
    server.update_campaign_integration_connection(source, "demo", {
        "revision": sha256(path.read_bytes()).hexdigest(), "integration_id": "wordpress", "binding": BINDING,
    }, Lock())
    assert cli(["lifecycle", "demo", "resumed"]) == 0
    saved = saved_and_queued(home, mode)
    ident = saved["id"]
    with pytest.raises(publications.PublicationError, match="publisher"):
        publications.queue_wordpress_delivery(home, "demo", AUTHOR, ident, 1)
    with pytest.raises(publications.PublicationError, match="changed"):
        publications.queue_wordpress_delivery(home, "demo", PUBLISHER, ident, 2)
    with bind_profile_scope(home / "profiles/demo__publisher", hydrate_secrets=False):
        assert publications.main(["deliver", ident, "1"]) == 0
    assert not requests
    with pytest.raises(publications.PublicationError, match="workspace"):
        publications.finish_publication(home, "demo", PUBLISHER, ident, 1, "0" * 32, {"provider_id": "fake"})

    deployment["deployment_name"] = "Renamed Site"
    wordpress_worker.run_wordpress_delivery_pass(home / "oma")
    wordpress_worker.run_wordpress_delivery_pass(home / "oma")
    [receipt] = publications.list_publications(home, "demo")["publications"]
    assert receipt["status"] == "published", (receipt["result"], requests)
    assert receipt["result"] == {"provider_id": "1", "url": posts[1]["link"],
                                 "published_at": receipt["result"]["published_at"]}
    assert requests == [("POST", "/wp/v2/posts", {"title": POST["content"]["title"],
                          "content": POST["content"]["text"], "status": "draft"}),
                        ("GET", "/wp/v2/posts/1", None),
                        ("POST", "/wp/v2/posts/1", {"status": "publish"}),
                        ("GET", "/wp/v2/posts/1", None)]
    assert "fixture-password" not in capsys.readouterr().out + json.dumps(receipt)


def install_resolver(monkeypatch, url):
    from hermes_cli.oma_workspace import wordpress_worker

    def resolve(_home, binding):
        assert binding == BINDING
        return {"url": url, "username": "fixture-user", "application_password": "fixture-password"}

    monkeypatch.setattr(wordpress_worker, "resolve_wordpress", resolve)
    return wordpress_worker


def test_changing_release_time_keeps_the_exact_managed_wordpress_approval(bundle, private_directory, monkeypatch):
    from hermes_cli.oma_workspace.wordpress_journal import draft_hash, human_approval_matches, open_journal

    monkeypatch.setattr(publications, "_now", lambda: "2035-01-01T00:00:00+00:00")
    home, path = configure(bundle, "control")
    saved = publications.save_publication(home, "demo", AUTHOR, {**POST, "scheduled_at": "2035-01-02T00:00:00Z"})
    ident = saved["id"]
    approved = publications.approve_publication(home, "demo", ident, 1, "owner", schedule_version=saved["schedule_version"])
    changed = publications.change_publication_schedule(home, "demo", ident, 1, approved["schedule_version"],
                                                       "approved", "2035-01-03T00:00:00Z")
    assert changed["approval"] == approved["approval"] and changed["task_id"] == approved["task_id"]
    with connect_campaign_data(path.parent) as conn:
        draft = publications._row(conn, ident)["draft"]
    with open_journal(private_directory) as journal:
        assert human_approval_matches(journal, ("demo", ident, 1), draft_hash(draft), "owner")
    with pytest.raises(publications.PublicationError):
        publications.queue_wordpress_delivery(home, "demo", PUBLISHER, ident, 1)
    config = read_mapping(path)
    atomic_config_write(path, {**config, "integration_connections_edit": "0" * 32})
    with pytest.raises(publications.PublicationError, match="destination changed"):
        publications.post_publication_now(home, "demo", ident, 1, changed["schedule_version"], "approved", "owner")


@pytest.mark.parametrize("fault", ["create", "publish"])
def test_lost_wordpress_write_response_never_replays_the_write(bundle, wordpress, private_directory, monkeypatch, fault):
    home, _ = configure(bundle, "approve")
    saved = saved_and_queued(home, "approve")
    url, requests, posts, faults = wordpress
    worker = install_resolver(monkeypatch, url)
    faults[fault] = True
    for _ in range(2):
        publications.queue_wordpress_delivery(home, "demo", PUBLISHER, saved["id"], 1)
        worker.run_wordpress_delivery_pass(home / "oma")
    [result] = publications.list_publications(home, "demo")["publications"]
    assert len(posts) == 1
    if fault == "create":
        assert len(requests) == 1 and posts[1]["status"] == "draft"
        assert result["status"] == "publishing" and result["needs_verification"]
        assert "no second draft" in result["result"]["error"]
    else:
        assert [r[0] for r in requests] == ["POST", "GET", "POST", "GET"]
        assert result["status"] == "published" and result["result"]["provider_id"] == "1"


@pytest.mark.parametrize("change", ["binding", "reconnect", "tamper-copy", "tamper-mode", "close-task", "remote-http"])
def test_worker_stops_before_any_request_when_approval_route_or_run_no_longer_matches(
    bundle, wordpress, private_directory, monkeypatch, change,
):
    home, path = configure(bundle, "approve")
    saved = saved_and_queued(home, "approve")
    ident = saved["id"]
    config = read_mapping(path)
    publications.queue_wordpress_delivery(home, "demo", PUBLISHER, ident, 1)
    url, requests, _, _ = wordpress
    worker = install_resolver(monkeypatch, "http://example.invalid/blog" if change == "remote-http" else url)
    if change == "binding":
        config["integration_connections"] = {"wordpress": {"source": "composio"}}
        atomic_config_replace(path, config)
    elif change == "reconnect":
        config["integration_connections_edit"] = "0" * 32
        atomic_config_write(path, config)
    elif change in {"tamper-copy", "tamper-mode"}:
        with connect_campaign_data(path.parent, write=True) as conn:
            (raw,) = conn.execute("SELECT draft FROM publication_revisions WHERE publication_id = ?", (ident,)).fetchone()
            new_draft = json.loads(raw)
            new_draft["content"]["text"] = "Different text."
            conn.execute("UPDATE publication_revisions SET draft = ? WHERE publication_id = ?",
                         (json.dumps(new_draft, ensure_ascii=False, sort_keys=True), ident))
            if change == "tamper-mode":
                conn.execute("UPDATE publications SET approved_by = NULL WHERE id = ?", (ident,))
                atomic_config_write(path, {**config, "mode": "yolo"})
    elif change == "close-task":
        with connect_closing(board="campaign-demo") as conn:
            task = kanban_db.get_task(conn, saved["task_id"])
            assert task and kanban_db.complete_task(conn, task.id, result="stopped", expected_run_id=task.current_run_id)
    worker.run_wordpress_delivery_pass(home / "oma")
    assert requests == []
    [result] = publications.list_publications(home, "demo")["publications"]
    assert result["status"] == ("failed" if change in {"binding", "reconnect"} else "publishing")
    assert "error" in result["result"]
