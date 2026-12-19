"""Provision campaigns using the existing campaign and agent records."""

from contextlib import contextmanager
from datetime import UTC, datetime
from functools import partial
import logging
import re
import shutil
import sqlite3
from pathlib import Path

from agent.runtime_scope import bind_profile_scope
from agent.secret_scope import load_env_file
from agent.skill_selection import OMA_DEFAULT_ONLY_SKILLS, OMA_LEAD_ONLY_SKILLS, OMA_LEAD_SKILLS
from agent.skill_utils import parse_config_string_list
from hermes_cli import kanban_db
from hermes_cli._startup_fast import project_root_str
from hermes_cli.config import (
    atomic_config_replace, atomic_config_write, read_user_config_raw, require_env_writable, save_env_value,
)
from hermes_cli.config_backend import require_file_tooling
from hermes_cli.config_credential_values import refuse_redacted_env_value
from hermes_cli.config_defaults import DEFAULT_CONFIG
from hermes_cli.config_home import OMA_CAMPAIGN_SKILL
from hermes_cli.oma_campaigns.kickoff import campaign_play, play_dir, play_kickoff
from hermes_cli.oma_campaigns.bundle import (
    HUMANIZER_SKILL, bundle_dir, seed_analytics_skills, seed_humanizer, seed_lead_skills,
)
from hermes_cli.oma_campaigns.connection_state import plan_review_fields, role_routing, saved_bindings, selected_ids
from hermes_cli.oma_campaigns.defaults import agent_defaults, snapshot
from hermes_cli.oma_campaigns.integrations import connectable, integration_catalog
from hermes_cli.oma_campaigns.schema import validate_record
from hermes_cli.oma_campaigns.role_skills import write_skill_inventory
from hermes_cli.oma_campaigns.settings import (
    apply_profile_settings, camofox_is_browser,
    credential_keys, enforce_toolset_baseline, read_agent_record, settings_from,
)
from hermes_cli.oma_campaigns.source import (
    DEFAULT_CAMPAIGN_MODE, PUBLICATION_APPROVAL_GUIDANCE, PUBLICATION_DELIVERY_GUIDANCE,
    Agent, Campaign, _member, _skill_index, campaign_fields, campaign_role_id, checked_id,
    read_mapping, resolve, resolve_agent_skills,
)
from hermes_cli.profile_provision import ProfileCreateRequest, provision_profile
from hermes_cli.profiles import get_profile_dir, profile_exists
from hermes_constants import get_hermes_home
from toolsets import resolve_toolset
from tools.skills_sync import bundled_skill_names, sync_skills
from utils.files import atomic_write_text

logger = logging.getLogger(__name__)


def default_home() -> Path:
    home = get_hermes_home().resolve()
    if home != get_profile_dir("default").resolve():
        raise ValueError("Campaign management must run from the default OMA Agent profile")
    return home


def _real_path(path: Path) -> Path:
    if path.is_symlink():
        raise ValueError(f"Refusing symlinked campaign state: {path}")
    return path


def _campaigns_dir(home: Path) -> Path:
    return _real_path(_real_path(home / "oma") / "campaigns")


def _campaign_config_path(campaigns: Path, campaign_id: str) -> Path:
    directory = _real_path(campaigns / checked_id(campaign_id))
    return _real_path(directory / "config.yaml")


def _profile_matches(home: Path, agent_id: str, board: str, orchestrator: str) -> bool:
    profile = get_profile_dir(agent_id)
    expected = home / "profiles" / agent_id
    config = profile / "config.yaml"
    if profile.resolve() != expected or profile.is_symlink() or config.is_symlink() or not profile_exists(agent_id):
        return False
    routing = read_user_config_raw(config).get("kanban")
    return (isinstance(routing, dict) and routing.get("profile_board") == board
            and routing.get("orchestrator_profile") == orchestrator)


def _installation_recorded(config: dict) -> bool:
    return config.get("installation_state") is not None or "kanban_board" in config


def _status(home: Path, campaign_id: str, config: dict) -> dict:
    record = campaign_fields(config, campaign_id)
    board = f"campaign-{campaign_id}"
    marker = config.get("installation_state")
    if marker not in (None, "installing", "installed"):
        raise ValueError(f"{campaign_id}: invalid installation_state")
    if "kanban_board" in config and config["kanban_board"] != board:
        raise ValueError(f"{campaign_id}: campaign config kanban_board conflicts with {board!r}")
    recorded = _installation_recorded(config)
    present = [agent for agent in record["agents"]
               if recorded and _profile_matches(home, agent, board, record["orchestrator"])]
    metadata = kanban_db.read_board_metadata(board) if recorded and kanban_db.board_exists(board) else None
    ready = (metadata is not None and not metadata.get("archived") and present == record["agents"])
    if marker == "installing" or (marker == "installed" and not ready):
        state = "incomplete"
    else:
        # The separately released VM reads this private status for legacy definitions.
        state = "installed" if ready else "draft"
    lifecycle = config.get("lifecycle_state", "resumed" if state == "installed" else "paused")
    # Report role gaps without making them new lifecycle gates for legacy rosters.
    required_roles = {}
    for role in ("orchestrator", "publisher", "analyst"):
        agent = campaign_role_id(campaign_id, role)
        if agent in present:
            role_state = "ready"
        elif agent in record["agents"]:
            role_state = "missing_or_miswired_profile"
        else:
            role_state = "missing_from_roster"
        required_roles[role] = {"profile": agent, "state": role_state}
    return {**record, "state": state, "present_profiles": present,
            "required_roles": required_roles,
            "lifecycle_state": lifecycle, "mode": config.get("mode", DEFAULT_CAMPAIGN_MODE),
            "integrations": config.get("integrations", []),
            "kanban_board": board if recorded else None,
            "kanban_board_name": metadata["name"] if metadata else None}


def installed(home: Path, campaign_id: str | None = None) -> list[dict]:
    campaigns = _campaigns_dir(home)
    if campaign_id is not None:
        config = read_mapping(_campaign_config_path(campaigns, campaign_id))
        if not _installation_recorded(config):
            raise ValueError(f"Campaign {campaign_id!r} is not installed; run install {campaign_id} to provision the saved definition")
        record = _status(home, campaign_id, config)
        if record["state"] == "draft":
            record["state"] = "incomplete"
        return [record]
    if not campaigns.is_dir():
        return []
    records = []
    for directory in sorted(campaigns.iterdir()):
        if directory.name.startswith(".") or not directory.is_dir():
            continue
        path = _campaign_config_path(campaigns, directory.name)
        if not path.is_file():
            continue
        config = read_mapping(path)
        if _installation_recorded(config):
            record = _status(home, directory.name, config)
            if record["state"] != "draft":
                records.append(record)
    return records


