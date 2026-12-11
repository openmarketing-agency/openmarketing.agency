"""Brand page design: the default agent reads its brand directory through confined, read-only tools."""

import json
from pathlib import Path
import threading
from types import SimpleNamespace
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pytest

from hermes_cli.oma_workspace import document_design
from hermes_cli.oma_workspace.errors import WorkspaceError
from hermes_cli.oma_workspace.paths import open_directory
from hermes_cli.oma_workspace.server import WorkspaceHTTPServer

KEY = "a" * 64


PROGRAM = 'root = Stack([TextContent("Warm and precise.")])'


@pytest.fixture
def home(tmp_path, monkeypatch):
    home = tmp_path / ".hermes"
    home.mkdir()
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setenv("HERMES_HOME", str(home))
    return home


@pytest.fixture
def brand(home):
    root = home / "oma" / "brand"
    (root / "research").mkdir(parents=True)
    (root / "logos").mkdir()
    (root / "config.yaml").write_text('id: fernway\nknowledge_base_file: knowledge-base.md\npalette:\n  accent: "#C8553D"\n')
    (root / "knowledge-base.md").write_text("# Fernway\n\nWarm and precise.\n")
    (root / "research" / "market.md").write_text("Market notes.\n")
    (root / "logos" / "mark.svg").write_text("<svg/>")
    (root / ".env").write_text("SECRET=1\n")
    (home / "secret.md").write_text("outside the brand\n")
    (root / "linked.md").symlink_to(home / "secret.md")
    return root


def tool_call(name, **arguments):
    return SimpleNamespace(id=f"call-{name}-{sorted(arguments.items())}", type="function",
                           function=SimpleNamespace(name=name, arguments=json.dumps(arguments)))


def reply(content=None, calls=None):
    message = SimpleNamespace(content=content, tool_calls=calls)
    return SimpleNamespace(choices=[SimpleNamespace(message=message, finish_reason="tool_calls" if calls else "stop")])


class ScriptedModel:
    """Stands in for the provider: returns scripted replies and records each request it receives."""

    def __init__(self, replies):
        self.replies = list(replies)
        self.requests = []

    def __call__(self, *, messages, tools=None, **_kwargs):
        self.requests.append({"messages": [dict(message) for message in messages], "tools": tools})
        return self.replies.pop(0) if self.replies else reply(calls=[tool_call("list_brand_files")])


def design(home, brand, monkeypatch, replies):
    model = ScriptedModel(replies)
    monkeypatch.setattr("agent.auxiliary_client.call_llm", model)
    messages, brand_id = document_design.layout_request(
        {"prompt": "Design the page.", "message": "Design the brand overview.", "brand": "fernway"})
    assert brand_id == "fernway"
    with open_directory(brand) as brand_dir:
        events = list(document_design.stream_layout(home / "oma", messages, brand_dir))
    return events, model


def tool_outputs(model):
    return {message["tool_call_id"]: message["content"]
            for message in model.requests[-1]["messages"] if message["role"] == "tool"}


def test_brand_agent_reads_the_brand_files_it_chooses_then_returns_the_program(home, brand, monkeypatch):
    listing = tool_call("list_brand_files")
    config, knowledge = tool_call("read_brand_file", path="config.yaml"), tool_call("read_brand_file", path="knowledge-base.md")
    events, model = design(home, brand, monkeypatch, [
        reply(calls=[listing]), reply(calls=[config, knowledge]), reply(content=PROGRAM),
    ])

    assert events == [
        {"type": "read", "path": "config.yaml", "text": (brand / "config.yaml").read_text()},
        {"type": "read", "path": "knowledge-base.md", "text": "# Fernway\n\nWarm and precise.\n"},
        {"type": "delta", "text": PROGRAM},
    ]
    assert all(request["tools"] == document_design.BRAND_TOOLS for request in model.requests)
    listed = tool_outputs(model)[listing.id]
    for path in ("config.yaml", "knowledge-base.md", "research/market.md", "logos/mark.svg"):
        assert path in listed
    assert ".env" not in listed and "linked.md" not in listed
    roles = [message["role"] for message in model.requests[-1]["messages"]]
    assert roles == ["system", "user", "assistant", "tool", "assistant", "tool", "tool"]


