"""The search foundation validator accepts the documented example and names what a card must fix."""

from pathlib import Path
import subprocess
import sys

import pytest
from ruamel.yaml import YAML

SKILL = Path(__file__).resolve().parents[2] / "skills/oma/oma-brand"
SCRIPT = SKILL / "scripts/validate_search.py"


def _example() -> dict:
    text = (SKILL / "references/search-foundation.md").read_text(encoding="utf-8")
    return YAML(typ="safe").load(text.split("```yaml\n", 1)[1].split("```", 1)[0])


def _validate(brand: Path, record: dict | None, narrative: bool = True) -> subprocess.CompletedProcess:
    (brand / "research/search").mkdir(parents=True, exist_ok=True)
    if record is not None:
        yaml = YAML(typ="safe")
        with (brand / "research/search/foundation.yaml").open("w", encoding="utf-8") as stream:
            yaml.dump(record, stream)
    if narrative:
        (brand / "research/search.md").write_text("# Search foundation\n", encoding="utf-8")
    return subprocess.run([sys.executable, str(SCRIPT), str(brand)], capture_output=True, text=True, check=False)


def test_documented_example_passes_and_warns_about_the_uncovered_platform_host(tmp_path):
    done = _validate(tmp_path, _example())
    assert done.returncode == 0, done.stdout
    assert "example.wordpress.com has no Search Console property" in done.stdout
    assert "on a platform domain" in done.stdout


@pytest.mark.parametrize("change, error", [
    (lambda r: r["keywords"]["groups"].pop(), "keywords.groups: must be a list of at least 3"),
    (lambda r: r["eligibility"].pop("local"), "eligibility.local: give `eligible`"),
    (lambda r: r["properties"][0].update(search_console="yes"), "properties[0].search_console"),
    (lambda r: r["pages"]["groups"][0].update(host="other.example"), "give `host` as one of the listed properties"),
    (lambda r: r["search_competitors"][0].update(groups=["Unknown group"]), "are not keyword groups"),
    (lambda r: r.update(maturity="huge"), "maturity: 'huge' must be one of"),
    (lambda r: r["baseline"]["unmeasured"].append({"what": "field data"}), "give `what` and `reason`"),
    (lambda r: r.update(as_of="last week"), "as_of: give the research date"),
])
def test_invalid_foundation_names_the_field_to_fix(tmp_path, change, error):
    record = _example()
    change(record)
    done = _validate(tmp_path, record)
    assert done.returncode == 1
    assert error in done.stdout


def test_missing_files_fail(tmp_path):
    done = _validate(tmp_path, None, narrative=False)
    assert done.returncode == 1
    assert "research/search.md: missing" in done.stdout and "foundation.yaml: missing" in done.stdout
