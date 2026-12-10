"""Onboarding runs as a Kanban card graph: the board script's shape, idempotency, slot cards and config merges.

A fake ``hermes`` on PATH stores cards in a JSON file, so the real script runs unchanged offline. Like the
real Kanban fence, it refuses every call from a card worker's commands (``HERMES_DELEGATED_CHILD_CONTEXT``).
"""

import json
import os
import re
from pathlib import Path
import stat
import subprocess
import sys
from threading import Thread
from types import SimpleNamespace
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pytest
from ruamel.yaml import YAML

from tools.skills_sync import sync_skills
from tools.skills_tool import skill_view

FAKE_HERMES = r'''#!PYTHON
import json, os, sys
if sys.argv[1:3] == ["--run-module", "hermes_cli.oma_campaigns"]:
    os.execv(sys.executable, [sys.executable, "-m", sys.argv[2], *sys.argv[3:]])
if sys.argv[1].startswith("--"):
    print(f"hermes: unsupported launcher option {sys.argv[1]}", file=sys.stderr); sys.exit(2)
if os.environ.get("HERMES_DELEGATED_CHILD_CONTEXT"):
    print("kanban: delegate_task child contexts cannot mutate Kanban tasks or boards", file=sys.stderr); sys.exit(1)
state_path = os.environ["FAKE_KANBAN_STATE"]
state = json.load(open(state_path)) if os.path.exists(state_path) else {"boards": [], "tasks": []}
args = sys.argv[1:]
if args[0] == "cron":
    state.setdefault("cron", []).append(args[1:]); json.dump(state, open(state_path, "w"))
    if args[1] == "create":
        print("Created job: \x1b[33mjob_1\x1b[0m")
    sys.exit(0)
assert args[0] == "kanban"
args = args[1:]
if args[:2] == ["boards", "list"]:
    print(json.dumps([{"slug": slug} for slug in state["boards"]])); sys.exit(0)
if args[:2] == ["boards", "create"]:
    if args[2] not in state["boards"]:
        state["boards"].append(args[2]); json.dump(state, open(state_path, "w"))
    sys.exit(0)
assert args[0] == "--board"
args = args[2:]
verb, rest = args[0], args[1:]
def opt(name, many=False):
    found = [rest[i + 1] for i, a in enumerate(rest) if a == name]
    return found if many else (found[0] if found else None)
if verb == "create":
    key = opt("--idempotency-key")
    for task in state["tasks"]:
        if key and task["key"] == key:
            print(json.dumps(task)); sys.exit(0)
    task = {"id": f"t_{len(state['tasks']) + 1}", "title": rest[0], "key": key, "idempotency_key": key, "created_by": opt("--created-by"),
            "status": "todo", "parents": opt("--parent", True), "skills": opt("--skill", True),
            "model_override": opt("--model"), "body": open(opt("--body-file")).read(),
            "user_summary": opt("--user-summary")}
    state["tasks"].append(task)
    json.dump(state, open(state_path, "w"))
    print(json.dumps(task))
elif verb == "list":
    print(json.dumps([{k: v for k, v in t.items() if k not in ("key", "events")} for t in state["tasks"]]))
elif verb == "show":
    task = next(t for t in state["tasks"] if t["id"] == rest[0])
    print(json.dumps({"task": {k: v for k, v in task.items() if k not in ("key", "events")},
                      "events": task.get("events", [])}))
'''


@pytest.fixture
def board(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    sync_skills(quiet=True)
    skill = Path(json.loads(skill_view("oma/oma-onboarding"))["skill_dir"])
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    fake = bin_dir / "hermes"
    fake.write_text(FAKE_HERMES.replace("PYTHON", sys.executable))
    fake.chmod(fake.stat().st_mode | stat.S_IEXEC)
    state = tmp_path / "kanban.json"
    env = {**os.environ, "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}", "FAKE_KANBAN_STATE": str(state),
           "PYTHONPATH": str(Path(__file__).resolve().parents[2])}
    home = tmp_path / "home"
    (home / "oma" / "brand").mkdir(parents=True)

    def cli(*args, worker=True):
        """Run board.py; ``worker`` runs it the way a card worker does, behind the Kanban fence."""
        fence = {"HERMES_DELEGATED_CHILD_CONTEXT": str(tmp_path)} if worker else {}
        return subprocess.run([sys.executable, str(skill / "scripts" / "board.py"), *args], capture_output=True,
                              text=True, env={**env, "HERMES_HOME": str(home), **fence}, check=False)

    def run(*args, worker=True):
        done = cli(*args, worker=worker)
        assert done.returncode == 0, done.stderr
        return done.stdout

    def tasks():
        return {t["title"]: t for t in json.loads(state.read_text())["tasks"]}

    def finish(*titles):
        data = json.loads(state.read_text())
        for task in data["tasks"]:
            if task["title"] in titles:
                task["status"] = "done"
        state.write_text(json.dumps(data))

    def cron():
        return json.loads(state.read_text()).get("cron", [])

    return SimpleNamespace(cli=cli, run=run, tasks=tasks, home=home, finish=finish, cron=cron,
                           script=skill / "scripts" / "board.py", env=env)


def _start(run, home, *extra):
    return json.loads(run("start", str(home), "--url", "https://brand.example/", *extra, worker=False))


def _write(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data))


REQUIRED_WORKSTREAMS = {
    "technical": ("page-speed", "crawl-index", "rendering", "structured-data", "architecture", "monitoring"),
    "content": ("keyword-map", "commercial-pages", "new-content", "refresh-consolidation", "internal-links"),
    "ai-search": ("question-set", "citation-baseline", "source-gaps", "eligibility", "answer-assets",
                  "entity-consistency", "resample"),
    "authority": ("mentions-baseline", "link-targets", "link-gap", "unlinked-mentions", "listings", "reviews-profiles"),
    "local": ("profile-audit", "nap-consistency", "location-pages", "reviews", "map-sampling"),
}


def _workstreams(area: str) -> dict:
    """Every required workstream of an area, selected."""
    return {name: "selected" for name in REQUIRED_WORKSTREAMS[area]}


def _scoped(cid: str, deliverable: str = "Audit the public pages.") -> dict:
    return {"id": cid, "name": cid.replace("-", " ").title(), "description": deliverable,
            "agents": ["orchestrator", "publisher"],
            "execution": {"first_deliverable": deliverable, "evidence": ["research/search.md"], "writes": []}}


@pytest.mark.platforms("posix")
def test_brand_core_validates_with_bundled_launcher_interface(board):
    brand = "oma/brand/brand config.yaml"
    _write(board.home / brand, {"id": "brand", "name": "Brand", "description": "A test brand."})
    helper = board.script.parents[2] / "oma-campaigns" / "scripts" / "campaign.py"
    result = subprocess.run(
        [sys.executable, str(helper), "validate", "brand", brand],
        cwd=board.home, env={**board.env, "HERMES_HOME": str(board.home)},
        capture_output=True, text=True, timeout=30, check=False,
    )
    assert result.returncode == 0, result.stderr
    assert json.loads(result.stdout) == {"kind": "brand", "valid": True}