@pytest.mark.parametrize("path", ["../secret.md", ".env", "linked.md", "logos/mark.svg", "missing.md", "/etc/hosts"])
def test_brand_tools_never_read_outside_the_brand_text_files(home, brand, monkeypatch, path):
    attempt = tool_call("read_brand_file", path=path)
    events, model = design(home, brand, monkeypatch, [reply(calls=[attempt]), reply(content=PROGRAM)])

    assert events == [{"type": "delta", "text": PROGRAM}]
    output = tool_outputs(model)[attempt.id]
    assert output.startswith("Error:")
    assert "outside the brand" not in output and "SECRET" not in output


def test_an_agent_that_never_stops_reading_is_asked_to_finish_then_refused(home, brand, monkeypatch):
    model = ScriptedModel([])
    monkeypatch.setattr("agent.auxiliary_client.call_llm", model)
    messages, _ = document_design.layout_request({"prompt": "p", "message": "m", "brand": "fernway"})
    with open_directory(brand) as brand_dir, pytest.raises(WorkspaceError) as refused:
        list(document_design.stream_layout(home / "oma", messages, brand_dir))

    assert refused.value.status == 502
    assert len(model.requests) == document_design.MAX_TOOL_ROUNDS + 1
    assert model.requests[-1]["messages"][-1] == {"role": "user", "content": document_design.FINISH}


def test_the_finish_request_follows_the_last_tool_round(home, brand, monkeypatch):
    model = ScriptedModel([reply(calls=[tool_call("list_brand_files")])] * document_design.MAX_TOOL_ROUNDS
                          + [reply(content=PROGRAM)])
    monkeypatch.setattr("agent.auxiliary_client.call_llm", model)
    messages, _ = document_design.layout_request({"prompt": "p", "message": "m", "brand": "fernway"})
    with open_directory(brand) as brand_dir:
        events = list(document_design.stream_layout(home / "oma", messages, brand_dir))

    assert events == [{"type": "delta", "text": PROGRAM}]
    last = model.requests[-1]["messages"]
    assert last[-1] == {"role": "user", "content": document_design.FINISH}
    assert last[-2]["role"] == "tool"


@pytest.fixture
def workspace(home):
    server = WorkspaceHTTPServer(("127.0.0.1", 0), home / "oma", KEY)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_port}/workspace/documents/layout"
    server.shutdown()
    server.server_close()


def post(url, body):
    request = Request(url, data=json.dumps(body).encode(), method="POST",
                      headers={"Authorization": "Bearer " + KEY, "Content-Type": "application/json"})
    with urlopen(request, timeout=30) as response:
        return [json.loads(line) for line in response.read().decode().splitlines()]


def test_the_workspace_service_resolves_the_brand_and_streams_reads_then_the_program(home, brand, workspace, monkeypatch):
    model = ScriptedModel([reply(calls=[tool_call("read_brand_file", path="knowledge-base.md")]), reply(content=PROGRAM)])
    monkeypatch.setattr("agent.auxiliary_client.call_llm", model)

    events = post(workspace, {"prompt": "Design the page.", "message": "Design the brand overview.", "brand": "fernway"})

    assert events == [
        {"type": "read", "path": "knowledge-base.md", "text": "# Fernway\n\nWarm and precise.\n"},
        {"type": "delta", "text": PROGRAM},
        {"type": "done"},
    ]
    with pytest.raises(HTTPError) as missing:
        post(workspace, {"prompt": "p", "message": "m", "brand": "someone-else"})
    assert missing.value.code == 404


@pytest.mark.parametrize("body", [
    {"prompt": "p"},
    {"prompt": "p", "message": "m", "extra": "x"},
    {"prompt": "p", "message": "m", "brand": "b" * 65},
    {"prompt": "p", "message": "m", "previous": ""},
])
def test_layout_requests_are_bounded(body):
    with pytest.raises(WorkspaceError) as rejected:
        document_design.layout_request(body)
    assert rejected.value.status == 422


def test_plain_layout_requests_keep_their_repair_turn():
    messages, brand = document_design.layout_request({"prompt": "p", "message": "m", "previous": "draft"})

    assert brand is None
    assert [message["role"] for message in messages] == ["system", "user", "assistant", "user"]
    assert messages[-1]["content"] == document_design.REPAIR