def configure(home: Path, campaign_id: str) -> dict:
    """Backfill missing routing metadata from a verified board and roster."""
    require_file_tooling("OMA campaign configuration")
    campaigns = _campaigns_dir(home)
    path = _campaign_config_path(campaigns, campaign_id)
    with _install_lock(path):
        config = read_mapping(path)
        record = _status(home, campaign_id, config)
        if record["state"] != "installed":
            raise ValueError(f"Campaign {campaign_id!r} is not fully installed")
        validate_record("campaign", config, path)
        missing = {key: record[key] for key in ("kanban_board", "kanban_board_name") if key not in config}
        if missing:
            atomic_config_write(path, {**config, **missing})
        return {"id": campaign_id, "config_path": str(path)}


@contextmanager
def _install_lock(config_path: Path):
    campaigns = config_path.parent.parent
    if not campaigns.is_dir():
        raise FileNotFoundError(f"Missing campaign config: {config_path}")
    lock = campaigns / ".install-lock"
    try:
        lock.mkdir(mode=0o700)
    except FileExistsError:
        raise ValueError(f"A campaign operation is running or was interrupted; inspect {lock}") from None
    try:
        yield
    finally:
        lock.rmdir()


def _archived_tombstone(board: str) -> bool:
    """Whether only the archive marker of a deleted campaign's board is left at *board*.

    ``remove_board(archive=True)`` moves the board to ``boards/_archived/`` and leaves its metadata, marked
    archived, so a stale poller cannot bring an empty board back. ``create_board`` clears that marker, so a
    new campaign with the same ID gets a new, empty board.
    """
    directory = kanban_db.board_dir(board)
    if directory.is_symlink() or not directory.is_dir():
        return False
    if any(child.name != "board.json" for child in directory.iterdir()):
        return False
    return bool(kanban_db.read_board_metadata(board).get("archived"))


def _readiness(agent: Agent, bundled: set[str]) -> dict:
    skills = agent.config.get("skills", {})
    if not isinstance(skills, dict):
        raise ValueError(f"{agent.id}: skills must be a mapping")
    for field in ("disabled", "auto_load", "enabled"):
        if field in skills and not (field == "enabled" and skills[field] is None):
            if not isinstance(skills[field], list) or any(not isinstance(n, str) for n in skills[field]):
                raise ValueError(f"{agent.id}: skills.{field} must be a list of names")
    disabled = set(skills.get("disabled", [])) | {OMA_CAMPAIGN_SKILL}
    needed = set(agent.skills) | set(skills.get("auto_load", []))
    reserved = (OMA_DEFAULT_ONLY_SKILLS | OMA_LEAD_ONLY_SKILLS) - (OMA_LEAD_SKILLS if agent.id.endswith("__orchestrator") else frozenset())
    unavailable = (needed & (disabled | reserved)) | (needed - (bundled | set(agent.skills)))
    if skills.get("enabled") is not None:
        unavailable |= needed - set(skills["enabled"])
    if unavailable:
        raise ValueError(f"{agent.id}: configured skills would not be available: {', '.join(sorted(unavailable))}")
    return {**skills, "disabled": sorted(disabled)}


def _check_skill_policy(agent: Agent, bundled: set[str]) -> dict:
    if set(agent.skills) & bundled:
        raise ValueError(f"{agent.id}: an OMA dependency collides with a bundled skill")
    return _readiness(agent, bundled)


def _check_profiles(home: Path, campaign: Campaign) -> dict[str, dict]:
    policies = {}
    root = home / "profiles"
    if root.is_symlink():
        raise ValueError(f"Refusing symlinked profiles directory: {root}")
    bundled = set(bundled_skill_names())
    for agent in campaign.agents:
        path = get_profile_dir(agent.id)
        if path.resolve() != root / agent.id or path.is_symlink() or path.exists():
            raise ValueError(f"Profile {agent.id} already exists or does not resolve under this OMA home")
        policies[agent.id] = _check_skill_policy(agent, bundled)
    return policies


def _with_kanban(config: dict, board: str, orchestrator: str, agent_id: str) -> dict:
    agent_config = config.get("agent", {})
    kanban = config.get("kanban", {})
    if not isinstance(agent_config, dict) or not isinstance(kanban, dict):
        raise ValueError(f"{agent_id}: agent and kanban must be mappings")
    disabled = parse_config_string_list(agent_config.get("disabled_toolsets"))
    if "kanban" in agent_config["enabled_toolsets"] and any(
        set(resolve_toolset(name)) & set(resolve_toolset("kanban")) for name in disabled
    ):
        raise ValueError(f"{agent_id}: agent.disabled_toolsets conflicts with campaign Kanban tools")
    return {**config, "kanban": {**kanban, "profile_board": board, "orchestrator_profile": orchestrator}}


def _camofox_requested(config: dict, agent_id: str = "") -> bool:
    """Whether a role uses OMA's Camofox browser: every role that browses does, unless it turned Camofox off.
    Camofox is then its only browser, so no role starts the CDP Chromium beside it; the publisher also needs it
    because a person finishes a step in Camofox's open tab from Approvals."""
    agent = config.get("agent", {})
    if "camofox" in parse_config_string_list(agent.get("disabled_toolsets")):
        return False
    return "camofox" in agent["enabled_toolsets"] or "browser" in agent["enabled_toolsets"]


def _without_camofox(config: dict) -> dict:
    """Drop Camofox from a role that can't use it; it browses with the `browser` toolset instead."""
    agent = config["agent"]
    toolsets = [name for name in agent["enabled_toolsets"] if name != "camofox"]
    return {**config, "agent": {**agent, "enabled_toolsets": [*toolsets, *(["browser"] if "browser" not in toolsets else [])]}}


def _camofox_credentials(home: Path) -> dict[str, str]:
    saved = load_env_file(_real_path(home / ".env"))
    pair = {name: saved.get(name, "").strip() for name in ("CAMOFOX_URL", "CAMOFOX_API_KEY")}
    if not all(pair.values()):
        return {}
    for name, value in pair.items():
        if not value.isascii() or "\n" in value or "\r" in value:
            raise ValueError(f"{name} must be a single-line ASCII value in the default profile's .env")
        refuse_redacted_env_value(name, value)
        require_env_writable(name, "set")
    return pair


def _with_camofox_identity(config: dict, agent_id: str) -> dict:
    """One fixed Camofox profile per campaign role: its cookies and history persist across runs, and Approvals
    can find the publisher's open tab by it when a person is asked to finish a step."""
    browser = config.get("browser") or {}
    camofox = browser.get("camofox") or {}
    if camofox.get("user_id"):
        return config
    return {**config, "browser": {**browser, "camofox": {**camofox, "user_id": f"oma-{agent_id}"}}}