def _parents(cards):
    ids = {t["id"]: t["title"] for t in cards.values()}
    return lambda title: {ids[p] for p in cards[title]["parents"]}


@pytest.fixture
def workspace_onboarding(tmp_path, monkeypatch):
    from hermes_cli.oma_workspace.server import WorkspaceHTTPServer

    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    monkeypatch.setenv("HERMES_KANBAN_HOME", str(tmp_path))
    key = "a" * 64
    with WorkspaceHTTPServer(("127.0.0.1", 0), tmp_path / "oma", key) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()

        def request(suffix="", payload=None, status=200, authorized=True):
            headers = {"Authorization": f"Bearer {key}"} if authorized else {}
            if payload is not None:
                headers["Content-Type"] = "application/json"
            command = Request(f"http://127.0.0.1:{server.server_port}/workspace/onboarding{suffix}",
                              data=None if payload is None else json.dumps(payload).encode(), headers=headers)
            try:
                with urlopen(command, timeout=70) as reply:
                    assert reply.status == status
                    return json.load(reply)
            except HTTPError as error:
                with error:
                    assert error.code == status
                    return json.load(error)

        try:
            yield request
        finally:
            server.shutdown()
            thread.join()


@pytest.mark.platforms("posix")
def test_start_builds_the_first_stage_and_waits_without_scheduling_anything(board):
    run, tasks, home = board.run, board.tasks, board.home
    _start(run, home)
    first = tasks()
    _start(run, home)
    assert tasks().keys() == first.keys(), "a second start returns the same cards"

    parents = _parents(first)
    assert len(first) == 5 and first["Brand: website, channels, integrations, docs"]["parents"] == []
    assert "board.py" in first["Strategy: playbook and campaigns"]["body"]
    assert parents("Brand: search foundation") == {"Brand: website, channels, integrations, docs"}
    assert parents("Strategy: playbook and campaigns") == {
        "Brand: website, channels, integrations, docs", "Brand: market research", "Brand: search foundation",
        "Creatives: the brand's own posts and summary"}
    search = first["Brand: search foundation"]["body"]
    assert "validate_search.py" in search and not re.search(r"\{[a-z_]+\}", search), "every placeholder is rendered"
    assert not [title for title in first if "ompetitor" in title or "epository" in title]
    own = first["Creatives: the brand's own posts and summary"]["body"]
    assert "--defer" in own and "{" not in own
    assert board.cron() == []

    board.finish(*first)
    status = json.loads(run("status", str(home), worker=False))
    assert status["stage"] == "first" and status["awaiting_confirmation"] is True


@pytest.mark.platforms("posix")
def test_start_from_a_description_when_there_is_no_link(board):
    """Someone without a website starts from their own words; brand core is told to find the site first."""
    run, tasks, home = board.run, board.tasks, board.home
    words = home / "description.txt"
    words.write_text("  We bake {sourdough} in Patan and sell it on Instagram as @patanloaf.  ", encoding="utf-8")
    json.loads(run("start", str(home), "--description-file", str(words), worker=False))
    brand = tasks()["Brand: website, channels, integrations, docs"]["body"]
    assert "We bake {sourdough} in Patan and sell it on Instagram as @patanloaf." in brand
    assert "Source URL" not in brand and "web_search" in brand and "not_found" in brand
    assert len(tasks()) == 5
    status = json.loads(run("status", str(home), worker=False))
    assert status["url"] is None and status["description"].startswith("We bake")

    other = home / "other.txt"
    other.write_text("A different business.", encoding="utf-8")
    refused = board.cli("start", str(home), "--description-file", str(other), worker=False)
    assert refused.returncode != 0 and "another onboarding" in (refused.stderr + refused.stdout)
    json.loads(run("start", str(home), "--description-file", str(words), worker=False))
    assert len(tasks()) == 5, "the same description starts the same board again"


@pytest.mark.platforms("posix")
def test_start_from_files_alone_or_with_a_link(board):
    """Files the user gave are listed on brand core, which reads them first; with no link it finds the site too."""
    run, tasks, home = board.run, board.tasks, board.home
    deck = home / "uploads" / "deck.pdf"
    deck.parent.mkdir()
    deck.write_bytes(b"%PDF-")
    missing = board.cli("start", str(home), "--file", str(home / "uploads" / "gone.pdf"), worker=False)
    assert missing.returncode != 0 and "files that exist" in missing.stderr + missing.stdout
    assert board.cli("start", str(home), worker=False).returncode != 0, "start needs a link, a description or a file"
    json.loads(run("start", str(home), "--file", str(deck), worker=False))
    brand = tasks()["Brand: website, channels, integrations, docs"]["body"]
    assert f"- {deck.resolve()}" in brand and "only the files below" in brand and "web_search" in brand
    assert json.loads(run("status", str(home), worker=False))["files"] == [str(deck.resolve())]
    other = board.cli("start", str(home), "--url", "https://brand.example/", "--file", str(deck), worker=False)
    assert other.returncode != 0 and "another onboarding" in other.stderr + other.stdout


@pytest.mark.platforms("posix")
def test_a_link_with_files_names_both_on_brand_core(board):
    run, tasks, home = board.run, board.tasks, board.home
    logo = home / "logo.png"
    logo.write_bytes(b"\x89PNG")
    _start(run, home, "--file", str(logo))
    brand = tasks()["Brand: website, channels, integrations, docs"]["body"]
    assert "Source URL: https://brand.example/" in brand and f"- {logo.resolve()}" in brand and "vision_analyze" in brand
    assert "only the files" not in brand


@pytest.mark.platforms("posix")
def test_status_gives_the_saved_url_and_each_blocked_cards_own_reason(board):
    """A retry of ``start`` needs the saved URL, and a worker's block reason is not a dispatch failure."""
    run, home = board.run, board.home
    _start(run, home)
    kanban = Path(board.env["FAKE_KANBAN_STATE"])
    data = json.loads(kanban.read_text())
    market = next(t for t in data["tasks"] if t["key"] == "onboarding:market")
    market.update(status="blocked", events=[
        {"kind": "blocked", "payload": {"reason": "An earlier reason."}}, {"kind": "unblocked", "payload": {}},
        {"kind": "blocked", "payload": {"reason": "The market report site asks for a login."}}])
    kanban.write_text(json.dumps(data))

    status = json.loads(run("status", str(home), worker=False))
    cards = {card["key"]: card for card in status["cards"]}
    assert status["url"] == "https://brand.example/"
    assert cards["market"]["block_reason"] == "The market report site asks for a login."
    assert cards["brand-core"]["block_reason"] is None


