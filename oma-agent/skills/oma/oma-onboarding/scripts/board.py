#!/usr/bin/env python3
"""Run OMA onboarding as a Kanban card graph on the default profile, in stages.

Usage (with the Hermes environment's Python):
  board.py start <home> [--url URL | --description-file F] [--file PATH ...] [--synthesis-model MODEL]
  board.py confirm <home>                  add the deferred stage; campaigns will stay paused
  board.py competitors <home>            the user asked for competitor research: add that stage
  board.py ads <home>                    the user asked for ads: the brand's, and the researched competitors'
  board.py revise <home> --request-file F  before confirming, the user asked for changes: add a plan revision card
  board.py status <home>
Run by the cards:
  board.py brief <home> <card-key>       a slot card prints its instructions once its target is known
  board.py slots <home>                  the discovery card checks the index and records each slot's target
  board.py campaigns <home> <plan.yaml>  the playbook card saves its campaigns, with their agents, as drafts
  board.py merge-config <home> <file>    merge a YAML fragment into oma/brand/config.yaml under a lock
  board.py provision <home> [--when-ready]  install the enriched campaigns paused (run by the cron job)

``start`` creates the first stage: brand core, market, the search foundation, the brand's own posts
(its ad libraries recorded as deferred), and the playbook, which also names the campaigns and their agents and saves them
as drafts. Onboarding then waits for the user's confirmation. ``confirm``, run from the onboarding
session, adds screenshots and assets, the design system, a playbook refresh, and one card per campaign
that enriches the draft with full agent definitions; the campaigns are then installed paused. Two
stages run only when the user asks: ``competitors`` adds discovery, profiles of the top five direct
competitors, their posts, and the landscape; ``ads`` collects the brand's ads and, when competitor
research is on the board, the five competitors' ads and a landscape update with them.

Card workers cannot change the board (Kanban fences the commands a worker runs), so a card whose
target comes from an earlier card is a fixed slot: its body tells the worker to run ``brief``, which
renders the instructions from what the earlier cards saved, or says the slot is empty so the worker
completes it at once. Installing a campaign creates its board, so ``confirm`` also registers a
script-only cron job that runs ``provision --when-ready`` every ten minutes; once every campaign card is
done it installs the campaigns paused and removes itself. Every card is a fresh worker that finishes with its
stage's check; cards carry idempotency keys, so each command is safe to run again.
"""

from __future__ import annotations

import argparse
from contextlib import nullcontext
from dataclasses import dataclass, field
import datetime as dt
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

from hermes_cli._startup_fast import project_root_str
from hermes_platform.resolver import locate_command
from pm.environments import payload_command_dir, project_python
from ruamel.yaml import YAML
from ruamel.yaml.error import YAMLError
from tools.skill_usage import skill_file_lock

BOARD = "oma-onboarding"
SKILLS = Path(__file__).resolve().parents[2]
CARDS = Path(__file__).resolve().parents[1] / "references" / "cards"
JUDGMENT = {"design-system", "landscape", "landscape-ads", "playbook", "plan-revision", "playbook-refresh", "campaign"}
FEEDBACK = "onboarding-feedback.md"
REQUEST_LIMIT = 4000
CREATOR = "oma-onboarding"
CAMPAIGN_ID = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
SEO_CORE = ("content", "technical", "authority")
SEO_AREAS = (*SEO_CORE, "ai-search", "local")
SEO_TIERS = ("lean", "standard", "comprehensive")
# Each SEO area's workstreams: the required ones are decided (selected, deferred or not applicable) whenever
# a campaign owns the area; the conditional ones may be listed when they apply. See seo-capabilities.md.
SEO_WORKSTREAMS = {
    "technical": (("page-speed", "crawl-index", "rendering", "structured-data", "architecture", "monitoring"),
                  ("faceted-navigation", "hreflang", "merchant-feed", "indexnow", "image-delivery", "migration")),
    "content": (("keyword-map", "commercial-pages", "new-content", "refresh-consolidation", "internal-links"),
                ("programmatic-pages", "glossary", "docs", "video-images", "snippets", "authors", "translation")),
    "ai-search": (("question-set", "citation-baseline", "source-gaps", "eligibility", "answer-assets",
                   "entity-consistency", "resample"), ("native-reports", "referral-tracking")),
    "authority": (("mentions-baseline", "link-targets", "link-gap", "unlinked-mentions", "listings", "reviews-profiles"),
                  ("digital-pr", "podcasts", "journalist-requests", "partnerships", "launch-boards")),
    "local": (("profile-audit", "nap-consistency", "location-pages", "reviews", "map-sampling"), ("multi-location",)),
}
WORKSTREAM_DECISIONS = ("selected", "deferred", "not_applicable")
CAMPAIGN_HELPER = SKILLS / "oma-campaigns" / "scripts" / "campaign.py"
CRON_NAME, CRON_SCRIPT = "OMA onboarding: install campaigns", "oma-onboarding-provision.py"
CRON_WRAPPER = '''"""Written by oma-onboarding board.py confirm: install the designed campaigns once their cards are done."""
import runpy
import sys

sys.exit(runpy.run_path({board!r})["main"](["provision", {home!r}, "--when-ready"]))
'''


MAX_CANDIDATES, COMPETITORS = 30, 5  # the competitor stage; its landscape card validates with --full 5 --light 0
CAMPAIGN_SLOTS = 5  # campaigns a proposal may hold, and campaign cards confirm always adds
MAX_CAMPAIGN_SLOTS = 7  # a comprehensive search program may hold this many


@dataclass(frozen=True)
class Spec:
    """One card of the graph. ``slot`` names the resolver that fills it when the card starts."""
    key: str
    title: str
    template: str
    parents: tuple[str, ...] = ()
    skills: tuple[str, ...] = ()
    runtime: str = "60m"
    values: dict = field(default_factory=dict)
    slot: tuple[str, int] | None = None
    user_summary: str = field(kw_only=True)


@dataclass
class Graph:
    home: Path
    model: str | None = None
    created: list[dict] = field(default_factory=list)

    @property
    def brand(self) -> Path:
        return self.home / "oma" / "brand"

    @property
    def state_path(self) -> Path:
        return self.brand / ".onboarding.yaml"

    @property
    def values(self) -> dict:
        # A bundled launcher can run this process on store Python with injected site-packages.
        # Card terminals strip that environment, so render the dependency interpreter instead.
        interpreter = project_python(Path(project_root_str()))
        return {"home": str(self.home), "brand": str(self.brand),
                "board": str(Path(__file__).resolve()), "python": str(interpreter) if interpreter.is_file() else sys.executable,
                "collect": str(SKILLS / "oma-creatives" / "scripts" / "collect.py"),
                "sources_template": str(SKILLS / "oma-creatives" / "references" / "sources.md"),
                "validate_creatives": str(SKILLS / "oma-creatives" / "scripts" / "validate_creatives.py"),
                "validate_competitors": str(SKILLS / "oma-competitors" / "scripts" / "validate_competitors.py"),
                "validate_search": str(SKILLS / "oma-brand" / "scripts" / "validate_search.py"),
                "campaign": str(CAMPAIGN_HELPER), "campaign_helper": str(CAMPAIGN_HELPER)}