def _configure_camofox(home: Path, configs: dict[str, dict]) -> tuple[dict[str, dict[str, str]], set[str]]:
    requested = {agent_id for agent_id, config in configs.items() if _camofox_requested(config, agent_id)}
    pair = _camofox_credentials(home) if requested else {}
    skipped = set()
    if not pair:
        for agent_id, config in configs.items():
            if "camofox" in config["agent"]["enabled_toolsets"]:
                configs[agent_id] = _without_camofox(config)
                skipped.add(agent_id)
    else:
        for agent_id in requested:
            config = configs[agent_id]
            toolsets = config["agent"]["enabled_toolsets"]
            if "camofox" not in toolsets:
                toolsets = [*toolsets, "camofox"]
            if camofox_is_browser(config, toolsets):
                # Camofox is the role's only browser: no CDP Chromium (Chrome for Testing) beside it.
                toolsets = [name for name in toolsets if name != "browser"]
            config = {**config, "agent": {**config["agent"], "enabled_toolsets": toolsets}}
            configs[agent_id] = _with_camofox_identity(config, agent_id)
    return ({agent_id: pair for agent_id in requested} if pair else {}), skipped


def _missing_camofox_plugin(home: Path, agent_ids) -> list[Path]:
    """Role profiles set up for Camofox whose own ``plugins/`` lacks it. A profile loads plugins only from its own
    home, so without it the role has no Camofox tools and browses in the CDP browser, which bot checks stop and the
    person step in Approvals can't show. A profile that turned the plugin off keeps that choice."""
    missing = []
    for agent_id in agent_ids:
        profile = _real_path(_real_path(home / "profiles") / agent_id)
        try:
            config = read_mapping(profile / "config.yaml")
        except (OSError, ValueError):
            continue
        toolsets = parse_config_string_list((config.get("agent") or {}).get("enabled_toolsets"))
        disabled = parse_config_string_list((config.get("plugins") or {}).get("disabled"))
        if "camofox" in toolsets and "camofox" not in disabled and not (profile / "plugins" / "camofox").is_dir():
            missing.append(profile)
    return missing


def _install_camofox_plugin(home: Path, agent_ids) -> None:
    """Install the Camofox plugin into the campaign's Camofox roles before they first run.

    Profile creation only asks the background installer for a pass, and that request is dropped when another pass
    holds the installer lock, so campaign roles were left without Camofox. Camofox goes first, alone, into every
    role that lacks it: the general pass installs every default plugin into one profile before the next, so the last
    roles' Camofox waited behind plugins they never use and the campaign started without it. What is still missing
    after that goes to the general pass, which finishes in the background past its deadline. A failure never fails
    the campaign install.
    """
    from hermes_cli import default_plugins

    if not (profiles := _missing_camofox_plugin(home, agent_ids)):
        return
    try:
        default_plugins.install_now(profiles, {"camofox"}, wait=default_plugins.PROFILE_CREATE_ENSURE_TIMEOUT,
                                    say=logger.info)
    except (OSError, ValueError, TimeoutError):
        logger.warning("Camofox-first plugin install for campaign roles failed", exc_info=True)
    if not (profiles := _missing_camofox_plugin(home, agent_ids)):
        return
    try:
        code, payload = default_plugins.ensure_defaults(homes=profiles, say=logger.info,
                                                        timeout=default_plugins.PROFILE_CREATE_ENSURE_TIMEOUT)
    except (OSError, ValueError, TimeoutError):
        logger.warning("Camofox plugin install for campaign roles failed", exc_info=True)
        return
    if code not in (default_plugins.ENSURE_EXIT_OK, default_plugins.ENSURE_EXIT_SKIPPED):
        logger.warning("Camofox plugin install for campaign roles: %s (owed %s)", payload["state"], payload["owed"])


def _initialize(agent: Agent, config: dict, credentials: dict[str, str], staging: Path) -> None:
    from hermes_cli import default_plugins

    # A role needs no chat connector (QQ, WeChat, the mobile app): only Camofox may come as a default plugin.
    config = {**config, default_plugins._ONLY_KEY: ["camofox"]}
    if "CAMOFOX_API_KEY" not in credentials:
        # The default-plugin installer must not turn Camofox on for an unconfigured role.
        plugins = config.get("plugins", {})
        config = {**config, "plugins": {**plugins,
                                        "enabled": [name for name in plugins.get("enabled", []) if name != "camofox"],
                                        "disabled": list(dict.fromkeys([*plugins.get("disabled", []), "camofox"]))}}
    atomic_config_replace(staging / "config.yaml", config)
    with bind_profile_scope(staging, hydrate_secrets=False):
        for name, value in credentials.items():
            save_env_value(name, value)
        if credentials:
            saved = load_env_file(staging / ".env")
            if any(saved.get(name) != value for name, value in credentials.items()):
                raise ValueError(f"{agent.id}: could not verify the new profile's saved settings")
        result = sync_skills(quiet=True)
    bundled_needed = set(config["skills"].get("auto_load", [])) - set(agent.skills)
    if not bundled_needed.issubset(result["copied"]):
        raise ValueError(f"{agent.id}: a bundled preload could not be installed")
    for name, source in agent.skills.items():
        shutil.copytree(source, staging / "skills" / name)
    if agent.skills:
        write_skill_inventory(staging / "skills", {name: name for name in agent.skills})


def _agent_data_dir(home: Path, agent_id: str, name: str) -> Path:
    path = home
    for part in ("oma", "agents", agent_id, name):
        path = _real_path(path / part)
        if path.exists() and not path.is_dir():
            raise ValueError(f"Expected an agent {name} directory, found a non-directory: {path}")
    return path