@pytest.mark.platforms("posix")
def test_workspace_starts_a_real_board_and_confirms_only_after_research(tmp_path, monkeypatch, workspace_onboarding):
    from hermes_cli.oma_workspace import onboarding

    monkeypatch.setattr(onboarding, "project_python", lambda _root: Path(sys.executable))
    sync_skills(quiet=True)
    script = Path(json.loads(skill_view("oma/oma-onboarding"))["skill_dir"]) / "scripts/board.py"
    checkout = Path(__file__).resolve().parents[2]
    launcher = tmp_path / "hermes"
    launcher.write_text(
        f"#!{sys.executable}\n"
        "import os, sys\n"
        "os.execv(sys.executable, [sys.executable, '-m', 'hermes_cli.main', *sys.argv[1:]])\n"
    )
    launcher.chmod(0o700)
    monkeypatch.setenv("PATH", f"{tmp_path}{os.pathsep}{os.environ['PATH']}")
    monkeypatch.setenv("PYTHONPATH", str(checkout))

    def run(*args):
        result = subprocess.run(args, text=True, capture_output=True, check=False)
        assert result.returncode == 0, result.stderr or result.stdout
        return json.loads(result.stdout)

    board = (sys.executable, str(script))
    home = str(tmp_path)
    assert run(*board, "status", home)["cards"] == []
    request = workspace_onboarding
    assert request(authorized=False, status=401)["message"]
    assert request()["state"] == "missing"
    assert request("/start", {"url": "file:///etc/passwd"}, status=422)["message"]
    link = {"url": "https://brand.example/"}
    started = request("/start", link)
    cards = {card["key"]: card for card in run(*board, "status", home)["cards"]}
    saved = {task["id"]: task for task in run(str(launcher), "kanban", "--board", "oma-onboarding", "list", "--json")}
    brand = saved[cards["brand-core"]["id"]]
    assert all(saved[card["id"]].get("user_summary") for card in cards.values())
    assert link["url"] in brand["body"] and link["url"] not in brand["user_summary"]
    assert cards["brand-core"]["status"] == "ready"
    assert cards["playbook"]["status"] == "todo"
    assert request("/start", link) == started
    assert request("/start", {"url": "https://other.example/"}, status=409)["message"]
    assert request("/start", {"description": "A bakery in Patan."}, status=409)["message"]
    assert request("/start", {"url": "https://brand.example/", "description": "x"}, status=422)["message"]
    assert "no longer available" in request("/start", {"url": "https://brand.example/", "files": ["0" * 16]}, status=422)["message"]
    assert request("/start", {"files": []}, status=422)["message"]
    assert "isn’t ready" in request("/confirm", {}, status=409)["message"]
    assert request("/confirm", {"startCampaigns": "false"}, status=422)["message"]

    plan = tmp_path / "campaigns.yaml"
    _write(plan, {"campaigns": [{"id": "search", "name": "Search", "description": "Capture search intent.",
                                 "agents": ["orchestrator", "publisher"]}]})
    run(*board, "campaigns", home, str(plan))
    subprocess.run(
        [str(launcher), "kanban", "--board", "oma-onboarding", "complete", *[c["id"] for c in cards.values()],
         "--result", "Research and plan saved."],
        capture_output=True, check=True,
    )
    assert run(*board, "status", home)["awaiting_confirmation"]
    reviewed = request()
    assert reviewed["campaignIds"] == ["search"] and not reviewed["confirmed"]
    assert request("/changes", {"text": " "}, status=400)["message"]
    assert request("/changes", {"text": "Lead with email.", "author": "x"}, status=422)["message"]
    revised = request("/changes", {"text": "Lead with email."})
    assert "plan-revision-1" in {card["key"] for card in revised["cards"]}
    revision = {card["key"]: card["id"] for card in run(*board, "status", home)["cards"]}["plan-revision-1"]
    assert "being revised" in request("/confirm", {}, status=409)["message"]
    subprocess.run(
        [str(launcher), "kanban", "--board", "oma-onboarding", "complete", revision,
         "--result", "Plan revised."],
        capture_output=True, check=True,
    )
    assert request("/confirm", {"startCampaigns": True}, status=422)["message"]
    assert request()["confirmed"] is False
    confirmed = request("/confirm", {})
    assert confirmed["confirmed"] and not confirmed["provisioningComplete"]
    assert confirmed["startCampaigns"] is False
    assert {"visuals", "design-system", "playbook-refresh", "campaign-1"} <= {
        card["key"] for card in confirmed["cards"]
    }
    saved = run(str(launcher), "kanban", "--board", "oma-onboarding", "list", "--json")
    assert all(task.get("user_summary") and task["user_summary"] != task["body"] for task in saved)
    assert {task["id"] for task in saved} >= {card["id"] for card in cards.values()}
    assert request("/confirm", {"startCampaigns": False}) == confirmed
    assert run(*board, "provision", home, "--when-ready")["waiting"]


@pytest.mark.platforms("posix")
def test_confirm_adds_the_deferred_stage_once_and_schedules_provisioning(board):
    run, tasks, home = board.run, board.tasks, board.home
    _start(run, home, "--synthesis-model", "strong/model")
    plan = home / "plan.yaml"
    _write(plan, {"campaigns": [{"id": "search", "name": "Search", "description": "Capture search intent.",
                                 "agents": ["orchestrator", "publisher"]}]})
    run("campaigns", str(home), str(plan))
    board.finish(*tasks())
    run("confirm", str(home), worker=False)
    cards = tasks()
    run("confirm", str(home), worker=False)
    assert tasks().keys() == cards.keys() and len(board.cron()) == 1, "a second confirm adds nothing"

    parents = _parents(cards)
    assert len(cards) == 13 and not [title for title in cards if "ompetitor" in title or " ads" in title]
    assert parents("Brand: design system") == {"Brand: screenshots and visual assets",
                                               "Creatives: the brand's own posts and summary"}
    assert parents("Strategy: playbook refresh") == {"Strategy: playbook and campaigns", "Brand: design system"}
    assert parents("Campaign 5: agents and plan") == {"Strategy: playbook refresh"}
    assert cards["Strategy: playbook refresh"]["model_override"] == "strong/model"
    create = board.cron()[0]
    assert create[:2] == ["create", "every 10m"] and "--no-agent" in create
    assert "--when-ready" in (home / "scripts" / create[create.index("--script") + 1]).read_text()
    assert json.loads(run("status", str(home), worker=False))["stage"] == "confirmed"


