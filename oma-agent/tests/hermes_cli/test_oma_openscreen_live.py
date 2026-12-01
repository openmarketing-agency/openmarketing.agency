"""Opt-in: Workspace's managed-MCP gateway against a running oma-openscreen container.

    docker run -d --platform linux/amd64 --shm-size 2g -e OPENSCREEN_API_KEY=<64 chars> \\
      -p 127.0.0.1:18931:8931 oma-openscreen:local
    OMA_OPENSCREEN_E2E_URL=http://127.0.0.1:18931 OMA_OPENSCREEN_E2E_KEY=<key> \\
      OMA_OPENSCREEN_E2E_TAKE=/path/to/take.mp4 scripts/run_tests.sh --require-paths tests/hermes_cli/test_oma_openscreen_live.py
"""

import json
import os
import shutil
from pathlib import Path

import pytest

from hermes_cli.oma_workspace import managed_mcp_protocol, openscreen_files
from hermes_cli.oma_workspace.managed_mcp import Upstream

BASE = os.environ.get("OMA_OPENSCREEN_E2E_URL")
pytestmark = pytest.mark.skipif(not BASE, reason="set OMA_OPENSCREEN_E2E_URL to a running oma-openscreen container")


def call(endpoint, local, ident, name, arguments):
    status, reply = managed_mcp_protocol.dispatch(
        endpoint, {"jsonrpc": "2.0", "id": ident, "method": "tools/call", "params": {"name": name, "arguments": arguments}},
        local=local)
    assert status == 200 and "result" in reply, reply
    result = reply["result"]
    text = "\n".join(c["text"] for c in result["content"] if c["type"] == "text")
    assert not result.get("isError"), text
    return json.loads(text[text.index("{"): text.index("}", text.rindex('"')) + 1]) if "{" in text else text


def test_gateway_drives_a_real_openscreen_from_upload_to_saved_export(tmp_path: Path):
    agent = "launch__demo-builder"
    home = tmp_path / "hermes"
    saves = home / "oma" / "agents" / agent / "saves"
    saves.mkdir(parents=True)
    shutil.copyfile(os.environ["OMA_OPENSCREEN_E2E_TAKE"], saves / "take.mp4")
    endpoint = Upstream(f"{BASE}/mcp", "Bearer " + os.environ["OMA_OPENSCREEN_E2E_KEY"], "openscreen", 1800, agent)
    local = (openscreen_files.TOOLS, lambda name, arguments: openscreen_files.call(home, endpoint, name, arguments))

    status, reply = managed_mcp_protocol.dispatch(endpoint, {"jsonrpc": "2.0", "id": 1, "method": "tools/list"}, local=local)
    names = {tool["name"] for tool in reply["result"]["tools"]}
    assert status == 200 and {"capture", "createProject", "exportVideo", "saveExport", "uploadMedia"} <= names

    uploaded = call(endpoint, local, 2, "uploadMedia", {"file": "take.mp4"})
    assert uploaded["path"] == f"/srv/oma-media/inputs/{agent}/take.mp4"
    project = call(endpoint, local, 3, "createProject", {"title": "Gateway check", "videoPath": uploaded["path"]})
    exported = call(endpoint, local, 4, "exportVideo", {"projectId": project["projectId"], "quality": "medium",
                                                         "path": f"/srv/oma-media/{agent}/gateway-check.mp4"})
    assert (exported["width"], exported["height"]) == (1280, 720)  # the bridge's 16:9 default
    saved = call(endpoint, local, 5, "saveExport", {"path": exported["path"]})
    copy = saves / "openscreen" / "gateway-check.mp4"
    assert saved == {"savedTo": str(copy), "bytes": copy.stat().st_size} and copy.stat().st_size > 10_000
    assert copy.read_bytes()[4:8] == b"ftyp"