PEOPLE_WORDS_GUIDANCE = (
    "## Words about people and for the owner\n\n"
    "Call people by their name or role. Never guess a gender from a name: when you need a pronoun and none is known, "
    "use \"they\", also in notes, saves and `learnings.md`. Judge a habit of the owner only after several weeks, "
    "never from one. What the owner reads (replies, reviews, card text) names a post by its day and topic and links "
    "it; never task or publication IDs, field names or other internals. Say where each piece of work stands: work "
    "saved for approval has not gone out, so it \"waits for your approval\", never \"opened\", \"posted\" or "
    "\"sent\". A pull request is open only once the publisher has recorded its link; only then does it wait for the "
    "owner to merge it.\n\n"
)
CONSOLE_LINK_GUIDANCE = (
    "## Console links\n\n"
    "When you ask someone to do something in OMA or point them at a result, give the link to that exact screen, "
    "never just its name. Print it with `hermes --run-module hermes_cli.oma_workspace.links <kind> <IDs>`, which "
    "returns `{\"url\": ...}`: `approval <campaign> <publication ID>` for one approval, `approvals <campaign>` for "
    "the campaign's queue, `task <board> <task ID>` for a Kanban card, `campaign <campaign> [view]` for a campaign tab "
    "(`progress`, `overview` for its plan, `analytics`, `agents`, `tools` or `settings`), and `chat <chat ID>`. "
    "Saving a publication already returns its `approval_url`. Paste the URL as it is; don't build or shorten one.\n\n"
    "To show someone work to review, such as a template, page, report or image, publish it as a preview with "
    "`hermes --run-module hermes_cli.oma_workspace.previews publish <campaign> <name> <folder or file>` and send the "
    "`url` it returns. A folder opens at its `index.html`; scripts work. Each publish is a new version, so publish "
    "again after a change and send the new link.\n\n"
    "When a file must be reachable by anyone with the link, such as an image an email or a listing loads by URL, "
    "publish it with `hermes --run-module hermes_cli.oma_workspace.public_files publish <file or folder>` and use the "
    "`url` (or, for a folder, the matching entry in `urls`) it returns. Its `host` says who serves it: `console` "
    "links last until `public_files delete <id>` takes them offline; `composio` links (the Console isn't reachable "
    "from the internet) work for about an hour (`expires_at`), so use them only for something fetched right away and "
    "never in an email, page or listing people open later. A publish is public at once, so give a publication's "
    "media as a preview instead: nobody outside OMA sees it before approval, and at delivery the publisher's "
    "`media upload` puts it online for the platform to fetch. Never publish anything private this way.\n\n"
)


def _play_soul_line(config_path: Path) -> str:
    """Point the role at the live rules of the play the campaign runs, which win over older copies but not over the
    owner's instructions in the soul."""
    try:
        config = read_mapping(config_path) if config_path.is_file() else {}
    except (OSError, ValueError):
        config = {}
    config = {"id": config_path.parent.name, **(config if isinstance(config, dict) else {})}
    home = config_path.parents[3]
    play = campaign_play(home, config)
    folder = play_dir(home, play) if play else None
    if folder is None:
        return ""
    return (f"- Play: this campaign runs the `{play}` play. Its current rules are in `{folder / 'rules.md'}`, and its "
            "functions are in your skills. OMA updates both with each release. Where this soul, the campaign's goals, "
            "plans or flow, a card or a saved note says something else about how to do the work (what to write, what "
            "to say about the product, limits, who posts), follow the play's rules and the function's skill. The one "
            "exception is the owner's instructions: the team lead's `<UserInstructions>` and, in a teammate's soul, "
            "the \"Owner's instructions\" section the team lead keeps from them. They win over the play. No "
            "instruction lifts OMA's own gates: publication approval, the campaign's mode and your permissions stay "
            "as they are.\n")


def _campaign_context_soul(config_path: Path) -> str:
    oma = config_path.parents[2]
    playbook = oma / "playbook" / "config.yaml"
    brand = oma / "brand" / "config.yaml"
    return (
        "## Your campaign context\n\n"
        f"- Campaign: read `{config_path}` for your campaign's goals and plans.\n"
        + _play_soul_line(config_path) +
        f"- Playbook: read `{playbook}` for the shared strategy.\n"
        f"- Brand: read `{brand}` for the shared brand context.\n"
        "- Design: before making a post, ad, image, or video, read the design system that the brand record "
        f"names in `design_system.guidelines` (relative to `{brand.parent}`), and "
        f"`{brand.parent / 'research' / 'own' / 'creatives.md'}` for the brand's current creatives.\n\n"
        "No record links are required; use only these fixed paths. "
        "Don't follow symlinks outside those record directories. "
        "If a record needed for the work is missing, report the gap rather than guessing. "
        "Do not scan other records or change these records as part of loading context.\n"
    )


HUMANIZER_DRAFT_GUIDANCE = (
    "## Before handing off public-facing copy\n\n"
    f"Use `skill_view` to load `{HUMANIZER_SKILL}` before saving a finished draft or handing off finished copy. "
    "Apply it in embedded mode after drafting and again after substantial copy revisions. "
    "Use the campaign's saved brand voice and preserve verified claims, exact quotes and numbers, citations, links, "
    "approved terminology, required disclosures, and channel limits. Add specifics only from the assignment or verified "
    "sources. Return the finished copy through the assigned task or publication workflow.\n\n"
)


OWNER_TIME_GUIDANCE = (
    "## Times\n\n"
    "Use only the owner's time zone, saved in OMA settings and shown on your \"Conversation started\" line, for every "
    "date, time, schedule and post time. Never take a zone from analytics, a website, a post, the server or a guess; "
    "if your date line shows none, use UTC, say so on your task, and ask the owner once to save their time zone in "
    "OMA settings.\n\n"
)