@pytest.mark.platforms("posix")
def test_competitor_research_joins_only_on_request_and_fills_its_slots_behind_the_fence(board):
    cli, run, tasks, home = board.cli, board.run, board.tasks, board.home
    assert cli("competitors", str(home), worker=False).returncode != 0, "it needs a started board"
    _start(run, home)
    added = json.loads(run("competitors", str(home), worker=False))["cards"]
    cards = tasks()
    assert json.loads(run("competitors", str(home), worker=False))["cards"] == [], "a second request adds nothing"
    assert tasks().keys() == cards.keys() and board.cron() == []
    parents = _parents(cards)
    assert len(added) == 12 and not [title for title in cards if title.endswith(" ads")], "ads are their own stage"
    assert parents("Competitors: discover, score and tier") == {"Brand: website, channels, integrations, docs"}
    assert parents("Creatives: competitor 3 posts and summary") == {"Competitor 3: profile and teardown"}
    assert parents("Competitors: landscape") >= {
        "Creatives: competitor 5 posts and summary", "Competitor 5: profile and teardown",
        "Creatives: the brand's own posts and summary"}

    brand = home / "oma/brand"
    direct = lambda ident, depth="full": {"id": ident, "name": ident.title(), "tier": "direct", "depth": depth}
    for index in ({"competitors": [direct(f"c{n}") for n in range(6)]},
                  {"competitors": [direct("gamma"), {"id": "canva", "tier": "indirect", "depth": "light"}]},
                  {"competitors": [direct(f"c{n}", "index_only") for n in range(31)]},
                  {"competitors": [direct("gamma")], "references": [{"id": "notion"}]}):
        _write(brand / "research/competitors/index.yaml", index)
        assert cli("slots", str(home)).returncode != 0, index
    (brand / "research/competitors/gamma").mkdir(parents=True)
    (brand / "research/competitors/gamma/profile.md").write_text("# Gamma\n")
    _write(brand / "research/competitors/index.yaml", {"competitors": [direct(i) for i in ("gamma", "pitch", "tome")]})
    assert json.loads(run("slots", str(home)))["new_profiles"] == ["pitch", "tome"]
    assert "Pitch" in run("brief", str(home), "competitor-1") and "Tome" in run("brief", str(home), "competitor-2")
    assert "slot is empty" in run("brief", str(home), "competitor-3")
    posts = run("brief", str(home), "creatives-competitor-1-posts")
    assert "Gamma" in posts and "--defer" in posts
    assert "slot is empty" in run("brief", str(home), "creatives-competitor-4-posts")


@pytest.mark.platforms("posix")
def test_one_ads_request_collects_the_brands_and_the_researched_competitors_ads(board):
    run, tasks, home = board.run, board.tasks, board.home
    _start(run, home)
    own = json.loads(run("ads", str(home), worker=False))["cards"]
    assert [card["title"] for card in own] == ["Creatives: the brand's own ads"], "no competitors researched yet"

    research = [card["title"] for card in json.loads(run("competitors", str(home), worker=False))["cards"]]
    assert not [title for title in research if title.endswith(" ads")], "competitor research never collects ads"
    again = [card["title"] for card in json.loads(run("ads", str(home), worker=False))["cards"]]
    assert "Creatives: competitor 2 ads" in again and "Competitors: landscape with ads" in again
    assert "Creatives: the brand's own ads" not in again, "a repeated request adds only what is new"

    cards = tasks()
    parents = _parents(cards)
    assert parents("Creatives: competitor 2 ads") == {"Creatives: competitor 2 posts and summary", "Competitors: landscape"}
    assert parents("Competitors: landscape with ads") == {
        "Creatives: the brand's own ads", *(f"Creatives: competitor {n} ads" for n in range(1, 6))}
    assert "replaces the deferred records" in cards["Creatives: the brand's own ads"]["body"]
    assert all(task["user_summary"] and task["user_summary"] != task["body"] for task in cards.values())
    assert json.loads(run("ads", str(home), worker=False))["cards"] == []
    assert json.loads(run("status", str(home), worker=False))["requested"] == ["competitors", "ads"]


@pytest.mark.platforms("posix")
def test_ads_requested_with_competitor_research_on_the_board_collect_both_at_once(board):
    run, home = board.run, board.home
    _start(run, home)
    run("competitors", str(home), worker=False)
    added = [card["title"] for card in json.loads(run("ads", str(home), worker=False))["cards"]]
    assert {"Creatives: the brand's own ads", "Creatives: competitor 5 ads", "Competitors: landscape with ads"} <= set(added)


@pytest.mark.platforms("posix")
def test_the_playbook_saves_named_campaigns_as_drafts_that_the_job_installs_once_enriched(board):
    cli, run, home = board.cli, board.run, board.home
    _start(run, home)
    plan = home / "plan.yaml"
    _write(plan, {"campaigns": [{"id": "seo", "name": "Search", "description": "Capture search intent.",
                                 "agents": ["orchestrator", "writer", "publisher"]},
                                {"id": "community", "name": "Community", "description": "Grow the Discord.",
                                 "agents": ["orchestrator", "responder", "publisher"]}]})
    for bad in ({"campaigns": [{"id": "seo", "name": "Search", "description": "x", "agents": ["orchestrator", "writer"]}]},
                {"campaigns": [{"id": "Bad_ID", "name": "x", "description": "x", "agents": ["orchestrator", "publisher"]}]}):
        _write(home / "bad.yaml", bad)
        assert cli("campaigns", str(home), str(home / "bad.yaml")).returncode != 0, bad
    drafts = json.loads(run("campaigns", str(home), str(plan)))["drafts"]
    assert drafts[1]["agents"] == ["community__orchestrator", "community__responder", "community__publisher"]
    record = YAML(typ="safe").load((home / "oma/campaigns/seo/config.yaml").read_text())
    assert record == {"id": "seo", "name": "Search", "description": "Capture search intent.",
                      "orchestrator": "seo__orchestrator", "agents": ["seo__orchestrator", "seo__writer", "seo__publisher"]}

    board.finish(*board.tasks())
    run("confirm", str(home), worker=False)
    assert "agents and plan for `community`" in run("brief", str(home), "campaign-2")
    assert "slot is empty" in run("brief", str(home), "campaign-3")
    assert "Campaign 1: agents and plan" in json.loads(
        run("provision", str(home), "--when-ready", worker=False))["waiting"]
    board.finish(*(f"Campaign {n}: agents and plan" for n in range(1, 6)))
    done = json.loads(run("provision", str(home), "--when-ready", worker=False))
    assert [(c["id"], c["state"]) for c in done["campaigns"]] == [("seo", "draft"), ("community", "draft")]
    assert "did not enrich" in done["campaigns"][0]["error"] and done["complete"] is False
    assert board.cron()[-1] == ["remove", "job_1"], "one attempt ends the job; the session reruns provision"

    # The cron job runs provision without HERMES_HOME; the campaign helper must still read this home.
    (home / "oma/staging").mkdir(parents=True)
    (home / "oma/staging/seo.yaml").write_text((home / "oma/campaigns/seo/config.yaml").read_text())
    elsewhere = board.home.parent / "elsewhere"
    done = subprocess.run([sys.executable, str(board.script), "provision", str(home)], capture_output=True, text=True,
                          env={**board.env, "HERMES_HOME": str(elsewhere)}, check=False)
    seo = json.loads(done.stdout)["campaigns"][0]
    assert str(elsewhere) not in seo.get("error", ""), seo