def _yaml() -> YAML:
    yaml = YAML(typ="safe", pure=True)
    yaml.default_flow_style = False
    # The writer wraps a plain key longer than the line width onto a second line, which no YAML reader accepts.
    yaml.width = 4096
    return yaml


def _load(path: Path) -> dict:
    return (_yaml().load(path.read_text(encoding="utf-8")) or {}) if path.is_file() else {}


def _dump(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(path.name + ".part")
    with temp.open("w", encoding="utf-8") as stream:
        _yaml().dump(data, stream)
    # Every reader of this file (the Console's progress poll included) fails on unreadable YAML: keep the old file.
    try:
        _yaml().load(temp.read_text(encoding="utf-8"))
    except YAMLError:
        temp.unlink()
        raise SystemExit(f"ERROR: {path.name} would not read back as YAML; the saved copy was kept") from None
    temp.replace(path)


DESCRIPTION_LIMIT = 2000
MAX_FILES = 10
FIND_SITE = ("Before the rows below, find the brand's own website and public profiles with `web_search`, using the "
             "names, products and places in {what}. Use the site you verify as the source URL for the rows below. "
             "If the brand has no website, record `website` as `not_found`, work from {what} and the public profiles "
             "you verified, and list what only the user can confirm under open questions in `knowledge-base.md`. Never "
             "invent a site, profile or fact that neither {what} nor your sources state.")


def source_text(state: dict) -> str:
    """What brand core starts from: the project link or the user's own words, and any files the user gave."""
    description = " ".join(str(state.get("description") or "").split())
    files = [path for path in state.get("files") or [] if isinstance(path, str)]
    parts = []
    if state.get("url"):
        parts.append(f"Source URL: {state['url']}")
    elif description:
        parts += ["Source: the user gave no link, only this description of the business, in their own words:",
                  f"> {description}", FIND_SITE.format(what="the description" + (" and the files" if files else ""))]
    elif files:
        parts += ["Source: the user gave no link, only the files below.", FIND_SITE.format(what="the files")]
    if files:
        parts.append("Files the user uploaded about the business. Read each one first (`read_file`, or `vision_analyze` "
                     "for an image), treat it as the brand's own material, and cite it by file name like a page:\n"
                     + "\n".join(f"- {path}" for path in files))
    return "\n\n".join(parts)


def _started(state: dict) -> bool:
    return bool(state.get("url") or state.get("description") or state.get("files"))


def first_stage(source: str) -> list[Spec]:
    """The first stage, which ``start`` creates; parents first. *source* is ``source_text`` of the saved state."""
    return [
        Spec("brand-core", "Brand: website, channels, integrations, docs", "brand-core", skills=("oma-brand",),
             values={"source": source},
             user_summary="Research the brand's website, public channels, integrations, and documentation."),
        Spec("market", "Brand: market research", "market", ("brand-core",), ("oma-brand",),
             user_summary="Find out who buys the product, what prompts them to buy, and how the market is changing."),
        Spec("search-foundation", "Brand: search foundation", "search-foundation", ("brand-core",), ("oma-brand",),
             "90m",
             user_summary="Map the brand's sites, search properties, pages, search demand and search competitors."),
        Spec("creatives-own", "Creatives: the brand's own posts and summary", "creatives-posts", ("brand-core",),
             ("oma-creatives",), "120m", {"target": "own", "name": "the brand"},
             user_summary="Collect and summarize the brand's unpaid posts. Ads are handled separately."),
        Spec("playbook", "Strategy: playbook and campaigns", "playbook",
             ("brand-core", "market", "search-foundation", "creatives-own"), ("oma-playbook",),
             user_summary="Use the research to write a marketing playbook and draft prioritized campaigns for review."),
    ]


def revisions(count: int) -> list[Spec]:
    """Plan revisions the user asked for before confirming, each after the one before it."""
    return [Spec(f"plan-revision-{n}", f"Strategy: revise the plan ({n})", "plan-revision",
                 ("playbook",) if n == 1 else ("playbook", f"plan-revision-{n - 1}"), ("oma-playbook", "oma-campaigns"),
                 values={"revision": n, "feedback": FEEDBACK},
                 user_summary="Apply the changes you asked for to the playbook and the draft campaigns.")
            for n in range(1, count + 1)]


def campaign_slots(state: dict) -> int:
    """Campaign cards for this plan: five, or one per campaign of a larger comprehensive search program."""
    return max(CAMPAIGN_SLOTS, min(MAX_CAMPAIGN_SLOTS, len(state.get("campaigns") or [])))


def confirmed_stage(slots: int = CAMPAIGN_SLOTS) -> list[Spec]:
    """The stage ``confirm`` adds; its parents include cards of the first stage."""
    return [
        Spec("visuals", "Brand: screenshots and visual assets", "visuals", ("brand-core",), ("oma-brand",),
             user_summary="Capture screenshots and collect reusable brand assets for future marketing work."),
        Spec("design-system", "Brand: design system", "design-system", ("visuals", "creatives-own"), ("oma-brand",),
             user_summary="Document the brand's visual and writing guidelines using its assets and posts as examples."),
        Spec("playbook-refresh", "Strategy: playbook refresh", "playbook-refresh", ("playbook", "design-system"),
             ("oma-playbook",),
             user_summary="Update the marketing playbook with the design guidelines and any additional research."),
        *(Spec(f"campaign-{n}", f"Campaign {n}: agents and plan", "campaign", ("playbook-refresh",),
               ("oma-campaigns", "oma-agents"), slot=("campaign", n),
               user_summary=f"If campaign {n} was recommended, turn its draft into a plan and define each agent's role.")
          for n in range(1, slots + 1)),
    ]


PROFILES = tuple(f"competitor-{n}" for n in range(1, COMPETITORS + 1))


def competitor_research() -> list[Spec]:
    """On request: discovery, five profiles, their posts (ads deferred), and the landscape."""
    specs = [Spec("discovery", "Competitors: discover, score and tier", "discovery", ("brand-core",),
                  ("oma-competitors",),
                  user_summary="Find and rank competitors to choose up to five direct rivals for deeper research."),
             *(Spec(key, f"Competitor {n}: profile and teardown", "competitor", ("discovery",), ("oma-competitors",),
                    slot=("profile", n),
                    user_summary=f"If a competitor was ranked {n}, profile its product, positioning, and marketing.")
               for n, key in enumerate(PROFILES, 1))]
    specs += [Spec(f"creatives-competitor-{n}-posts", f"Creatives: competitor {n} posts and summary", "creatives-posts",
                   (profile,), ("oma-creatives",), "120m", slot=("creatives", n),
                   user_summary=f"If a competitor was ranked {n}, collect and summarize its unpaid posts. Ads are handled separately.")
              for n, profile in enumerate(PROFILES, 1)]
    specs.append(Spec("landscape", "Competitors: landscape", "landscape",
                      ("creatives-own", *PROFILES, *(f"creatives-competitor-{n}-posts" for n in range(1, COMPETITORS + 1))),
                      ("oma-competitors",),
                      user_summary="Compare the researched competitors and their posts to show where the brand can stand out."))
    return specs


def own_ads() -> list[Spec]:
    """On request: the brand's ad libraries, replacing the deferred records."""
    return [Spec("creatives-own-ads", "Creatives: the brand's own ads", "creatives-ads", ("creatives-own",),
                 ("oma-creatives",), "120m", {"target": "own", "name": "the brand"},
                 user_summary="Collect and summarize the brand's ads from public ad libraries where available.")]


def competitor_ads() -> list[Spec]:
    """Part of the ads stage once competitor research is on the board: five competitors' ads, a landscape update."""
    ads = [Spec(f"creatives-competitor-{n}-ads", f"Creatives: competitor {n} ads", "creatives-ads",
                (f"creatives-competitor-{n}-posts", "landscape"), ("oma-creatives",), "120m", slot=("creatives", n),
                user_summary=f"If a competitor was ranked {n}, collect and summarize its publicly available ads.")
           for n in range(1, COMPETITORS + 1)]
    return [*ads, Spec("landscape-ads", "Competitors: landscape with ads", "landscape-ads",
                       ("creatives-own-ads", *(spec.key for spec in ads)), ("oma-competitors",),
                       user_summary="Update the competitor comparison with what the brand's and competitors' ads reveal.")]


def requested(state: dict) -> list[Spec]:
    """Every card the requested stages call for, parents first."""
    specs = first_stage(source_text(state))
    specs += revisions(int(state.get("revisions") or 0))
    specs += confirmed_stage(campaign_slots(state)) if state.get("confirmed_at") else []
    specs += competitor_research() if state.get("competitors_at") else []
    specs += own_ads() if state.get("ads_at") else []
    specs += competitor_ads() if state.get("competitor_ads_at") else []
    return specs


def _hermes() -> str:
    commands = payload_command_dir(Path(project_root_str()))
    bundled = locate_command(str(commands / ("hermes.exe" if os.name == "nt" else "hermes"))).command if commands else ()
    command = bundled or locate_command("hermes").command
    if not command:
        raise SystemExit("ERROR: the hermes command is not on PATH; run this with the Hermes environment active")
    return command[0]


def _run_hermes(graph: Graph, *args: str) -> str:
    done = subprocess.run([_hermes(), *args], capture_output=True, text=True, check=False, timeout=60,
                          env={**os.environ, "HERMES_HOME": str(graph.home)})
    if done.returncode != 0:
        raise SystemExit(f"ERROR: hermes {' '.join(args)} failed: {(done.stderr or done.stdout).strip()[:400]}")
    return done.stdout


def _board_exists(graph: Graph) -> bool:
    boards = json.loads(_run_hermes(graph, "kanban", "boards", "list", "--json"))
    return any(board["slug"] == BOARD for board in boards)


def _ours(graph: Graph) -> dict[str, dict]:
    if not _board_exists(graph):
        return {}
    tasks = json.loads(_run_hermes(graph, "kanban", "--board", BOARD, "list", "--json"))
    return {key.removeprefix("onboarding:"): task for task in tasks
            if task.get("created_by") == CREATOR and (key := task.get("idempotency_key") or "").startswith("onboarding:")}


def render(template: str, values: dict, *, rules: bool = True) -> str:
    text = (CARDS / f"{template}.md").read_text(encoding="utf-8")
    if rules:
        text += (CARDS / "_rules.md").read_text(encoding="utf-8")
    for key, value in values.items():
        text = text.replace("{" + key + "}", str(value))
    return text


def _body(graph: Graph, spec: Spec) -> str:
    if spec.slot is None:
        return render(spec.template, {**graph.values, **spec.values})
    return render("_slot", {**graph.values, "title": spec.title, "key": spec.key}, rules=False)  # brief adds them


def create(graph: Graph, spec: Spec, ids: dict[str, str]) -> str:
    """Create (or, by idempotency key, find) one card; returns its id."""
    with tempfile.NamedTemporaryFile("w", suffix=".md", delete=False, encoding="utf-8") as handle:
        handle.write(_body(graph, spec))
    args = ["create", spec.title, "--assignee", "default", "--body-file", handle.name,
            "--user-summary", spec.user_summary, "--idempotency-key", f"onboarding:{spec.key}",
            "--max-runtime", spec.runtime, "--max-retries", "2",
            "--created-by", CREATOR, "--json"]
    for parent in spec.parents:
        args += ["--parent", ids[parent]]
    for skill in spec.skills:
        args += ["--skill", skill]
    if graph.model and spec.template in JUDGMENT:
        args += ["--model", graph.model]
    try:
        created = json.loads(_run_hermes(graph, "kanban", "--board", BOARD, *args))
    finally:
        os.unlink(handle.name)
    graph.created.append({"key": spec.key, "id": created["id"], "title": spec.title})
    return created["id"]


def _create_all(graph: Graph, specs: list[Spec], existing: dict[str, dict]) -> None:
    ids = {key: card["id"] for key, card in existing.items()}
    for spec in specs:
        if spec.key in ids:
            graph.created.append({"key": spec.key, "id": ids[spec.key], "title": existing[spec.key]["title"]})
        else:
            ids[spec.key] = create(graph, spec, ids)


def start(graph: Graph, url: str | None = None, description: str | None = None, files: list[str] | None = None) -> dict:
    """Start from the project link or the user's description of the business, and any files they gave about it."""
    if description is not None:
        description = description.strip()
        if not description or len(description) > DESCRIPTION_LIMIT:
            raise SystemExit(f"ERROR: describe the business in 1 to {DESCRIPTION_LIMIT} characters")
    files = [str(Path(path).resolve()) for path in files or []]
    if url and description:
        raise SystemExit("ERROR: start takes --url or --description-file, not both")
    if not (url or description or files):
        raise SystemExit("ERROR: start needs --url, --description-file or at least one --file")
    if len(files) > MAX_FILES or len(set(files)) != len(files) or not all(Path(path).is_file() for path in files):
        raise SystemExit(f"ERROR: give up to {MAX_FILES} different files that exist")
    given = {key: value for key, value in (("url", url), ("description", description), ("files", files)) if value}
    existing = _ours(graph)
    state = _load(graph.state_path)
    if not _started(state) and _first_done(existing):
        state = _recover_review(graph)
    if _started(state) and any(state.get(key) != given.get(key) for key in ("url", "description", "files")):
        raise SystemExit("ERROR: this board already belongs to another onboarding link, description or files")
    graph.model = state.get("synthesis_model") or graph.model
    state = {**state, **given, **({"synthesis_model": graph.model} if graph.model else {})}
    _dump(graph.state_path, state)
    _run_hermes(graph, "kanban", "boards", "create", BOARD, "--name", "Onboarding",
                "--description", "Brand research, strategy and campaign setup, one stage per card")
    _create_all(graph, first_stage(source_text(state)), existing)
    return {"board": BOARD, "cards": graph.created, "next": "waits for the user's confirmation (board.py confirm)"}


def _read_description(path: Path | None) -> str | None:
    if path is None:
        return None
    try:
        return path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        raise SystemExit(f"ERROR: cannot read the description: {exc}") from None


def _extend(graph: Graph, state: dict, existing: dict[str, dict], *flags: str) -> list[dict]:
    """Request later stages and return the newly created cards, including on a retry after partial creation."""
    if not _started(state):
        raise SystemExit("ERROR: onboarding has not started; run board.py start first")
    now = dt.datetime.now(dt.UTC).isoformat(timespec="seconds")
    state = {**state, **{flag: state.get(flag) or now for flag in flags}}
    _dump(graph.state_path, state)
    graph.model = graph.model or state.get("synthesis_model")
    _create_all(graph, requested(state), existing)
    return [card for card in graph.created if card["key"] not in existing]


def _first_keys(cards: dict[str, dict]) -> list[str]:
    """The first stage's cards; a board whose playbook finished before the search foundation existed has none."""
    keys = [spec.key for spec in first_stage("")]
    if "search-foundation" not in cards and cards.get("playbook", {}).get("status") == "done":
        keys.remove("search-foundation")
    return keys


def _first_done(cards: dict[str, dict]) -> bool:
    return all(cards.get(key, {}).get("status") == "done" for key in _first_keys(cards))


def _revisions_done(cards: dict[str, dict], state: dict) -> bool:
    return all(cards.get(spec.key, {}).get("status") == "done" for spec in revisions(int(state.get("revisions") or 0)))


def _recover_review(graph: Graph) -> dict:
    """Recover saved plans created before board.py when the first stage was already recorded as done."""
    website = _load(graph.brand / "config.yaml").get("website") or {}
    url = website.get("url") if isinstance(website, dict) else None
    playbook = graph.home / "oma" / "playbook" / "config.yaml"
    records = sorted((graph.home / "oma" / "campaigns").glob("*/config.yaml"))
    ids = [path.parent.name for path in records]
    if not (isinstance(url, str) and url.strip() and 1 <= len(ids) <= MAX_CAMPAIGN_SLOTS
            and all(CAMPAIGN_ID.fullmatch(cid) for cid in ids)):
        raise SystemExit("ERROR: cannot recover the review without the saved brand URL and its campaign records")
    for kind, path in [("playbook", playbook), *(("campaign", path) for path in records)]:
        result = _campaign(graph.home, "validate", kind, str(path))
        if "error" in result:
            raise SystemExit(f"ERROR: cannot recover {path}: {result['error']}")
    return {"url": url, "campaigns": ids}


def confirm(graph: Graph) -> dict:
    """On the user's confirmation: the deferred stage joins the board, and provisioning is scheduled."""
    existing = _ours(graph)
    if not _first_done(existing):
        raise SystemExit("ERROR: wait for all first stage cards to finish before confirming")
    state = _load(graph.state_path)
    if not _started(state):
        state = _recover_review(graph)
    if not _revisions_done(existing, state):
        raise SystemExit("ERROR: wait for the plan revision to finish before confirming")
    if not state.get("campaigns"):
        raise SystemExit("ERROR: the playbook card has not saved the campaign plan")
    cards = _extend(graph, state, existing, "confirmed_at")
    return {"board": BOARD, "cards": cards, "provisioning_job": _schedule_provisioning(graph),
            "next": "Campaigns are installed paused. Connect any needed tools before manually resuming them."}


def revise(graph: Graph, request_file: Path) -> dict:
    """Before confirmation: save the user's requested changes and add a card that applies them to the plan."""
    existing = _ours(graph)
    if not _first_done(existing):
        raise SystemExit("ERROR: wait for all first stage cards to finish before changing the plan")
    state = _load(graph.state_path)
    if not _started(state):
        raise SystemExit("ERROR: onboarding has not started; run board.py start first")
    if state.get("confirmed_at"):
        raise SystemExit("ERROR: the plan is already confirmed; change the campaigns in OMA")
    if not _revisions_done(existing, state):
        raise SystemExit("ERROR: a plan revision is already running; send more changes once it finishes")
    try:
        request = json.loads(request_file.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise SystemExit(f"ERROR: cannot read the change request: {exc}") from None
    author, text = (request.get(key) if isinstance(request, dict) else None for key in ("author", "text"))
    if not (isinstance(text, str) and text.strip() and len(text) <= REQUEST_LIMIT and isinstance(author, str)):
        raise SystemExit(f"ERROR: the change request needs an author and up to {REQUEST_LIMIT} characters of text")
    count = int(state.get("revisions") or 0) + 1
    now = dt.datetime.now(dt.UTC).isoformat(timespec="seconds")
    author = " ".join(author.split())[:128] or "someone"
    with (graph.brand / FEEDBACK).open("a", encoding="utf-8") as handle:
        handle.write(f"## Revision {count}\n\nRequested by {author} on {now}.\n\n{text.strip()}\n\n")
    state = {**state, "revisions": count}
    _dump(graph.state_path, state)
    graph.model = graph.model or state.get("synthesis_model")
    _create_all(graph, requested(state), existing)
    return {"board": BOARD, "cards": [card for card in graph.created if card["key"] not in existing],
            "next": "the plan is revised; review it again before confirming (board.py confirm)"}


def competitors(graph: Graph) -> dict:
    """On request: competitor research joins the board. It never collects ads."""
    return {"board": BOARD, "cards": _extend(graph, _load(graph.state_path), _ours(graph), "competitors_at")}


def ads(graph: Graph) -> dict:
    """On request: the brand's ads, and the researched competitors' ads, join the board."""
    state = _load(graph.state_path)
    flags = ("ads_at", "competitor_ads_at") if state.get("competitors_at") else ("ads_at",)
    return {"board": BOARD, "cards": _extend(graph, state, _ours(graph), *flags)}


def _schedule_provisioning(graph: Graph) -> str:
    """A no-agent cron job runs ``provision`` outside the card fence; it ends itself after one attempt."""
    state = _load(graph.state_path)
    if state.get("provisioning_job") or "provisioned" in state:
        return state.get("provisioning_job", "")
    scripts = graph.home / "scripts"
    scripts.mkdir(parents=True, exist_ok=True)
    (scripts / CRON_SCRIPT).write_text(CRON_WRAPPER.format(board=str(Path(__file__).resolve()), home=str(graph.home)),
                                       encoding="utf-8")
    output = _run_hermes(graph, "cron", "create", "every 10m", "--name", CRON_NAME, "--script", CRON_SCRIPT,
                         "--no-agent", "--deliver", "local", "--catch-up", "off")
    found = re.search(r"Created job:\s*(?:\x1b\[[0-9;]*m)?([\w-]+)", output)
    if not found:
        raise SystemExit("ERROR: hermes cron create did not return a job ID")
    _dump(graph.state_path, {**_load(graph.state_path), "provisioning_job": found.group(1)})
    return found.group(1)


def _index(graph: Graph) -> dict:
    path = graph.brand / "research" / "competitors" / "index.yaml"
    if not path.is_file():
        raise SystemExit(f"ERROR: {path} is missing; a discovery card writes it before any competitor card starts")
    return _load(path)


def _entry(c: dict) -> dict:
    return {"id": c["id"], "name": c.get("name") or c["id"]}


def slots(graph: Graph) -> dict:
    """Check the index against the competitor stage's caps and record which competitor each slot takes."""
    index = _index(graph)
    candidates = index.get("competitors") or []
    direct = [_entry(c) for c in candidates if c.get("tier") == "direct" and c.get("depth") == "full"]
    deeper = [c["id"] for c in candidates if c.get("depth") == "light" or (c.get("tier") != "direct" and c.get("depth") == "full")]
    problems = [(len(candidates) > MAX_CANDIDATES, f"index.yaml lists {len(candidates)} candidates; score at most "
                 f"{MAX_CANDIDATES}, so keep the strongest and drop the rest"),
                (len(direct) > COMPETITORS, f"index.yaml has {len(direct)} direct competitors at `full` depth for "
                 f"{COMPETITORS} slots; keep the top {COMPETITORS} and set the rest to `index_only`"),
                (bool(deeper), f"only direct competitors are researched; set {', '.join(deeper)} to `index_only`"),
                (bool(index.get("references")), "references are not collected; remove them from index.yaml")]
    for failed, message in problems:
        if failed:
            raise SystemExit(f"ERROR: {message}")
    unprofiled = [dict(e) for e in direct if not (graph.brand / "research/competitors" / e["id"] / "profile.md").is_file()]
    state = _load(graph.state_path)
    _dump(graph.state_path, {**state, "assigned": {"profiles": unprofiled, "creatives": direct}})  # copies: no aliases
    return {"direct": [e["id"] for e in direct], "new_profiles": [e["id"] for e in unprofiled]}


def _nth(items: list, n: int, kind: str) -> tuple[dict | None, str]:
    if n <= len(items):
        return items[n - 1], ""
    return None, f"the {kind} list has {len(items)} entr{'y' if len(items) == 1 else 'ies'}, so slot {n} has no target"


def _assigned(graph: Graph, kind: str) -> list:
    assigned = _load(graph.state_path).get("assigned")
    if assigned is None:
        raise SystemExit("ERROR: no slot targets are recorded; the discovery card runs board.py slots first")
    return list(assigned.get(kind) or [])


def _competitor(entry: dict | None) -> dict | None:
    return {"target": entry["id"], "name": entry["name"], "depth": "full"} if entry else None


def _resolve_profile(graph: Graph, n: int) -> tuple[dict | None, str]:
    entry, why = _nth(_assigned(graph, "profiles"), n, "unprofiled direct competitor")
    return _competitor(entry), why


def _resolve_creatives(graph: Graph, n: int) -> tuple[dict | None, str]:
    entry, why = _nth(_assigned(graph, "creatives"), n, "direct full-depth competitor")
    return _competitor(entry), why


def _resolve_campaign(graph: Graph, n: int) -> tuple[dict | None, str]:
    state = _load(graph.state_path)
    entry, why = _nth(list(state.get("campaigns") or []), n, "playbook's campaign")
    if entry is None:
        return None, why
    saved = _load(graph.home / "oma" / "campaigns" / entry / "config.yaml")
    if saved.get("installation_state") == "installed":
        return None, f"`{entry}` already has an installed campaign definition and team"
    execution = (state.get("campaign_execution") or {}).get(entry)
    scope = f"## Proposed execution scope\n\n```json\n{json.dumps(execution, indent=2)}\n```\n" if execution else ""
    return {"campaign": entry, "execution_scope": scope, "seo_scope": _seo_scope(state.get("seo_coverage"), entry)}, why


def _seo_scope(seo: object, cid: str) -> str:
    """The SEO areas this campaign owns, with their workstream decisions, for its campaign card."""
    if not isinstance(seo, dict) or not isinstance(seo.get("coverage"), dict):
        return ""
    owned = {area: decision for area, decision in seo["coverage"].items()
             if isinstance(decision, dict) and decision.get("campaign") == cid}
    if not owned:
        return ""
    scope = {"tier": seo.get("tier") or ("standard" if seo.get("priority") else "lean"), "areas": owned}
    return ("## SEO scope\n\nThis campaign owns these SEO areas. Plan every `selected` workstream, record each "
            "`deferred` one with its reason and revisit condition, and leave `not_applicable` ones out.\n\n"
            f"```json\n{json.dumps(scope, indent=2)}\n```\n")


RESOLVERS = {"profile": _resolve_profile, "creatives": _resolve_creatives, "campaign": _resolve_campaign}


def brief(graph: Graph, key: str) -> str:
    """The instructions of card *key*, rendered from what the earlier cards saved."""
    every = first_stage(source_text(_load(graph.state_path))) + confirmed_stage(MAX_CAMPAIGN_SLOTS) + competitor_research() + own_ads() + competitor_ads()
    spec = next((s for s in every if s.key == key), None)
    if spec is None:
        raise SystemExit(f"ERROR: no onboarding card has the key {key!r}")
    if spec.slot is None:
        return render(spec.template, {**graph.values, **spec.values})
    kind, n = spec.slot
    values, why = RESOLVERS[kind](graph, n)
    if values is None:
        return (f"# {spec.title}\n\nThis slot is empty: {why}. Complete this card now with the summary "
                f"\"Empty slot: {why}.\" Do no other work.\n")
    return render(spec.template, {**graph.values, **spec.values, **values})


def _nonblank(value: object) -> bool:
    return isinstance(value, str) and bool(value.strip())


def _execution_problems(execution: object, cid: str, write_owners: dict[str, str]) -> list[str]:
    """Check the declared scope of an independent campaign before saving any drafts."""
    if not isinstance(execution, dict):
        return [f"{cid}: `execution` must be a mapping"]
    problems = []
    if not _nonblank(execution.get("first_deliverable")):
        problems.append(f"{cid}: give an independent `execution.first_deliverable`")
    evidence = execution.get("evidence")
    if not isinstance(evidence, list) or not evidence or not all(_nonblank(item) for item in evidence):
        problems.append(f"{cid}: give `execution.evidence` as a list of sources")
    if execution.get("depends_on_campaigns", []) != []:
        problems.append(f"{cid}: `execution.depends_on_campaigns` must be empty")
    if not isinstance(execution.get("social_scope", False), bool):
        problems.append(f"{cid}: give `execution.social_scope` as true or false")
    writes = execution.get("writes")
    if not isinstance(writes, list) or not all(_nonblank(target) for target in writes):
        problems.append(f"{cid}: give `execution.writes` as a list of write targets or an empty list")
    else:
        for target in writes:
            target = target.strip()
            owner = write_owners.setdefault(target, cid)
            if owner != cid:
                problems.append(f"{cid}: a write target is already assigned to {owner}")
    return problems


def _plan_problems(plan: object, limit: int = CAMPAIGN_SLOTS) -> list[str]:
    if not isinstance(plan, list) or not 1 <= len(plan) <= limit:
        more = "" if limit == MAX_CAMPAIGN_SLOTS else f" (up to {MAX_CAMPAIGN_SLOTS} when `seo.tier` is comprehensive)"
        return [f"give 1 to {limit} campaigns{more}"]
    problems: list[str] = []
    ids: set[str] = set()
    write_owners: dict[str, str] = {}
    for campaign in plan:
        if not isinstance(campaign, dict):
            problems.append("each campaign must be a mapping")
            continue
        cid = campaign.get("id")
        if not isinstance(cid, str) or not CAMPAIGN_ID.fullmatch(cid):
            problems.append(f"{cid!r}: the id must be lowercase and hyphenated")
            continue
        if cid in ids:
            problems.append(f"{cid}: every campaign needs a distinct `id`")
        ids.add(cid)
        if not (_nonblank(campaign.get("name")) and _nonblank(campaign.get("description"))):
            problems.append(f"{cid}: give a name and a one-line description")
        roles = campaign.get("agents")
        if (not isinstance(roles, list) or not all(isinstance(role, str) and CAMPAIGN_ID.fullmatch(role) for role in roles)
                or not {"orchestrator", "publisher"} <= set(roles)):
            problems.append(f"{cid}: list agent roles in lowercase, including orchestrator and publisher")
        if "execution" in campaign:
            problems.extend(_execution_problems(campaign["execution"], cid, write_owners))
    return problems


def _tier(seo: dict) -> str | None:
    """The program tier: given, or implied by a secondary search decision."""
    tier = seo.get("tier")
    if tier is None and seo.get("priority") is False:
        return "lean"
    return tier if tier in SEO_TIERS else None


def _workstream_problems(area: str, workstreams: object) -> list[str]:
    """Every required workstream of an owned area is decided; deferrals carry a reason."""
    required, conditional = SEO_WORKSTREAMS[area]
    where = f"`seo.coverage.{area}.workstreams`"
    if not isinstance(workstreams, dict):
        return [f"{where} must map each of {', '.join(required)} to a decision"]
    problems = []
    if missing := [w for w in required if w not in workstreams]:
        problems.append(f"{where} must decide {', '.join(missing)}")
    if unknown := sorted(set(workstreams) - set(required) - set(conditional)):
        problems.append(f"{where} has unknown workstreams {', '.join(unknown)}; use {', '.join(required + conditional)}")
    selected = 0
    for name, decision in workstreams.items():
        if isinstance(decision, str):
            decision = {"decision": decision}
        if not isinstance(decision, dict) or decision.get("decision") not in WORKSTREAM_DECISIONS:
            problems.append(f"{where}.{name} must be one of {', '.join(WORKSTREAM_DECISIONS)}")
            continue
        if set(decision) - {"decision", "reason"}:
            problems.append(f"{where}.{name} has only `decision` and `reason`; put the reason in double quotes")
            continue
        selected += decision["decision"] == "selected"
        if decision["decision"] != "selected" and not _nonblank(decision.get("reason")):
            problems.append(f"{where}.{name} is {decision['decision']}; give its `reason`")
    if not selected:
        problems.append(f"{where} must select at least one workstream for the campaign that owns {area}")
    return problems


def _seo_problems(seo: object, plan: list[dict]) -> list[str]:
    """Require concrete campaign ownership and decided workstreams for each selected search capability."""
    if not isinstance(seo, dict) or not isinstance(seo.get("priority"), bool):
        return ["give `seo.priority` as true or false and record the decision for each SEO area"]
    tier = _tier(seo)
    if tier is None:
        return [f"give `seo.tier` as one of {', '.join(SEO_TIERS)}"]
    if seo["priority"] == (tier == "lean"):
        return ["use `seo.tier: lean` when search is secondary, and standard or comprehensive when it is a priority"]
    coverage = seo.get("coverage")
    if not isinstance(coverage, dict) or set(coverage) != set(SEO_AREAS):
        return [f"`seo.coverage` must include exactly {', '.join(SEO_AREAS)}"]
    scoped = {campaign["id"] for campaign in plan if "execution" in campaign}
    owners: dict[str, str] = {}
    problems: list[str] = []
    for area in SEO_AREAS:
        decision = coverage[area]
        if not isinstance(decision, dict) or not _nonblank(decision.get("rationale")):
            problems.append(f"`seo.coverage.{area}` needs a rationale")
            continue
        owner = decision.get("campaign")
        if owner is None:
            if seo["priority"] and area in SEO_CORE:
                problems.append(f"SEO is a priority. Assign {area} to its own campaign, using an audit or draft if needed")
            if seo["priority"] and area == "ai-search":
                problems.append("SEO is a priority. Assign AI Search to its own campaign or to Content with explicit citation work")
            continue
        if not isinstance(owner, str) or owner not in scoped:
            problems.append(f"`seo.coverage.{area}.campaign` must name a proposed campaign with an execution scope")
        else:
            owners[area] = owner
        problems.extend(_workstream_problems(area, decision.get("workstreams")))
    shares_content = owners.get("ai-search") is not None and owners.get("ai-search") == owners.get("content")
    if tier == "comprehensive" and shares_content:
        problems.append("A comprehensive program gives AI Search its own campaign; it may share Content only in a standard program")
    unique_owners = [owner for area, owner in owners.items() if area != "ai-search" or not shares_content]
    if len(set(unique_owners)) != len(unique_owners):
        problems.append("Each SEO area needs its own campaign. AI Search may share the Content campaign")
    return problems


def _cut_text(value: object, where: str) -> list[str]:
    """An unquoted comma inside ``{...}`` cuts text into a key with no value, and YAML loads that without an error."""
    if isinstance(value, list):
        return [problem for n, item in enumerate(value) for problem in _cut_text(item, f"{where}[{n}]")]
    if not isinstance(value, dict):
        return []
    problems = []
    for key, item in value.items():
        if item is None and isinstance(key, str) and " " in key.strip():
            problems.append(f"`{where}` has the text '{key[:60]}' as a key: put each name, description, rationale "
                            "and reason in double quotes so its commas stay in the text")
        else:
            problems.extend(_cut_text(item, f"{where}.{key}"))
    return problems


def campaigns(graph: Graph, plan_path: Path, *, require_seo_coverage: bool = False) -> dict:
    """Save the playbook's campaigns as drafts in ``oma/campaigns/``: a name, a description, and the agents' roles."""
    proposal = _load(plan_path)
    plan = proposal.get("campaigns") if isinstance(proposal, dict) else None
    seo = proposal.get("seo") if isinstance(proposal, dict) else None
    comprehensive = isinstance(seo, dict) and seo.get("tier") == "comprehensive"
    problems = _cut_text(proposal, "plan") or _plan_problems(plan, MAX_CAMPAIGN_SLOTS if comprehensive else CAMPAIGN_SLOTS)
    if not problems and (require_seo_coverage or "seo" in proposal):
        problems = _seo_problems(proposal.get("seo"), plan)
    if problems:
        raise SystemExit("ERROR: " + "; ".join(problems))
    saved = []
    for c in plan:
        cid, record = c["id"], graph.home / "oma" / "campaigns" / c["id"] / "config.yaml"
        draft = _load(record)
        if not draft.get("installation_state"):  # never touch a campaign that is installed or installing
            _dump(record, {"id": cid, "name": c["name"].strip(), "description": c["description"].strip(),
                           "orchestrator": f"{cid}__orchestrator", "agents": [f"{cid}__{role}" for role in c["agents"]],
                           **{key: draft[key] for key in ("integrations", "integration_connections") if key in draft}})
            checked = _campaign(graph.home, "validate", "campaign", str(record))
            if "error" in checked:
                raise SystemExit(f"ERROR: the draft {record} does not validate: {checked['error']}")
        saved.append({"id": cid, "name": c["name"], "agents": [f"{cid}__{role}" for role in c["agents"]]})
    # Keep scope metadata in onboarding state so campaign records retain their existing schema.
    execution = {c["id"]: {key: c["execution"][key] for key in ("first_deliverable", "evidence", "writes", "social_scope")
                           if key in c["execution"]}
                 for c in plan if "execution" in c}
    state = _load(graph.state_path)
    state.update(campaigns=[c["id"] for c in plan], campaign_execution=execution)
    if "seo" in proposal:
        state["seo_coverage"] = proposal["seo"]
    else:
        state.pop("seo_coverage", None)
    _dump(graph.state_path, state)
    return {"drafts": saved}


def _campaign(home: Path, *args: str) -> dict:
    """The campaign helper against this onboarding's home: a cron script's environment carries no HERMES_HOME."""
    module = "hermes_cli.oma_campaigns"
    invocation = [module + ".sync", *args[1:]] if args[0] == "sync" else [module, *args]
    try:
        done = subprocess.run([sys.executable, "-m", *invocation], capture_output=True, text=True, check=False,
                              timeout=900, env={**os.environ, "HERMES_HOME": str(home)})
    except subprocess.TimeoutExpired:
        return {"error": f"Campaign operation {args[0]!r} timed out"}
    if args[0] == "lifecycle" and done.returncode == 3:
        return {"error": "Select a campaign or default agent model before starting the campaign"}
    if done.returncode != 0:
        return {"error": (done.stderr or done.stdout).strip()[-600:]
                or f"Campaign operation {args[0]!r} exited with status {done.returncode}"}
    return json.loads(done.stdout or "{}")


def _promote_campaign_draft(record: Path, definition: Path) -> None:
    from hermes_cli.oma_campaigns.install import _install_lock

    # Campaign Tools can save a source after the plan was staged. Read the draft
    # under the same lock as Connect so promotion cannot replace that choice.
    with _install_lock(record):
        draft, staged = _load(record), _load(definition)
        if not isinstance(draft, dict) or not isinstance(staged, dict) or staged.get("id") != draft.get("id"):
            raise ValueError("The staged campaign must have the same ID as its saved draft.")
        if draft.get("installation_state") or "kanban_board" in draft:
            raise ValueError("The campaign changed during provisioning. Reload its saved state and retry.")
        declared = [staged.get("integrations", []), draft.get("integrations", [])]
        if not all(isinstance(items, list) and all(isinstance(item, str) for item in items) for items in declared):
            raise ValueError("Campaign integrations must be lists of integration IDs.")
        if "integrations" in staged or "integrations" in draft:
            staged["integrations"] = list(dict.fromkeys(item for items in declared for item in items))
        if "integration_connections" in draft:
            staged["integration_connections"] = draft["integration_connections"]
        _dump(record, staged)


def _install(graph: Graph, cid: str) -> dict:
    """Install and sync campaigns without activating their jobs or starting work."""
    home = graph.home
    record = home / "oma" / "campaigns" / cid / "config.yaml"
    definition = home / "oma" / "staging" / f"{cid}.yaml"
    saved = _load(record)
    state = _load(graph.state_path)
    pending = set(state.get("launching_campaigns") or ())
    if saved.get("installation_state") or "kanban_board" in saved:
        status = _campaign(home, "status", cid)
        error = status.get("error")
    else:
        draft = record.is_file()
        if not definition.is_file():
            return {"id": cid, "state": "draft" if draft else "missing",
                    "error": f"{definition} is missing; its card did not enrich it"}
        if draft:
            try:
                _promote_campaign_draft(record, definition)
            except YAMLError:
                return {"id": cid, "state": "draft", "error": "The draft and staged campaign must contain valid YAML."}
            except (OSError, ValueError) as error:
                return {"id": cid, "state": "draft", "error": str(error)}

        # Persist intent before installation so a retry can distinguish a paused new campaign
        # from a pre-existing one an operator paused.
        pending.add(cid)
        _dump(graph.state_path, {**state, "launching_campaigns": sorted(pending)})
        status = _campaign(home, "install", cid) if draft else _campaign(home, "create", str(definition))
        error = status.get("error")
        if error:
            status = _campaign(home, "status", cid)
    if status.get("state") == "incomplete" and not error:
        error = f"Campaign {cid!r} has an incomplete installation; repair its board and profiles before retrying"
    if cid in pending and status.get("state") == "installed" and not error:
        if status.get("lifecycle_state") != "resumed":
            error = _campaign(home, "sync", cid).get("error")
        if not error:
            pending.remove(cid)
            _dump(graph.state_path, {**_load(graph.state_path), "launching_campaigns": sorted(pending)})
    return {"id": cid, "state": status.get("state", "unknown"), "lifecycle": status.get("lifecycle_state"),
            "kanban_board": status.get("kanban_board"), "agents": status.get("agents", []),
            "integrations": status.get("integrations", []), **({"error": error} if error else {})}


def provision(graph: Graph, when_ready: bool) -> dict:
    """Install campaigns paused once their setup cards finish."""
    state = _load(graph.state_path)
    if when_ready and "provisioned" in state:
        _end_job(graph)
        return {"provisioned": state["provisioned"]}
    statuses = {key: card["status"] for key, card in _ours(graph).items()}
    open_designs = sorted(spec.title for spec in confirmed_stage(campaign_slots(state))
                          if spec.template == "campaign" and statuses.get(spec.key) != "done")
    ids = list(state.get("campaigns") or [])
    if open_designs or not ids:
        waiting = open_designs or ["the playbook card's campaigns (board.py campaigns)"]
        if when_ready:
            return {"waiting": waiting}
        raise SystemExit(f"ERROR: not ready to provision; waiting for {', '.join(waiting)}")
    results = [_install(graph, cid) for cid in ids]
    provisioned = {r["id"]: r["lifecycle"] or "unknown" if r["state"] == "installed" and "error" in r else r["state"]
                   for r in results}
    # An installed campaign whose sync failed reads as its lifecycle ("paused"), so keep the reason beside it.
    errors = {r["id"]: r["error"] for r in results if "error" in r}
    _dump(graph.state_path, {**_load(graph.state_path), "provisioned": provisioned, "provision_errors": errors})
    _end_job(graph)
    return {"campaigns": results, "complete": all(state == "installed" for state in provisioned.values())}


def _end_job(graph: Graph) -> None:
    """One attempt is enough: ``status`` reports a failure, and the onboarding session reruns ``provision``."""
    state = _load(graph.state_path)
    job = state.pop("provisioning_job", None)
    if job:
        _run_hermes(graph, "cron", "remove", job)
        _dump(graph.state_path, state)


def merge_config(home: Path, fragment: Path) -> dict:
    """Parallel cards each own some config keys; merge them one at a time so no card overwrites another."""
    config_path = home / "oma" / "brand" / "config.yaml"
    config_path.parent.mkdir(parents=True, exist_ok=True)
    lock = config_path.with_name(".config.lock")
    deadline = time.monotonic() + 300
    while True:
        try:
            os.close(os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY))
            break
        except FileExistsError:
            if time.monotonic() > deadline:
                raise SystemExit(f"ERROR: {lock} is held by another card; retry shortly")
            time.sleep(1)
    try:
        config = _load(config_path)
        update = _load(fragment)
        for key, value in update.items():
            if isinstance(value, dict) and isinstance(config.get(key), dict):
                config[key] = {**config[key], **value}
            else:
                config[key] = value
        _dump(config_path, config)
        return {"merged": sorted(update)}
    finally:
        lock.unlink(missing_ok=True)


def _block_reason(graph: Graph, task_id: str) -> str | None:
    """A worker's block reason is in the card's events; ``last_failure_error`` holds only dispatch and crash errors."""
    shown = json.loads(_run_hermes(graph, "kanban", "--board", BOARD, "show", task_id, "--json"))
    blocks = [event for event in shown.get("events") or [] if event.get("kind") == "blocked"]
    return (blocks[-1].get("payload") or {}).get("reason") if blocks else None


def status(graph: Graph) -> dict:
    existing = _ours(graph)
    cards = [{"key": key, "id": t["id"], "status": t["status"], "title": t["title"],
              "failure": t.get("last_failure_error"),
              "block_reason": _block_reason(graph, t["id"]) if t["status"] == "blocked" else None}
             for key, t in existing.items()]
    counts: dict[str, int] = {}
    for item in cards:
        counts[item["status"]] = counts.get(item["status"], 0) + 1
    state = _load(graph.state_path)
    return {"board": BOARD, "url": state.get("url"), "description": state.get("description"),
            "files": state.get("files", []), "counts": counts, "cards": cards,
            "first_stage_created": all(key in existing for key in _first_keys(existing)),
            "stage": "confirmed" if state.get("confirmed_at") else "first",
            "requested": [name for name, flag in (("competitors", "competitors_at"), ("ads", "ads_at")) if state.get(flag)],
            "awaiting_confirmation": (_first_done(existing) and _revisions_done(existing, state)
                                      and not state.get("confirmed_at")),
            "revisions": int(state.get("revisions") or 0),
            "campaigns": state.get("campaigns", []), "provisioned": state.get("provisioned", {}),
            "provision_errors": state.get("provision_errors", {})}


# command -> (extra arguments, handler); ``brief`` prints Markdown, the rest JSON
COMMANDS = {
    "start": ((("--url", {}), ("--description-file", {"type": Path}), ("--file", {"action": "append", "default": []}),
               ("--synthesis-model", {})),
              lambda graph, args: start(graph, args.url, _read_description(args.description_file), args.file)),
    "confirm": ((("--keep-paused", {"action": "store_true", "help": "Require paused setup (also the default)"}),),
                lambda graph, args: confirm(graph)),
    "competitors": ((), lambda graph, args: competitors(graph)),
    "ads": ((), lambda graph, args: ads(graph)),
    "revise": ((("--request-file", {"type": Path, "required": True}),),
               lambda graph, args: revise(graph, args.request_file)),
    "brief": ((("key", {}),), lambda graph, args: brief(graph, args.key)),
    "slots": ((), lambda graph, args: slots(graph)),
    "campaigns": ((("plan", {"type": Path}), ("--require-seo-coverage", {"action": "store_true"})),
                  lambda graph, args: campaigns(graph, args.plan, require_seo_coverage=args.require_seo_coverage)),
    "merge-config": ((("file", {"type": Path}),), lambda graph, args: merge_config(graph.home, args.file)),
    "provision": ((("--when-ready", {"action": "store_true"}),), lambda graph, args: provision(graph, args.when_ready)),
    "status": ((), lambda graph, args: status(graph)),
}


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    for name, (extra, _) in COMMANDS.items():
        command = sub.add_parser(name)
        command.add_argument("home", type=Path)
        for flag, options in extra:
            command.add_argument(flag, **options)
    args = parser.parse_args(argv)
    graph = Graph(args.home.resolve(), getattr(args, "synthesis_model", None))
    lock = (nullcontext() if args.command in {"brief", "merge-config", "status"}
            else skill_file_lock(graph.state_path.with_suffix(".lock")))
    with lock:
        result = COMMANDS[args.command][1](graph, args)
    print(result if isinstance(result, str) else json.dumps(result, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