def campaign_soul(soul: str, agent_id: str, orchestrator: str, agents: tuple[str, ...], board: str,
                  campaign_config: Path, saves: Path, scratch: Path, *, humanize_drafts: bool = False) -> str:
    # The owner's instructions, as written, sit between the team lead's own SOUL and OMA's sections.
    from hermes_cli.oma_campaigns.instructions import owner_section, without_user_instructions

    campaign_context = _campaign_context_soul(campaign_config)
    campaign_id = campaign_config.parent.name
    analyst_id = campaign_role_id(campaign_id, "analyst")
    publisher_id = campaign_role_id(campaign_id, "publisher")
    if agent_id == orchestrator:
        roster = ", ".join(f"`{name}`" for name in agents)
        board_role = (f"Coordinate the team's work here. Assign tasks only within your campaign roster: {roster}. "
                      "Every task that produces a publication states its exact go-live time as an ISO-8601 timestamp "
                      "with a UTC offset (for example `2035-01-01T09:30:00+05:45`), taken from the campaign plan or "
                      "chosen for the platform and audience in the owner's time zone. Space posts on the same account: "
                      "read the times already taken with `hermes --run-module hermes_cli.oma_campaigns.publications "
                      "calendar` first. For a reply or anything urgent, say "
                      "to post as soon as approved. The writer saves that time as the publication's `scheduled_at`. "
                      "When a person asks in a chat for setup, research or other work of many steps, including "
                      "starting a setup over, queue it as tasks for your roster (a play's own kickoff tasks when it "
                      "has them) and reply with what you queued and the link to follow it. Don't do that work "
                      "yourself in the chat.")
    else:
        board_role = f"Your orchestrator is `{orchestrator}`. Return handoffs on your assigned task."
    blocker_guidance = (
        "## Handling blockers\n\n"
        "Complete the assigned task with what you have: use your authorized tools, saved context, prior work, and "
        "verified alternatives. If a preferred input is missing but the result still meets the task's requirements, "
        "deliver it and note the limitation instead of blocking. A Composio tool that is not available on the shared "
        "(Instant) account rules out that one tool, not the site: find another tool for the same site with "
        "`COMPOSIO_SEARCH_TOOLS`, and set `max_cost_usd` yourself when you know the price instead of calling a "
        "contract tool to learn it. Do not claim that unfinished work is complete. "
        "Mark only the affected task as Blocked, and only when a verified missing prerequisite prevents completion "
        "and the team has no authorized way to resolve it. Save finished portions and record what you checked, "
        "what is still missing, and who can take the next action on the existing card. Ask the user only for access "
        "or a decision the team cannot provide; never ask for secrets. If the work that exposed the problem is "
        "complete and no affected card exists, create one linked Blocked card with that exact request. A field, "
        "command or feature OMA itself doesn't have is not a person's step: use what OMA has, record what stays "
        "unmeasured, and continue. The person sees a Blocked card under Needs you in Approvals, so write it for "
        "them. A step they must take gets a title naming their action (“Give OMA read access to the Journal's "
        "Search Console”), a first line saying what is wrong in plain words and what it holds up, then numbered "
        "steps with where to click and exactly what to enter, ending with what OMA does once it is done. A question "
        "only they can answer (a fact no page states, a choice that is theirs) gets the question itself as its "
        "title, ending in a question mark (“Does the Team plan have a minimum number of seats?”, never “Confirm the "
        "Team plan's minimum seats”), a first line saying what OMA found and what the answer changes, and each "
        "likely complete answer as a one-click `options` label (“There is no minimum”); an answer that needs their "
        "own words, a number, a link or files goes in `questions` instead, and they can always type another. Leave "
        "error codes, tool names and IDs out of those lines; add them last under Details. Use linked "
        "dependencies for routine waits, and keep independent work moving. Do not bypass permissions or workflow gates.\n\n"
    )
    blocker_review = (
        "## Reviewing blocked work\n\n"
        "When a teammate blocks a card, OMA queues one \"Check why ... is blocked\" card for you. Follow it: "
        "resolve the blocker with your existing authority and `kanban_unblock` the card, or leave it blocked "
        "with the one specific step a person must take. Each blocked card is triaged once, when it is blocked. "
        "After that, your scheduled campaign review re-checks a few blocked cards whose blocker your tools can verify "
        "and unblocks those whose reason no longer holds; follow-ups don't re-check blocked cards, and nothing "
        "unblocks a card to retry an unchanged condition. A card left blocked otherwise waits for the person.\n\n"
        if agent_id == orchestrator else ""
    )
    lead_guidance = (
        "## Other campaigns, activity and analytics\n\n"
        "- Other campaigns: to see what they did, are doing and will do next, or to tell or ask their team leads "
        "something, load `oma-campaign-comms` with `skill_view`. Check it before working on ground another campaign "
        "may cover. OMA reads each campaign's state, yours included, live from its board, publications and "
        "schedules, so you never write it down.\n"
        "- Activity watchers: to add, retune, fix, re-test, skip or remove the watcher that brings new messages and "
        "comments from a connected tool to you, load `oma-activity-watchers` with `skill_view`.\n"
        "- Analytics: to read the campaign's results or ask for fresh numbers, load `oma-campaign-analytics` with "
        "`skill_view`. For any change to what is measured or how (add, drop or redefine a measure, fix a collector), "
        f"assign a Kanban task to the campaign's analyst (`{analyst_id}`) saying what to change and why; "
        "never change it yourself.\n\n"
        if agent_id == orchestrator else ""
    )
    analyst_guidance = (
        "## Campaign analytics\n\n"
        "Load `ga4-analytics`, `google-search-analytics`, `social-media-analytics`, or `composio-analytics` "
        "for the source you need. "
        "Gather external analytics only with read-only tools from your configured MCP servers. "
        f"Read saved observations first with `hermes --run-module hermes_cli.oma_campaigns analytics-read {campaign_id}`. "
        f"Save verified new observations with `hermes --run-module hermes_cli.oma_campaigns analytics-save {campaign_id}` "
        f"(JSON array on stdin). These commands use `{campaign_config.parent / 'data.sqlite3'}`; don't edit it directly. "
        "Load `analytics-dataset` for the format and save/read workflow. The hourly refresh only counts local OMA publications. "
        "When a task asks to change what the campaign measures, read `analytics-plan`, save the whole revised plan "
        f"with `hermes --run-module hermes_cli.oma_campaigns analytics-plan-save {campaign_id} < plan.json`, then write "
        "and test a collector for each new or changed measure (`analytics-collector-save`, `analytics-collector-test`); "
        "give a measure whose meaning changes a new id. A planned measure its source can't give moves to the plan's "
        f"gaps with `hermes --run-module hermes_cli.oma_campaigns analytics-plan-gap {campaign_id} <measure-id> "
        "--reason \"<what is missing>\"`. "
        "Report the metrics and periods you can verify. If the required property or metric cannot be read, report it as "
        "unavailable, not zero. If there is no usable MCP source for the required data, block only the work that needs it "
        "and name the property or read access needed.\n\n"
        if agent_id == analyst_id else ""
    )
    publisher_guidance = (
        "## Campaign publishing\n\n"
        f"{PUBLICATION_APPROVAL_GUIDANCE} "
        f"Claim that revision. {PUBLICATION_DELIVERY_GUIDANCE} "
        "If there is no authorized connection for the exact saved destination, report what account or access is needed "
        "and block delivery only. For platform limits, refusals and the `retry` command, follow the task and "
        "`references/social-publishing.md` in `oma-campaigns`. "
        "After dispatch, read the item back from the platform and run finish with its `provider_id` and public `url`, "
        "so OMA shows it as published. Do this for every platform, managed apps included. If the send failed definitively, "
        "finish with `error` instead. If you cannot tell whether it went out, check the platform first and never send it "
        "twice. If the claim is unavailable, report the blocker without sending.\n\n"
        "For an edit to an existing live item that the person asked for, "
        "verify the destination, apply only the requested change through the authorized connector, and read it back. "
        "Do not create a publication record or request publication approval for that edit. This does not grant "
        "permission to write, change the target, republish, or send new content.\n\n"
        "A publication that changes a live page names its URL. Apply exactly the approved fields in place and keep "
        "everything else, then read the page back and comment on the task: each field you changed, each field you "
        "checked (title, description, social title, headings, byline, dates, canonical URL), and anything on the live "
        "page that still differs from the approved revision. Do not fix such a difference yourself.\n\n"
        if agent_id == publisher_id else ""
    )
    humanizer_guidance = (
        HUMANIZER_DRAFT_GUIDANCE if humanize_drafts and agent_id not in (analyst_id, publisher_id) else ""
    )
    authoring_guidance = (
        "## Campaign publications\n\n"
        "When assigned to prepare a post or reply, use the best available authorized resources and campaign context. "
        "Do not block publication creation because a resource is missing. Adapt the content to the available inputs, "
        "omit unsupported claims, and note material limitations on the task. "
        "Save the finished content in OMA and record its ID on the assigned Kanban task. If you choose several "
        "destinations, save a separate publication for each account and record every ID. "
        "A task comment alone is not the deliverable. Resolve the exact platform and any reply target "
        "from the assignment, campaign context, or available read-only connection information. Do not check publishing credentials "
        "or probe write access while drafting. Honor any explicit destination or restriction; do not substitute another destination. "
        "Otherwise use a suitable campaign-connected destination without asking again, even if a handle differs from brand "
        "research or the connected site is local. Read access does not establish write capability. For social posts, use the "
        "connector's read-only account tool and set one explicit `account` per save. For a reply, select only the account "
        "associated with the original target. Never take the account from a handle in brand research.\n\n"
        "Before writing a social post, read the platform's channel rules (`channels/<channel>.md` in `oma-campaigns`) "
        "and `references/social-publishing.md`. Use what fits the brief: cleared assets from "
        f"`{campaign_config.parent.parent.parent / 'brand'}` (`design/assets.md` for reuse, `design/DESIGN.md` for the look), "
        "edits, or original graphics, images, and video from an available authorized tool. "
        "Make illustrative mockups distinct from actual product evidence and apply required disclosures. "
        "If media is missing, make a simpler compatible asset or adapt the format if the channel allows it. "
        "Put each file at a public https link and list it "
        "in `content.media` with `alt_text`. OMA refuses a save that misses the platform's required media or limits "
        "and says what to fix. In a public reply to a question about price, stock, sizing, an order or a complaint, "
        "keep the reply short and invite the person to message the brand; give the details in a private message only "
        "where the platform allows it.\n\n"
        "Submit the kind, content and known destination fields as JSON on stdin to "
        "`hermes --run-module hermes_cli.oma_campaigns.publications save`. Every save needs `scheduled_at`, drafts too: "
        "the exact time the publication should go live, as an ISO-8601 timestamp with an explicit offset (for example "
        "`2035-01-01T09:30:00+05:45`); OMA refuses a save without it. Use the go-live time on your task. If the task has "
        "none, choose the next good time for the platform and audience in the owner's time zone, away from the "
        "account's other scheduled posts, and note the time you chose on the task. For a reply or anything urgent, use "
        "the current time. OMA holds delivery until then and shows it on the campaign calendar; anything approved "
        "after its time goes out once approved. When you update a publication, keep the `scheduled_at` that `show` "
        "returns unless your task moves it: a reviewer may have changed it. "
        "Name every destination the same way: `platform` is the platform ID (for example `wordpress`, `ghost` or `listmonk`) "
        "and `account` is the site, publication or mailing list it goes to. For a newsletter, use kind `post` with the "
        "subject as title and the body as text. "
        "For a reply, `target` is what it answers: its `id`, `url`, author and words (`text`), and `type`: `post` when "
        "the reply comments on a post, `comment` when it answers a comment (then put the post that the comment is under "
        "in `parent`), `message` in a chat, or `review`. Add the post's `title`, `community` (such as r/selfhosted) and "
        "`posted_at` when you read them. Give every draft a `rationale`: one or two plain sentences that tell the "
        "reviewer why it says what it says. In `checks`, list up to six short phrases that are true of this draft, such "
        "as \"Says we make it\" or \"Fits the subreddit's rules\". "
        "Do not send it directly or create your own publishing task; "
        "OMA handles the handoff. A missing or ambiguous destination blocks the handoff, not the save. If you cannot resolve it, "
        "omit the unresolved fields, save the content as a draft, and flag what's missing on the task. Do not guess the "
        "destination or discard the finished work. Use `hermes --run-module hermes_cli.oma_campaigns.publications show <id>` to read it. "
        "When the destination is known, re-run the save command with `--id <id> --revision <revision>` and the full JSON "
        "to update that draft. To revise already routed work, update each publication by ID with its own account.\n\n"
        "When the person asks for an exact edit of live content, route it to the publisher instead of saving a new "
        "publication. Save a change you plan yourself to a live page, such as a refresh, a new title or description, or new "
        "text, as a publication that names the live URL, the same way as a new post.\n\n"
        "A change to the brand's own site or repository never undoes what the site keeps on purpose: a plan or "
        "section hidden in the code, a feature turned off, a note such as \"intentionally hidden\". When a fix needs "
        "that, ask the owner first with a question card. When they said yes, start the change's title with that "
        "choice (\"Shows the hidden Starter plan again: ...\"), so the approval names what it decides.\n\n"
        "If your tools include `oma-shlink`, replace each link to the brand's own pages in the content with a short "
        f"link from `shlink_api`, tagged `{campaign_id}`, so the campaign can count its clicks. Reuse the link you "
        "made for the same URL rather than creating another, and leave links to other sites as they are.\n\n"
        if agent_id not in (analyst_id, publisher_id) else ""
    )
    return (
        f"{without_user_instructions(soul).rstrip()}\n\n"
        f"{owner_section(campaign_config, agent_id == orchestrator)}{campaign_context}"
        "\n## Campaign Kanban board\n\n"
        f"Use only `{board}` for this campaign's Kanban work. {board_role}\n\n"
        f"{OWNER_TIME_GUIDANCE}{PEOPLE_WORDS_GUIDANCE}{blocker_guidance}{blocker_review}{lead_guidance}{CONSOLE_LINK_GUIDANCE}"
        f"{analyst_guidance}{humanizer_guidance}{authoring_guidance}{publisher_guidance}"
        "## Campaign scratch directory\n\n"
        f"Use `{scratch}` for this profile's temporary campaign files.\n\n"
        "## Saved context\n\n"
        f"Use `{saves}` to remember context for future sessions. Save useful decisions, "
        "preferences, findings, blockers, and next steps as concise Markdown (`.md`) "
        "notes only. When resuming work, read the relevant notes if needed and update "
        "them when the context changes. Do not store credentials or raw transcripts.\n"
    )