@pytest.mark.platforms("posix")
def test_scoped_proposal_passes_only_its_own_execution_plan_to_each_card(board):
    home = board.home
    plan = home / "plan.yaml"
    scoped = [
        {"id": "content-search", "name": "Content and AI Search", "description": "Improve buyer guides.",
         "agents": ["orchestrator", "writer", "publisher"], "execution": {
             "first_deliverable": "Refresh the guide and establish a citation baseline.",
             "evidence": ["research/market.md"],
             "writes": ["url:https://brand.example/guides/title:content"], "depends_on_campaigns": []}},
        {"id": "map-discovery", "name": "Map Discovery", "description": "Audit the local location.",
         "agents": ["orchestrator", "analyst", "publisher"], "execution": {
             "first_deliverable": "Report inconsistencies in the public location listings.",
             "evidence": ["https://brand.example/locations"], "writes": []}},
    ]
    _write(plan, {"campaigns": scoped})

    drafts = json.loads(board.run("campaigns", str(home), str(plan)))["drafts"]
    assert [draft["id"] for draft in drafts] == ["content-search", "map-discovery"]
    content = board.run("brief", str(home), "campaign-1")
    local = board.run("brief", str(home), "campaign-2")
    assert scoped[0]["execution"]["writes"][0] in content
    assert scoped[1]["execution"]["first_deliverable"] in local
    assert scoped[1]["execution"]["first_deliverable"] not in content
    assert scoped[0]["execution"]["writes"][0] not in local
    local_config = home / "oma/campaigns/map-discovery/config.yaml"
    assert "execution" not in YAML(typ="safe").load(local_config.read_text())


@pytest.mark.platforms("posix")
@pytest.mark.parametrize("scope_change, error", [
    ({"writes": ["url:https://brand.example/guides/title:content"]}, "already assigned to content-search"),
    ({"depends_on_campaigns": ["content-search"]}, "`execution.depends_on_campaigns` must be empty"),
    ({"evidence": []}, "give `execution.evidence` as a list of sources"),
    ({"first_deliverable": " "}, "give an independent `execution.first_deliverable`"),
    ({"writes": "profile:abc"}, "give `execution.writes` as a list"),
])
def test_invalid_execution_scope_does_not_save_partial_drafts(board, scope_change, error):
    home = board.home
    plan = home / "plan.yaml"
    _write(plan, {"campaigns": [
        {"id": "content-search", "name": "Content Search", "description": "Improve buyer guides.",
         "agents": ["orchestrator", "writer", "publisher"], "execution": {
             "first_deliverable": "Refresh the guide.", "evidence": ["research/market.md"],
             "writes": ["url:https://brand.example/guides/title:content"]}},
        {"id": "answer-source", "name": "Answer Sources", "description": "Improve AI sources.",
         "agents": ["orchestrator", "researcher", "publisher"], "execution": {
             "first_deliverable": "Draft a benchmark.", "evidence": ["research/market.md"], "writes": [],
             **scope_change}},
    ]})

    result = board.cli("campaigns", str(home), str(plan))
    assert result.returncode != 0
    assert error in result.stderr
    assert not (home / "oma/campaigns").exists()


@pytest.mark.platforms("posix")
def test_search_priority_requires_independent_campaigns_without_write_access(board):
    home = board.home
    plan = home / "plan.yaml"
    scoped = [
        {"id": cid, "name": name, "description": deliverable, "agents": ["orchestrator", "publisher"],
         "execution": {"first_deliverable": deliverable, "evidence": ["research/market.md"], "writes": []}}
        for cid, name, deliverable in (
            ("buyer-guides", "Buyer guides and AI citations", "Draft a comparison refresh and sample its AI citations."),
            ("store-release-checks", "Store release checks", "Audit public product page canonicals and rendering."),
            ("proof-and-press", "Proof and press", "Verify prospects and prepare a press evidence checklist."),
        )
    ]
    coverage = {
        "content": {"campaign": "buyer-guides", "rationale": "Search demand is comparison-led.",
                    "workstreams": _workstreams("content")},
        "technical": {"rationale": "Repository access is unavailable."},
        "authority": {"rationale": "The store is prelaunch."},
        "ai-search": {"campaign": "buyer-guides", "rationale": "The same comparison pages need citation sampling.",
                      "workstreams": _workstreams("ai-search")},
        "local": {"rationale": "The store sells online and has no customer-facing locations."},
    }
    proposal = {"campaigns": scoped[:1], "seo": {"priority": True, "tier": "standard", "coverage": coverage}}
    command = ("campaigns", str(home), str(plan), "--require-seo-coverage")
    _write(plan, proposal)
    refused = board.cli(*command)
    assert refused.returncode != 0
    assert "Assign technical to its own campaign" in refused.stderr
    assert "Assign authority to its own campaign" in refused.stderr
    assert not (home / "oma/campaigns").exists()

    proposal["campaigns"] = scoped
    coverage["technical"].update(campaign="buyer-guides", workstreams=_workstreams("technical"))
    coverage["authority"].update(campaign="proof-and-press", workstreams=_workstreams("authority"))
    _write(plan, proposal)
    refused = board.cli(*command)
    assert refused.returncode != 0
    assert "AI Search may share the Content campaign" in refused.stderr
    assert not (home / "oma/campaigns").exists()

    coverage["technical"] = {"campaign": "store-release-checks", "rationale": "The storefront is public.",
                             "workstreams": _workstreams("technical")}
    coverage["authority"]["rationale"] = "Public prospect research can start before outreach."
    content_geo = coverage["ai-search"].pop("campaign")
    _write(plan, proposal)
    refused = board.cli(*command)
    assert refused.returncode != 0
    assert "Assign AI Search" in refused.stderr
    assert not (home / "oma/campaigns").exists()

    coverage["ai-search"]["campaign"] = content_geo
    _write(plan, proposal)
    drafts = json.loads(board.run(*command))["drafts"]
    assert [draft["id"] for draft in drafts] == [campaign["id"] for campaign in scoped]
    saved = YAML(typ="safe").load((home / "oma/brand/.onboarding.yaml").read_text())
    assert saved["seo_coverage"] == proposal["seo"]


@pytest.mark.platforms("posix")
def test_automatic_proposal_records_search_decision_even_when_search_is_secondary(board):
    home = board.home
    plan = home / "plan.yaml"
    proposal = {"campaigns": [
        {"id": "community", "name": "Community", "description": "Help existing members.",
         "agents": ["orchestrator", "publisher"]},
    ]}
    command = ("campaigns", str(home), str(plan), "--require-seo-coverage")
    _write(plan, proposal)
    refused = board.cli(*command)
    assert refused.returncode != 0
    assert "seo.priority" in refused.stderr
    assert not (home / "oma/campaigns").exists()

    proposal["seo"] = {"priority": False, "coverage": {
        area: {"rationale": "The current goal is retention among existing customers."}
        for area in ("content", "technical", "authority", "ai-search", "local")}}
    _write(plan, proposal)
    assert [draft["id"] for draft in json.loads(board.run(*command))["drafts"]] == ["community"]


