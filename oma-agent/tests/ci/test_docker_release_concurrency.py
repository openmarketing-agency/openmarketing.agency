"""OMA Docker releases serialize per tag without canceling an active publish."""
from pathlib import Path

import hermes_yaml

from tests.ci._gha_expr import render


def test_oma_releases_serialize_only_the_same_tag():
    workflow = Path(__file__).resolve().parents[2] / ".github/workflows/oma-docker-release.yml"
    config = hermes_yaml.safe_load(workflow.read_text(encoding="utf-8"))["concurrency"]
    first = {"github": {"ref": "refs/tags/v1.2.3", "run_id": 101}}
    retry = {"github": {"ref": "refs/tags/v1.2.3", "run_id": 102}}
    different = {"github": {"ref": "refs/tags/v1.2.4", "run_id": 103}}
    assert render(config["group"], first) == render(config["group"], retry)
    assert render(config["group"], first) != render(config["group"], different)
    assert config["cancel-in-progress"] is False