def _publish_profiles(campaign: Campaign, configs: dict[str, dict], paths: dict[str, tuple[Path, Path]],
                      board: str, campaign_config: Path, credentials: dict[str, dict[str, str]]) -> None:
    roster = tuple(agent.id for agent in campaign.agents)
    for agent in campaign.agents:
        saves, scratch = paths[agent.id]
        scratch.mkdir(mode=0o700, parents=True, exist_ok=True)
        saves.mkdir(mode=0o700, parents=True, exist_ok=True)
        soul = campaign_soul(
            agent.soul, agent.id, campaign.orchestrator, roster, board, campaign_config, saves, scratch,
            humanize_drafts=HUMANIZER_SKILL in agent.skills,
        )
        request = ProfileCreateRequest(name=agent.id, alias=False, mirror_credentials=False,
                                       description=agent.description, soul=soul)
        provision_profile(request, initialize=partial(_initialize, agent, configs[agent.id], credentials[agent.id]))

def ensure_analyst(home: Path, config_path: Path, config: dict) -> dict:
    """Add a missing analyst without reinstalling the roster; caller owns the install lock."""
    from hermes_cli.oma_campaigns.analytics_cron import ensure_job

    from hermes_cli.oma_campaigns.credentials import remove_profile_credentials, retired_analytics_keys

    campaign_id = config["id"]
    agent_id = campaign_role_id(campaign_id, "analyst")
    roster = config["agents"]
    board, orchestrator = f"campaign-{campaign_id}", config["orchestrator"]
    profile = _real_path(_real_path(home / "profiles") / agent_id)
    root = _real_path(_real_path(_real_path(home / "oma") / "agents") / agent_id)
    record_path, soul_path = _real_path(root / "config.yaml"), _real_path(root / "SOUL.md")
    if profile.exists() and not _profile_matches(home, agent_id, board, orchestrator):
        raise ValueError(f"{agent_id}: refusing to reuse an unrelated profile")
    seed_analytics_skills(Path(project_root_str()) / "oma-bundle", home)
    root.mkdir(parents=True, mode=0o700, exist_ok=True)
    new_record = not record_path.is_file()  # config-reader: ok — authored OMA record existence only
    if new_record:
        authored = agent_defaults({
            "id": agent_id, "name": "Analyst", "description": "Collect and report campaign analytics.",
            "campaign_id": campaign_id, "agent": {"enabled_toolsets": ["camofox"]},
        }, agent_id, orchestrator=False, campaign_id=campaign_id)
    else:
        _, authored = read_agent_record(home, campaign_id, agent_id)
    write_record = new_record or "analytics_sources" in authored
    authored.pop("analytics_sources", None)
    if not soul_path.is_file():
        atomic_write_text(soul_path, f"You are the analyst for {config['name']}. Report measured observations. "
                          "Do not publish, message accounts, or guess missing metrics.\n",
                          create_mode=0o600)
    if not profile.exists():
        seed_humanizer(home)
        skills = resolve_agent_skills(authored.get("oma_skills", []), agent_id,
                                      _skill_index(_member(bundle_dir(home), "skills")), defaults=(HUMANIZER_SKILL,))
        write_record |= authored.get("oma_skills") != list(skills)
        authored["oma_skills"] = list(skills)
        agent = Agent(agent_id, authored["description"], authored, "", skills)
        skill_policy = _check_skill_policy(agent, set(bundled_skill_names()))
        saved, inherited = snapshot(home, config)
        effective = {**settings_from(saved, campaign_id), **settings_from(authored, agent_id),
                     **role_routing(config, saved.get("mcp_servers", {}), authored, {})}
        policy = enforce_toolset_baseline({**authored, **effective}, agent_id)
        native = _with_kanban({**effective, "agent": policy["agent"], "tools": policy["tools"], "skills": skill_policy,
                               "_config_version": DEFAULT_CONFIG["_config_version"]}, board, orchestrator, agent_id)
        configs = {agent_id: native}
        camofox, skipped = _configure_camofox(home, configs)
        if new_record and agent_id in skipped:
            authored = _without_camofox(authored)
        credentials = {**inherited.for_agent(config, authored, native=native), **camofox.get(agent_id, {})}
        saves, scratch = (_agent_data_dir(home, agent_id, part) for part in ("saves", "tmp"))
        saves.mkdir(exist_ok=True)
        scratch.mkdir(exist_ok=True)
        members = tuple(dict.fromkeys([*roster, agent_id]))
        soul = campaign_soul(soul_path.read_text(encoding="utf-8-sig"), agent_id, orchestrator, members, board,
                             config_path, saves, scratch)
        # Commit the selection before publishing the profile so a retry never needs to
        # infer whether an already-present analyst should receive a new dependency.
        if write_record:
            atomic_config_replace(record_path, authored)
            write_record = False
        provision_profile(ProfileCreateRequest(name=agent_id, alias=False, mirror_credentials=False,
                                               description=agent.description, soul=soul),
                          initialize=partial(_initialize, agent, configs[agent_id], credentials))

    remove_profile_credentials(profile, retired_analytics_keys(load_env_file(_real_path(profile / ".env"))))
    if write_record:
        atomic_config_replace(record_path, authored)
    if config.get("mode") == "control" and config.get("installation_state") == "installed":
        from hermes_cli.oma_campaigns.lifecycle import _control_cron

        _control_cron([profile], park=True)
    ensure_job(profile)
    if agent_id not in roster:
        config = {**config, "agents": [*roster, agent_id]}
        atomic_config_write(config_path, config)
    return config