@pytest.mark.platforms("posix")
def test_unquoted_text_cut_at_a_comma_is_refused_before_anything_is_saved(board):
    """YAML splits an unquoted `{reason: a, b c}` at the comma into a stray key and loads it without an error."""
    home = board.home
    plan = home / "plan.yaml"
    coverage = {area: {"rationale": "Search is secondary to retention."}
                for area in ("technical", "authority", "ai-search", "local")}
    coverage["content"] = {"campaign": "search", "rationale": "Comparison pages bring qualified visitors.",
                           "workstreams": {**_workstreams("content"), "refresh-consolidation": "REASON"}}
    proposal = {"campaigns": [_scoped("search")], "seo": {"priority": False, "tier": "lean", "coverage": coverage}}
    command = ("campaigns", str(home), str(plan), "--require-seo-coverage")
    unquoted = ("{decision: deferred, reason: The brand has no approved case studies, testimonials or published "
                "customer results that a journalist or a podcast host could cite in a story about the product}")
    plan.write_text(json.dumps(proposal).replace('"REASON"', unquoted))
    refused = board.cli(*command)
    assert refused.returncode != 0
    assert "double quotes" in refused.stderr
    assert not (home / "oma/campaigns").exists() and not (home / "oma/brand/.onboarding.yaml").exists()

    quoted = unquoted.replace("reason: The", 'reason: "The').replace("product}", 'product"}')
    plan.write_text(json.dumps(proposal).replace('"REASON"', quoted))
    assert [draft["id"] for draft in json.loads(board.run(*command))["drafts"]] == ["search"]
    saved = YAML(typ="safe").load((home / "oma/brand/.onboarding.yaml").read_text())
    reason = saved["seo_coverage"]["coverage"]["content"]["workstreams"]["refresh-consolidation"]["reason"]
    assert reason.startswith("The brand") and reason.endswith("about the product")


@pytest.mark.platforms("posix")
def test_confirm_recovers_saved_review_without_rerunning_research(board):
    home = board.home
    result = subprocess.run(
        ["hermes", "kanban", "boards", "create", "oma-onboarding"], env=board.env, check=True,
    )
    assert result.returncode == 0
    titles = {"brand-core": "Brand profile", "market": "Market research", "creatives-own": "Own social posts",
              "playbook": "Playbook and campaign drafts"}
    body = home / "placeholder.md"
    body.write_text("")
    for key, title in titles.items():
        subprocess.run(
            ["hermes", "kanban", "--board", "oma-onboarding", "create", title,
             "--created-by", "oma-onboarding", "--idempotency-key", f"onboarding:{key}", "--body-file", str(body)],
            env=board.env, check=True, capture_output=True,
        )
    board.finish(*titles.values())
    _write(home / "oma/brand/config.yaml", {"website": {"url": "https://brand.example/"}})
    _write(home / "oma/playbook/config.yaml", {"id": "brand", "name": "Brand", "description": "The strategy.",
                                              "strategy": "Capture search intent."})
    record = home / "oma/campaigns/search/config.yaml"
    _write(record, {"id": "search", "name": "Search", "description": "Capture search intent.",
                    "orchestrator": "search__orchestrator", "agents": ["search__orchestrator", "search__publisher"],
                    "installation_state": "installed", "lifecycle_state": "paused"})
    prior = record.read_text()
    assert json.loads(board.run("status", str(home), worker=False))["awaiting_confirmation"]
    assert json.loads(board.run("confirm", str(home), worker=False))["provisioning_job"]
    assert board.tasks()["Brand: screenshots and visual assets"]["parents"] == [board.tasks()["Brand profile"]["id"]]
    assert "already has an installed campaign" in board.run("brief", str(home), "campaign-1")
    assert record.read_text() == prior


def test_parallel_cards_merge_their_own_config_keys(board):
    run, home = board.run, board.home
    config = home / "oma/brand/config.yaml"
    fragment = home / "core.yaml"
    fragment.write_text("id: brand\nresearch:\n  market_report: research/market.md\nchannels: {blog: {status: verified}}\n")
    run("merge-config", str(home), str(fragment))  # the first merge creates the config
    fragments = {"assets.yaml": "logos: {primary: logos/a.png}\n",
                 "landscape.yaml": "research:\n  competitor_report: research/competitors.md\n"}
    for name, text in fragments.items():
        (home / name).write_text(text)
        run("merge-config", str(home), str(home / name))

    merged = YAML(typ="safe").load(config.read_text())
    assert merged["research"] == {"market_report": "research/market.md", "competitor_report": "research/competitors.md"}
    assert merged["logos"] == {"primary": "logos/a.png"} and merged["channels"]["blog"]["status"] == "verified"
    assert not (home / "oma/brand/.config.lock").exists()


def test_a_key_longer_than_a_line_is_saved_so_the_file_still_reads(board):
    """The YAML writer wrapped a long plain key onto a second line, and no YAML reader accepts that."""
    home = board.home
    key = "testimonials or published customer results that a journalist or a podcast host could cite in a story"
    fragment = home / "press.yaml"
    _write(fragment, {"research": {key: "research/press.md"}})
    board.run("merge-config", str(home), str(fragment))
    merged = YAML(typ="safe").load((home / "oma/brand/config.yaml").read_text())
    assert merged["research"] == {key: "research/press.md"}


def test_provision_uses_primary_plan_and_declared_integrations_without_a_tool_sidecar(board):
    run, home = board.run, board.home
    board.env.update(HERMES_KANBAN_HOME=str(home), HERMES_DISABLE_LAZY_INSTALLS="1")
    board.env.pop("HERMES_KANBAN_DB", None)
    board.env.pop("HERMES_KANBAN_BOARD", None)
    _start(run, home)
    proposal = home / "launch.yaml"
    _write(proposal, {"campaigns": [{"id": "prelaunch", "name": "First drop", "description": "Prepare the opt-in list.",
                                    "agents": ["orchestrator", "publisher"]}]})
    run("campaigns", str(home), str(proposal))
    record = home / "oma/campaigns/prelaunch/config.yaml"
    yaml = YAML(typ="safe")
    _write(record, {**yaml.load(record.read_text()), "integrations": ["github"], "integration_connections": {"github": None}})
    run("campaigns", str(home), str(proposal))
    draft = yaml.load(record.read_text())
    assert draft["integrations"] == ["github"] and draft["integration_connections"] == {"github": None}
    board.finish(*board.tasks())
    run("confirm", str(home), worker=False)
    board.finish(*(f"Campaign {n}: agents and plan" for n in range(1, 6)))

    staging = home / "oma/staging/prelaunch.yaml"
    state = home / "oma/brand/.onboarding.yaml"
    _write(state, {**yaml.load(state.read_text()), "require_tool_plan": True})  # An older, in-progress onboarding.
    plans = ["Audit the signup form and confirm a successful server response.",
             "Draft the welcome and launch sequence. Review the connected opt-in audience before sending."]
    _write(staging, {**draft, "model": "provider/test-model", "plans": plans,
                     "integrations": ["mailchimp", *draft["integrations"]]})
    # A connection saved from Campaign Tools after staging must survive provisioning.
    chosen = {"composio": {"source": "composio", "integrations": ["github"]}, "slack": None}
    _write(record, {**draft, "integrations": ["github", "slack"], "integration_connections": chosen})

    for role in ("orchestrator", "publisher"):
        owner = home / "oma/agents" / f"prelaunch__{role}"
        _write(owner / "config.yaml", {"id": owner.name, "campaign_id": "prelaunch", "name": role.title(),
                                        "description": "Prepare a launch sequence.",
                                        "agent": {"enabled_toolsets": ["file", "kanban"]}})
        (owner / "SOUL.md").write_text(f"Prepare launch work as the {role}.\n")
    result = json.loads(run("provision", str(home), worker=False))["campaigns"][0]
    assert result["state"] == "installed" and "error" not in result, result
    saved = yaml.load(record.read_text())
    assert saved["plans"] == plans
    assert saved["integrations"] == ["mailchimp", "github", "slack"]
    assert saved["integration_connections"] == chosen
    assert "tool_suggestions" not in saved


def test_provision_retries_job_sync_and_leaves_jobs_disabled_until_manual_resume(board):
    from cron.extra_fire import queued

    run, home = board.run, board.home
    board.env.update(HERMES_KANBAN_HOME=str(home), HERMES_DISABLE_LAZY_INSTALLS="1")
    board.env.pop("HERMES_KANBAN_DB", None)
    board.env.pop("HERMES_KANBAN_BOARD", None)
    _start(run, home)
    plan = home / "launch.yaml"
    _write(plan, {"campaigns": [
        {"id": cid, "name": cid.title(), "description": "Review search evidence.",
         "agents": ["orchestrator", "publisher"]}
        for cid in ("technical", "existing")
    ]})
    run("campaigns", str(home), str(plan))
    board.finish(*board.tasks())
    run("confirm", str(home), worker=False)

    # A pending confirmation from an earlier build must not trigger auto-start after upgrade.
    state = home / "oma/brand/.onboarding.yaml"
    yaml = YAML(typ="safe")
    _write(state, {**yaml.load(state.read_text()), "start_campaigns": True})

    records = home / "oma" / "campaigns"
    for cid in ("technical", "existing"):
        record = records / cid / "config.yaml"
        definition = {**yaml.load(record.read_text()), "model": "provider/test-model"}
        _write(home / "oma/staging/technical.yaml" if cid == "technical" else record, definition)
        for role in ("orchestrator", "publisher"):
            owner = home / "oma" / "agents" / f"{cid}__{role}"
            jobs = [{"id": "review", "prompt": "Review evidence.", "schedule": "invalid schedule"}]
            _write(owner / "config.yaml", {"id": owner.name, "campaign_id": cid, "name": role.title(),
                                            "description": "Review and deliver evidence.",
                                            "agent": {"enabled_toolsets": ["file", "kanban"]},
                                            "jobs": jobs if role == "orchestrator" else []})
            (owner / "SOUL.md").write_text(f"Work as the campaign's {role}.\n")

    prior = subprocess.run([sys.executable, "-m", "hermes_cli.oma_campaigns", "install", "existing"],
                           env={**board.env, "HERMES_HOME": str(home)}, capture_output=True, text=True, check=False)
    assert prior.returncode == 0, prior.stderr
    prior_config = (records / "existing/config.yaml").read_bytes()
    board.finish(*(f"Campaign {n}: agents and plan" for n in range(1, 6)))
    result = json.loads(run("provision", str(home), "--when-ready", worker=False))
    technical, existing = result["campaigns"]
    assert not result["complete"]
    assert technical["state"] == "installed" and technical["lifecycle"] == "paused"
    assert "invalid schedule" in technical["error"]
    assert existing["lifecycle"] == "paused" and "error" not in existing
    assert (records / "existing/config.yaml").read_bytes() == prior_config
    # "paused" in ``provisioned`` hides the failure, so status must also say why the campaign is not installed.
    errors = json.loads(run("status", str(home), worker=False))["provision_errors"]
    assert list(errors) == ["technical"] and "invalid schedule" in errors["technical"]

    owner_record = home / "oma/agents/technical__orchestrator/config.yaml"
    authored = yaml.load(owner_record.read_text())
    authored["jobs"][0]["schedule"] = "1d"
    _write(owner_record, authored)
    result = json.loads(run("provision", str(home), worker=False))
    assert result["complete"]
    assert json.loads(run("status", str(home), worker=False))["provision_errors"] == {}
    assert [item["lifecycle"] for item in result["campaigns"]] == ["paused", "paused"]
    jobs_file = home / "profiles/technical__orchestrator/cron/jobs.json"
    before = jobs_file.read_bytes()
    jobs = json.loads(before)["jobs"]
    assert len(jobs) == 1 and jobs[0]["oma_job_id"] == "review"
    assert not jobs[0]["enabled"] and not queued(jobs[0])

    assert json.loads(run("provision", str(home), worker=False))["complete"]
    assert jobs_file.read_bytes() == before
    assert (records / "existing/config.yaml").read_bytes() == prior_config

    resumed = subprocess.run(
        [sys.executable, "-m", "hermes_cli.oma_campaigns", "lifecycle", "technical", "resumed"],
        env={**board.env, "HERMES_HOME": str(home)}, capture_output=True, text=True, check=True,
    )
    assert json.loads(resumed.stdout)["state"] == "resumed"
    job = json.loads(jobs_file.read_text())["jobs"][0]
    assert job["enabled"] and queued(job)