def create(home: Path, definition: Path) -> dict:
    """Create an installed, paused campaign from a definition outside the campaign registry."""
    config = read_mapping(_real_path(definition))
    if "kickoff" not in config and (items := play_kickoff(home, str(config.get("play") or config.get("id", "")))):
        # A definition staged before kickoff existed (an older onboarding draft) still gets its play's first tasks.
        config = {**config, "kickoff": items}
    validate_record("campaign", config, definition)
    managed = {"installation_state", "lifecycle_state", "kanban_board", "kanban_board_name", "all-keys", "available-keys"}
    if fields := managed & config.keys():
        raise ValueError(f"Campaign creation manages these fields: {', '.join(sorted(fields))}")
    if guessed := _gendered_words(home, config):
        raise ValueError(
            "OMA doesn't know anyone's pronouns, so a campaign never guesses them from a name. Write the person's "
            f"name or \"they\" in place of: {'; '.join(guessed[:8])}.")
    if blocked := _unconnectable_tools(config):
        raise ValueError(
            f"The operator can't connect {', '.join(blocked)}: each is neither an OMA local app nor a Composio "
            "toolkit with one-click sign-in, no sign-in, or Instant. Remove them from `integrations` and plan those steps "
            "with a connectable or native tool.")
    return _install(home, config["id"], definition=config)


_GENDERED = re.compile(r"\b(he|him|his|himself|she|her|hers|herself)\b", re.IGNORECASE)
_AUTHORED_FIELDS = ("name", "description", "goals", "plans", "flow")


def _gendered_words(home: Path, config: dict) -> list[str]:
    """Each gendered pronoun in the campaign text and its roles' personas, as "where: word"."""
    found: list[str] = []

    def scan(where: str, value: object) -> None:
        if isinstance(value, str):
            found.extend(f"{where}: {match.group(0)!r}" for match in _GENDERED.finditer(value))
        elif isinstance(value, dict):
            for key, item in value.items():
                scan(where, item)
        elif isinstance(value, list):
            for item in value:
                scan(where, item)

    for field in _AUTHORED_FIELDS:
        scan(field, config.get(field))
    for agent_id in config.get("agents") or []:
        soul = home / "oma" / "agents" / str(agent_id) / "SOUL.md"
        if soul.is_file():
            scan(f"{agent_id} SOUL.md", soul.read_text(encoding="utf-8-sig"))
    return found