@pytest.mark.platforms("posix")
def test_change_requests_revise_the_plan_before_confirmation(board):
    run, tasks, home = board.run, board.tasks, board.home
    _start(run, home)
    request = home / "request.json"
    _write(request, {"author": "Ana (telegram)", "text": "Drop TikTok and lead with Reddit."})
    early = board.cli("revise", str(home), "--request-file", str(request), worker=False)
    assert early.returncode != 0 and "first stage" in early.stderr

    plan = home / "plan.yaml"
    _write(plan, {"campaigns": [{"id": "social", "name": "Social", "description": "Grow the community.",
                                 "agents": ["orchestrator", "publisher"]}]})
    run("campaigns", str(home), str(plan))
    board.finish(*tasks())
    added = json.loads(run("revise", str(home), "--request-file", str(request), worker=False))
    assert [card["key"] for card in added["cards"]] == ["plan-revision-1"]
    cards = tasks()
    revision = cards["Strategy: revise the plan (1)"]
    assert _parents(cards)("Strategy: revise the plan (1)") == {"Strategy: playbook and campaigns"}
    assert "## Revision 1" in revision["body"] and "onboarding-feedback.md" in revision["body"]
    feedback = (home / "oma" / "brand" / "onboarding-feedback.md").read_text()
    assert "Requested by Ana (telegram)" in feedback and "Drop TikTok and lead with Reddit." in feedback

    # One revision at a time, and confirmation waits for it.
    busy = board.cli("revise", str(home), "--request-file", str(request), worker=False)
    assert busy.returncode != 0 and "already running" in busy.stderr
    waiting = board.cli("confirm", str(home), worker=False)
    assert waiting.returncode != 0 and "revision to finish" in waiting.stderr
    assert json.loads(run("status", str(home), worker=False))["awaiting_confirmation"] is False

    board.finish("Strategy: revise the plan (1)")
    _write(request, {"author": "Ana (telegram)", "text": "Add an email campaign."})
    run("revise", str(home), "--request-file", str(request), worker=False)
    assert _parents(tasks())("Strategy: revise the plan (2)") == {
        "Strategy: playbook and campaigns", "Strategy: revise the plan (1)"}
    board.finish("Strategy: revise the plan (2)")
    run("confirm", str(home), worker=False)
    late = board.cli("revise", str(home), "--request-file", str(request), worker=False)
    assert late.returncode != 0 and "already confirmed" in late.stderr


def _search_program(tier: str, campaigns: list[dict], owners: dict[str, str]) -> dict:
    coverage = {area: {"rationale": f"Evidence for {area}."} for area in REQUIRED_WORKSTREAMS}
    for area, cid in owners.items():
        coverage[area].update(campaign=cid, workstreams=_workstreams(area))
    return {"campaigns": campaigns, "seo": {"priority": tier != "lean", "tier": tier, "coverage": coverage}}


@pytest.mark.platforms("posix")
def test_owned_seo_areas_decide_every_required_workstream_before_drafts_are_saved(board):
    home = board.home
    plan = home / "plan.yaml"
    command = ("campaigns", str(home), str(plan), "--require-seo-coverage")
    campaigns = [_scoped("content"), _scoped("site-health"), _scoped("authority")]
    owners = {"content": "content", "ai-search": "content", "technical": "site-health", "authority": "authority"}

    def refused(change) -> str:
        proposal = _search_program("standard", campaigns, owners)
        change(proposal["seo"])
        _write(plan, proposal)
        result = board.cli(*command)
        assert result.returncode != 0
        assert not (home / "oma/campaigns").exists()
        return result.stderr

    def content(seo):
        return seo["coverage"]["content"]["workstreams"]

    assert "must decide keyword-map" in refused(lambda seo: content(seo).pop("keyword-map"))
    assert "is deferred; give its `reason`" in refused(
        lambda seo: content(seo).update({"internal-links": {"decision": "deferred"}}))
    assert "unknown workstreams backlinks" in refused(lambda seo: content(seo).update(backlinks="selected"))
    assert "must be one of selected" in refused(lambda seo: content(seo).update({"keyword-map": "maybe"}))
    assert "must select at least one workstream" in refused(lambda seo: seo["coverage"]["content"].update(
        workstreams={name: {"decision": "not_applicable", "reason": "No blog."}
                     for name in REQUIRED_WORKSTREAMS["content"]}))
    assert "`seo.tier`" in refused(lambda seo: seo.pop("tier"))
    assert "use `seo.tier: lean` when search is secondary" in refused(lambda seo: seo.update(tier="lean"))

    proposal = _search_program("standard", campaigns, owners)
    proposal["seo"]["coverage"]["content"]["workstreams"].update(
        {"refresh-consolidation": {"decision": "deferred", "reason": "Only nine posts exist."}, "glossary": "selected"})
    # Free launch boards are an optional Authority workstream, so a launch doesn't need a campaign of its own.
    proposal["seo"]["coverage"]["authority"]["workstreams"]["launch-boards"] = "selected"
    _write(plan, proposal)
    assert [draft["id"] for draft in json.loads(board.run(*command))["drafts"]] == ["content", "site-health", "authority"]


@pytest.mark.platforms("posix")
def test_comprehensive_program_gives_ai_search_its_own_campaign_and_up_to_seven_cards(board):
    run, home = board.run, board.home
    _start(run, home)
    plan = home / "plan.yaml"
    command = ("campaigns", str(home), str(plan), "--require-seo-coverage")
    seo = [_scoped("content"), _scoped("site-health"), _scoped("authority"), _scoped("ai-answers")]
    others = [{"id": cid, "name": cid.title(), "description": "Other marketing work.", "agents": ["orchestrator", "publisher"]}
              for cid in ("social", "email", "launch")]

    shared = {"content": "content", "ai-search": "content", "technical": "site-health", "authority": "authority"}
    _write(plan, _search_program("comprehensive", seo + others, shared))
    result = board.cli(*command)
    assert result.returncode != 0 and "gives AI Search its own campaign" in result.stderr

    owners = {**shared, "ai-search": "ai-answers"}
    _write(plan, _search_program("standard", seo + others, owners))
    result = board.cli(*command)
    assert result.returncode != 0 and "give 1 to 5 campaigns (up to 7 when `seo.tier` is comprehensive)" in result.stderr

    _write(plan, _search_program("comprehensive", seo + others, owners))
    assert len(json.loads(run(*command))["drafts"]) == 7
    board.finish(*board.tasks())
    run("confirm", str(home), worker=False)
    assert {"Campaign 6: agents and plan", "Campaign 7: agents and plan"} <= board.tasks().keys()
    assert "agents and plan for `launch`" in run("brief", str(home), "campaign-7")

    content = run("brief", str(home), "campaign-1")
    assert "## SEO scope" in content and '"tier": "comprehensive"' in content
    assert "keyword-map" in content and "question-set" not in content
    assert "question-set" in run("brief", str(home), "campaign-4")
    assert "## SEO scope" not in run("brief", str(home), "campaign-5")


@pytest.mark.platforms("posix")
def test_secondary_search_may_still_scope_an_owned_area_in_a_lean_program(board):
    home = board.home
    plan = home / "plan.yaml"
    command = ("campaigns", str(home), str(plan), "--require-seo-coverage")
    proposal = _search_program("lean", [_scoped("guides")], {"content": "guides"})
    proposal["seo"]["coverage"]["content"]["workstreams"].pop("internal-links")
    _write(plan, proposal)
    result = board.cli(*command)
    assert result.returncode != 0 and "must decide internal-links" in result.stderr
    proposal["seo"]["coverage"]["content"]["workstreams"]["internal-links"] = "selected"
    _write(plan, proposal)
    assert json.loads(board.run(*command))["drafts"][0]["id"] == "guides"
    assert "## SEO scope" in board.run("brief", str(home), "campaign-1")