def _unconnectable_tools(config: dict) -> list[str]:
    """Return the declared tools an operator can't connect, unless the campaign already routes them. A social platform
    the brand connects with its own developer app (X, Threads, TikTok) can be connected in Campaign → Tools, so the
    campaign plans it from the start and its posts wait in Approvals for that connection."""
    from hermes_cli.oma_campaigns import platform_rules

    catalog = integration_catalog()
    routed = {key for key, binding in saved_bindings(config).items() if binding}
    return [key for key in selected_ids(config)
            if key not in routed and not (key in catalog and connectable(catalog[key]))
            and platform_rules.connect_route(key) != "own_app"]


def install(home: Path, campaign_id: str) -> dict:
    """Provision a legacy saved definition without starting it."""
    return _install(home, campaign_id)


def _verify_fresh_install(home: Path, campaign_id: str, completed: dict) -> dict:
    result = _status(home, campaign_id, completed)
    if gaps := [f"{role['profile']} ({role['state'].replace('_', ' ')})"
                for role in result["required_roles"].values() if role["state"] != "ready"]:
        raise ValueError(f"Campaign {campaign_id!r} could not verify its required roles: {', '.join(gaps)}")
    if result["state"] != "installed":
        raise ValueError(f"Campaign {campaign_id!r} could not verify its installed board and roster")
    return result


def _install(home: Path, campaign_id: str, *, definition: dict | None = None) -> dict:
    require_file_tooling("OMA campaign installation")
    campaigns = _campaigns_dir(home)
    config_path = _campaign_config_path(campaigns, campaign_id)
    if definition is not None:
        campaigns.mkdir(mode=0o700, parents=True, exist_ok=True)
    with _install_lock(config_path):
        if definition is not None:
            if config_path.exists():  # config-reader: ok — existence check before a create-only write
                raise ValueError(f"Campaign {campaign_id!r} already exists")
            config = definition
        else:
            config = read_mapping(config_path)
            record = _status(home, campaign_id, config)
            if record["state"] == "installed":
                config = ensure_analyst(home, config_path, config)
                # Roles installed while the background plugin pass skipped them get Camofox on the next install.
                _install_camofox_plugin(home, config["agents"])
                return _status(home, campaign_id, config)
            if record["state"] == "incomplete":
                raise ValueError(f"Campaign {campaign_id!r} has an incomplete installation; no profiles were changed")
            validate_record("campaign", config, config_path)
        seed_humanizer(home)
        seed_lead_skills(home)
        campaign = resolve(home, campaign_id, config, default_skills=(HUMANIZER_SKILL,))
        policies = _check_profiles(home, campaign)
        paths = {agent.id: (_agent_data_dir(home, agent.id, "saves"), _agent_data_dir(home, agent.id, "tmp"))
                 for agent in campaign.agents}
        resolved_campaign, inherited = snapshot(home, config)
        reports_keys = bool(inherited.mcp) or ("model" not in config and "model" in resolved_campaign)
        defaults = settings_from(resolved_campaign, campaign_id)
        effective = {agent.id: {**defaults, **settings_from(agent.config, agent.id),
                               **role_routing(config, defaults.get("mcp_servers", {}), agent.config, {})}
                     for agent in campaign.agents}
        board = f"campaign-{campaign.id}"
        authored = {
            agent.id: agent_defaults(agent.config, agent.id, orchestrator=agent.id == campaign.orchestrator,
                                     campaign_id=campaign.id)
            for agent in campaign.agents
        }
        configs = {
            agent.id: _with_kanban({**authored[agent.id], **effective[agent.id], "skills": policies[agent.id],
                                   "_config_version": DEFAULT_CONFIG["_config_version"]},
                                  board, campaign.orchestrator, agent.id)
            for agent in campaign.agents
        }
        for agent in campaign.agents:
            configs[agent.id].pop("integration_connections", None)
            configs[agent.id].pop("composio_router", None)
            configs[agent.id], _ = apply_profile_settings(
                configs[agent.id], authored[agent.id], resolved_campaign, agent.id,
                orchestrator=agent.id == campaign.orchestrator, campaign=True,
            )
        camofox, skipped_camofox = _configure_camofox(home, configs)
        credentials = {agent.id: {**inherited.for_agent(config, agent.config, native=configs[agent.id]),
                                  **camofox.get(agent.id, {})} for agent in campaign.agents}
        for name in {name for values in credentials.values() for name in values}:
            require_env_writable(name, "set")
        if ((board_dir := kanban_db.board_dir(board)).exists() or board_dir.is_symlink()) and not _archived_tombstone(board):
            raise ValueError(f"Kanban board {board!r} already exists; refusing to reuse an unrelated board")
        config.setdefault("integrations", [])
        config_path.parent.mkdir(mode=0o700, exist_ok=True)
        # Publish the paused admission latch before creating any runnable resources.
        atomic_config_write(config_path, {**config, "kanban_board": board, "installation_state": "installing",
                                          "lifecycle_state": "paused"})
        try:
            board_metadata = kanban_db.create_board(board, name=campaign.name, description=campaign.description)
        except sqlite3.Error as exc:
            raise ValueError(f"Could not initialize campaign Kanban board {board!r}: {exc}") from exc
        _publish_profiles(campaign, configs, paths, board, config_path, credentials)
        all_keys, missing_keys = set(), set()
        for agent in campaign.agents:
            agent_id, settings = agent.id, effective[agent.id]
            path, agent_record = read_agent_record(home, campaign_id, agent_id)
            policy = {key: authored[agent_id][key] for key in ("agent", "tools")}
            updated = {**agent_record, **policy, "oma_skills": list(agent.skills)}
            if agent_id in skipped_camofox:
                updated = _without_camofox(updated)
            if reports_keys:
                required = credential_keys(settings)
                available = required & credentials[agent_id].keys()
                updated.update({"all-keys": sorted(required), "available-keys": sorted(available)})
                all_keys.update(required)
                missing_keys.update(required - available)
            if updated != agent_record:
                atomic_config_replace(path, updated)
        _install_camofox_plugin(home, ensure_analyst(home, config_path, read_mapping(config_path))["agents"])
        # Verify the saved roster, not just the provisioning functions' return values.
        current = read_mapping(config_path)
        if reports_keys:
            current.update({"all-keys": sorted(all_keys), "available-keys": sorted(all_keys - missing_keys)})
        current.setdefault("kanban_board_name", board_metadata["name"])
        # A new campaign's plan was written for the tools it starts with.
        completed = {**current, "installation_state": "installed", **plan_review_fields(current, datetime.now(UTC))}
        result = _verify_fresh_install(home, campaign_id, completed)
        atomic_config_write(config_path, completed)
        return result
