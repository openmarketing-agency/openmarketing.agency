"""Provision and inspect OMA campaigns from local records."""

import argparse
import json
import sys
from pathlib import Path

from hermes_cli.oma_campaigns.analytics import list_analytics, save_observations
from hermes_cli.oma_campaigns.analytics_cron import analyst_profile, analytics_status
from hermes_cli.oma_campaigns.install import configure, create, default_home, install, installed
from hermes_cli.oma_campaigns.integrations import brand_candidates
from hermes_cli.oma_campaigns.lifecycle import set_lifecycle, set_mode
from hermes_cli.oma_campaigns.collectors import collector_status, run_collectors, save_collector, try_collector
from hermes_cli.oma_campaigns.monitoring import read_plan
from hermes_cli.oma_campaigns.plan_review import plan_tools, save_plan
from hermes_cli.oma_campaigns.schema import KINDS, validate_record
from hermes_cli.oma_campaigns.source import campaign_role_id, read_mapping
from hermes_constants import get_default_hermes_root, get_hermes_home


def _analytics_home(campaign_id: str, *, write: bool) -> Path:
    profile = get_hermes_home().resolve()
    home = get_default_hermes_root(home=profile).resolve()
    if not write and profile == home:
        return default_home()
    # The team lead reads results to learn from them; only the analyst writes them.
    if not write and profile == home / "profiles" / campaign_role_id(campaign_id, "orchestrator"):
        return home
    if (profile.name != campaign_role_id(campaign_id, "analyst") or profile.parent != home / "profiles"
            or not analyst_profile(profile)):
        raise ValueError("Use the installed Analyst profile for this campaign.")
    return home


def _plan_campaign(campaign_id: str | None) -> tuple[Path, str]:
    return _orchestrator_campaign(campaign_id, "Only the campaign's orchestrator reviews its plan.")


def _orchestrator_campaign(campaign_id: str | None, refusal: str) -> tuple[Path, str]:
    """The default profile names the campaign; a campaign profile must be that campaign's orchestrator."""
    profile = get_hermes_home().resolve()
    if profile == get_default_hermes_root(home=profile).resolve():
        if not campaign_id:
            raise ValueError("Name the campaign.")
        return default_home(), campaign_id
    from .publications import _agent_campaign

    home, own, agent_id = _agent_campaign()
    if campaign_id not in (None, own) or agent_id != campaign_role_id(own, "orchestrator"):
        raise ValueError(refusal)
    return home, own


def _activity(args) -> dict:
    from .watchers import remove_watcher, run_due, save_watcher, skip_watcher, try_watcher, watcher_status

    home, campaign_id = _orchestrator_campaign(args.id, "Only the campaign's orchestrator manages its activity watchers.")
    actions = {
        "activity-watcher-save": lambda: save_watcher(home, campaign_id, args.tool, _stdin_code(), args.every),
        "activity-watcher-test": lambda: try_watcher(home, campaign_id, args.tool),
        "activity-watcher-skip": lambda: skip_watcher(home, campaign_id, args.tool, args.reason),
        "activity-watcher-remove": lambda: remove_watcher(home, campaign_id, args.tool),
        "activity-watchers": lambda: watcher_status(home, campaign_id),
        "activity-check": lambda: run_due(home, campaign_id, force=True) or {
            "campaign_id": campaign_id, "ran": [], "note": "No tested activity watchers yet."},
    }
    return actions[args.command]()


def _stdin_code() -> str:
    code = sys.stdin.read(20_001)
    if len(code) > 20_000:
        raise ValueError("Code exceeds 20,000 characters.")
    return code


def _save_analytics(home: Path, campaign_id: str) -> dict:
    limit = 256 * 1024
    payload = sys.stdin.read(limit + 1)
    if len(payload.encode("utf-8")) > limit:
        raise ValueError("Analytics input exceeds 256 KiB.")
    try:
        rows = json.loads(payload)
    except (ValueError, RecursionError) as exc:
        raise ValueError("Supply a JSON array of analytics observations on stdin.") from exc
    if not isinstance(rows, list) or not 1 <= len(rows) <= 100 or any(not isinstance(row, dict) for row in rows):
        raise ValueError("Supply 1–100 analytics observations on stdin.")
    if any(row.get("source") == "oma-publications" for row in rows):
        raise ValueError("OMA publication counts are managed locally, not written by the Analyst.")
    return {"campaign_id": campaign_id, "saved": save_observations(home, campaign_id, rows)}


def _directory_browser(home, args):
    from .directory_live import real_browser, set_real_browser

    if args.state == "status":
        return {"campaign_id": args.id, "real_browser": real_browser(home, args.id)}
    return set_real_browser(home, args.id, args.state == "on")


def _replies(home, args):
    from .publications import set_reply_approval

    return set_reply_approval(home, args.id, args.value)


def _captcha_directories(home, args):
    from .publications import set_captcha_directories

    return set_captcha_directories(home, args.id, args.value)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("list", help="List installed or incomplete campaigns")
    commands.add_parser("status", help="Inspect a saved campaign and its provisioning status").add_argument("id")
    commands.add_parser("configure", help="Fill missing routing metadata for a verified installed campaign").add_argument("id")
    commands.add_parser("create", help="Create a paused campaign with its team and Kanban board").add_argument("path", type=Path)
    commands.add_parser("install", help="Provision a legacy saved campaign definition without starting it").add_argument("id")
    commands.add_parser("integrations", help="List brand-derived candidate integrations")
    added = commands.add_parser("directory-add",
                                help="Add a directory that is not in the catalog, or one it left out, so OMA can list there")
    added.add_argument("url", help="The directory's https:// address")
    added.add_argument("--name", help="The directory's name")
    added.add_argument("--submit-url", help="Its submit page, when that is not the address above")
    added.add_argument("--notes", help="One line on what the free listing needs, such as a badge or an account")
    added.add_argument("--dr", type=int, help="Its Domain Rating (0-100), when a source gives it")
    added.add_argument("--cost", choices=("free", "free_with_badge", "unknown"), default="unknown",
                       help="free (no badge), free_with_badge, or unknown until its live page is checked")
    directories = commands.add_parser("directories", help="Find directory candidates in the catalog and the added "
                                                         "directories: free without a badge first, then by Domain Rating")
    directories.add_argument("query", nargs="?", default="")
    directories.add_argument("--niche")
    directories.add_argument("--automated", action="store_true", help="Show directories with supported automatic submission")
    directories.add_argument("--include-social-sign-in", action="store_true",
                             help="Also show directories that sign in only with Google or GitHub (skipped by default)")
    directories.add_argument("--min-dr", type=int, help="Leave out directories below this Domain Rating")
    directories.add_argument("--limit", type=int, default=20)
    submit = commands.add_parser("directory-submit", help="Queue an approved directory listing from the publisher task")
    submit.add_argument("publication_id")
    submit.add_argument("revision", type=int)
    commands.add_parser("directory-status", help="Read a listing attempt from its campaign profile").add_argument("publication_id")
    launch_boards = commands.add_parser("launches", help="List the free product launch boards OMA launches on")
    launch_boards.add_argument("--no-person", action="store_true",
                               help="Leave out boards where a person has a one-time step")
    launch_submit = commands.add_parser("launch-submit", help="Book an approved product launch from the publisher task")
    launch_submit.add_argument("publication_id")
    launch_submit.add_argument("revision", type=int)
    commands.add_parser("launch-status", help="Read a product launch from its campaign profile").add_argument("publication_id")
    commands.add_parser("launch-list", help="List a campaign's launches and their launch pages").add_argument(
        "id", nargs="?", help="Campaign ID; from a campaign profile, its own campaign")
    web_account = commands.add_parser("directory-account",
                                      help="Get the publisher's account for a catalog directory or browser launch board, "
                                           "creating its password once")
    web_account.add_argument("directory_id")
    web_account.add_argument("email", help="The connected Gmail address used for the listing")
    web_account.add_argument("--mark", choices=("registered", "confirmed", "reset"),
                             help="Record that the account was registered, its email confirmed, or its password reset")
    existing = commands.add_parser("directory-existing",
                                   help="Check where the product is already listed, before drafting any directory")
    existing.add_argument("action", choices=("check", "record", "skip", "reviewed", "list"))
    existing.add_argument("directory_ids", nargs="*", help="Catalog directory IDs")
    existing.add_argument("--listed", choices=("yes", "no"), help="record: whether the directory lists the product")
    existing.add_argument("--url", help="record: the existing listing's public link")
    existing.add_argument("--inbox", help="check: the listing inbox, for directories that look up by maker email")
    existing.add_argument("--outcome", choices=("accurate", "updated", "needs_person"),
                          help="reviewed: what the check of an existing listing found")
    existing.add_argument("--reason", choices=("paid", "sign_in", "broken", "captcha"),
                          help="skip: paid-only listing, sign-in only with Google or GitHub, or a broken form; list: only these skips")
    existing.add_argument("--detail", help="skip: what the directory showed, such as its price")
    imap = commands.add_parser("directory-imap",
                               help="Save IMAP access for a listing inbox that is not on Gmail (JSON on stdin)")
    imap.add_argument("email")
    web_inbox = commands.add_parser("directory-inbox",
                                    help="Read a catalog directory's confirmation link or one-time code from Gmail")
    web_inbox.add_argument("directory_id")
    web_inbox.add_argument("email")
    web_inbox.add_argument("--since", type=int, required=True, help="Unix time the sign-up or submission started")
    chrome = commands.add_parser("directory-browser",
                                 help="Let the campaign's publisher browse with your Chrome sign-ins (on), or not (off)")
    chrome.add_argument("id")
    chrome.add_argument("state", choices=("on", "off", "status"))
    launch_key = commands.add_parser("launch-saas-page-key",
                                     help="Publisher: save the SaaS Page Agent API key it created, from standard input")
    launch_key.add_argument("email", help="The connected Gmail address the key was created with")
    launch_key.add_argument("--check", action="store_true", help="Only say whether a key is saved for this address")
    saas_page_key = commands.add_parser("directory-saas-page-key", help="Store the operator-created SaaS Page API key from standard input")
    saas_page_key.add_argument("email", help="The connected Gmail address used to create the SaaS Page key")
    commands.add_parser("analytics-status", help="Read campaign analytics refresh status").add_argument("id")
    commands.add_parser("analytics-save", help="Save observed analytics from a JSON array on stdin").add_argument("id")
    read = commands.add_parser("analytics-read", help="Read saved campaign observations without calling providers")
    read.add_argument("id")
    for flag in ("source", "account", "metric", "start", "end", "breakdown"):
        read.add_argument(f"--{flag}")
    read.add_argument("--before", type=int)
    read.add_argument("--limit", type=int, default=50)
    commands.add_parser("analytics-plan", help="Read the campaign's saved monitoring plan").add_argument("id")
    for verb, text in (("analytics-collector-save", "Save a measure's collector code from stdin"),
                       ("analytics-collector-test", "Run a measure's collector and check its rows without saving them")):
        collector = commands.add_parser(verb, help=text)
        collector.add_argument("id")
        collector.add_argument("measure")
    commands.add_parser("analytics-collectors", help="List the campaign's collectors and their test status").add_argument("id")
    commands.add_parser("analytics-collect", help="Run the tested collectors and save their rows").add_argument("id")
    for verb, text in (("activity-watcher-save", "Save a connected tool's activity watcher code from stdin"),
                       ("activity-watcher-test", "Replay, quiet-run and format-check a tool's activity watcher"),
                       ("activity-watcher-skip", "Record that a connected tool has no activity to watch"),
                       ("activity-watcher-remove", "Remove a tool's activity watcher")):
        watcher = commands.add_parser(verb, help=text)
        watcher.add_argument("id")
        watcher.add_argument("tool")
        if verb == "activity-watcher-save":
            watcher.add_argument("--every", type=int, help="Minutes between checks (5-60, default 10)")
        if verb == "activity-watcher-skip":
            watcher.add_argument("--reason", required=True, help="Why the tool has nothing to watch")
    commands.add_parser("activity-watchers", help="List the campaign's activity watchers and their state").add_argument("id")
    commands.add_parser("activity-check", help="Run the campaign's tested activity watchers now").add_argument("id")
    breakdown = commands.add_parser("analytics-breakdown", help="Read a saved campaign analytics breakdown")
    breakdown.add_argument("id")
    breakdown.add_argument("source")
    breakdown.add_argument("breakdown")
    breakdown.add_argument("--metric")
    breakdown.add_argument("--before", type=int)
    breakdown.add_argument("--limit", type=int, default=50)
    lifecycle = commands.add_parser("lifecycle", help="Pause or resume an installed campaign")
    lifecycle.add_argument("id")
    lifecycle.add_argument("state", choices=("paused", "resumed"))
    mode = commands.add_parser("mode", help="Change the automation policy of a stopped campaign")
    mode.add_argument("id")
    mode.add_argument("mode", choices=("yolo", "approve", "control"))
    commands.add_parser("plan-tools", help="Read the campaign's tools, what changed since its plan was reviewed, "
                        "and the plan").add_argument("id", nargs="?")
    plan_save = commands.add_parser("plan-save", help="Save the revised goals, plan and flow from stdin "
                                    "({\"goals\": [...], \"plans\": [...], \"flow\": {...}} or {})")
    plan_save.add_argument("id", nargs="?")
    plan_save.add_argument("--reviewed", required=True, help="tools_digest from plan-tools")
    plan_save.add_argument("--revision", required=True, help="plans_revision from plan-tools")
    plan_save.add_argument("--reason", help="What changed in the goals or plan, and the evidence for it")
    replies = commands.add_parser("replies", help="In approve mode, approve each reply (default) or send replies "
                                  "automatically once saved")
    replies.add_argument("id")
    replies.add_argument("value", choices=("approve", "auto"))
    captcha = commands.add_parser("captcha-directories",
                                  help="Skip directories with a CAPTCHA (default), or ask a person to clear each one")
    captcha.add_argument("id")
    captcha.add_argument("value", choices=("skip", "ask"))
    validate = commands.add_parser("validate", help="Check an OMA YAML record without applying it")
    validate.add_argument("kind", choices=KINDS)
    validate.add_argument("path", type=Path)

    handlers = {
        "list": lambda home, args: installed(home),
        "status": lambda home, args: installed(home, args.id)[0],
        "configure": lambda home, args: configure(home, args.id),
        "create": lambda home, args: create(home, args.path),
        "install": lambda home, args: install(home, args.id),
        "integrations": lambda home, args: brand_candidates(home),
        "analytics-status": lambda home, args: analytics_status(home, args.id),
        "analytics-save": lambda home, args: _save_analytics(home, args.id),
        "analytics-read": lambda home, args: list_analytics(
            home, args.id, source=args.source, account=args.account, metric=args.metric, start=args.start,
            end=args.end, breakdown=args.breakdown, before=args.before, limit=args.limit),
        "analytics-breakdown": lambda home, args: list_analytics(
            home, args.id, source=args.source, breakdown=args.breakdown, metric=args.metric,
            before=args.before, limit=args.limit),
        "analytics-collector-save": lambda home, args: save_collector(home, args.id, args.measure, _stdin_code()),
        "analytics-collector-test": lambda home, args: try_collector(home, get_hermes_home().resolve(), args.id, args.measure),
        "analytics-collectors": lambda home, args: collector_status(home, args.id),
        "analytics-collect": lambda home, args: run_collectors(home, get_hermes_home().resolve(), args.id) or {
            "campaign_id": args.id, "results": [], "note": "No tested collectors yet."},
        "analytics-plan": lambda home, args: read_plan(home, args.id) or {
            "campaign_id": args.id, "plan": None, "note": "No monitoring plan is saved yet; collect what the goals ask for."},
        "lifecycle": lambda home, args: set_lifecycle(home, args.id, args.state),
        "mode": lambda home, args: set_mode(home, args.id, args.mode),
        "replies": _replies,
        "captcha-directories": _captcha_directories,
        "directory-browser": _directory_browser,
    }
    args = parser.parse_args(argv)
    try:
        if args.command == "validate":
            record = read_mapping(args.path)
            validate_record(args.kind, record, args.path)
            _check_reserved_skills(args.kind, record)
            print(json.dumps({"kind": args.kind, "valid": True}))
            return 0
        if args.command == "directory-add":
            from .directory_catalog import add_directory

            print(json.dumps({"directory": add_directory(args.url, name=args.name, submission_url=args.submit_url,
                                                         notes=args.notes, domain_rating=args.dr,
                                                         cost=args.cost)}, indent=2))
            return 0
        if args.command == "directories":
            from .directory_catalog import match_directories

            matches = match_directories(args.query, niche=args.niche, limit=args.limit, automated_only=args.automated,
                                        min_dr=args.min_dr,
                                        skip_social_sign_in=not args.include_social_sign_in)
            print(json.dumps({"directories": matches}, indent=2))
            return 0
        if args.command == "launches":
            from .launch_catalog import match_launches

            print(json.dumps({"launches": match_launches(no_person=args.no_person)}, indent=2))
            return 0
        if args.command == "launch-list":
            from .launches import campaign_launches
            from .publications import _agent_campaign

            if args.id is None:
                home, campaign_id, _agent = _agent_campaign()
            else:
                home, campaign_id = default_home(), args.id
            print(json.dumps({"campaign_id": campaign_id, "launches": campaign_launches(home, campaign_id)}, indent=2))
            return 0
        if args.command == "directory-saas-page-key":
            from .directory_provider import DirectoryGmail
            from .directory_saaspage import save_api_key

            home = default_home()
            email = args.email.lower()
            DirectoryGmail(home).mailbox(email)
            save_api_key(home, sys.stdin.read(513).strip(), email)
            print(json.dumps({"platform": "saas-page", "configured": True}))
            return 0
        if args.command == "launch-saas-page-key":
            from .directory_provider import DirectoryGmail, DirectoryProviderError
            from .directory_saaspage import SaasPageProvider, save_api_key
            from .publications import _agent_campaign, _campaign, _publisher

            home, campaign_id, agent_id = _agent_campaign()
            _, config = _campaign(home, campaign_id)
            if agent_id != _publisher(home, config)[0]:
                raise ValueError("Only the campaign publisher saves the SaaS Page key.")
            email = args.email.lower()
            if args.check:
                try:
                    SaasPageProvider(home)._headers(email)
                    saved = True
                except DirectoryProviderError:
                    saved = False
                print(json.dumps({"platform": "saas-page", "email": email, "configured": saved}))
                return 0
            DirectoryGmail(home).mailbox(email)
            save_api_key(home, sys.stdin.read(513).strip(), email)
            print(json.dumps({"platform": "saas-page", "email": email, "configured": True}))
            return 0
        if args.command == "directory-imap":
            from .directory_web import save_imap

            try:
                settings = json.loads(sys.stdin.read(4096))
            except ValueError:
                raise ValueError("Supply JSON with host, optional port, username and password on stdin.") from None
            print(json.dumps(save_imap(default_home(), args.email, settings)))
            return 0
        if args.command == "directory-existing":
            from . import directory_existing
            from .publications import _agent_campaign

            home, campaign_id, _agent = _agent_campaign()
            if args.action == "check":
                result = directory_existing.check(home, campaign_id, args.directory_ids, inbox=args.inbox)
            elif args.action == "list":
                directory_existing.sync_submitted(home, campaign_id)
                result = sorted((item for item in directory_existing.load(home, campaign_id).values()
                                 if args.reason is None or item.get("skipped") == args.reason),
                                key=lambda item: item["directory"])
            elif len(args.directory_ids) != 1:
                raise ValueError("Name one directory.")
            elif args.action == "record":
                if args.listed is None:
                    raise ValueError("Add --listed yes or --listed no.")
                result = directory_existing.record(home, campaign_id, args.directory_ids[0], listed=args.listed == "yes",
                                                   url=args.url)
            elif args.action == "skip":
                if args.reason is None:
                    raise ValueError("Add --reason paid or --reason sign_in.")
                result = directory_existing.skip(home, campaign_id, args.directory_ids[0], args.reason,
                                                 detail=args.detail)
            else:
                if args.outcome is None:
                    raise ValueError("Add --outcome accurate, updated or needs_person.")
                result = directory_existing.mark_reviewed(home, campaign_id, args.directory_ids[0], outcome=args.outcome)
            print(json.dumps(result, indent=2))
            return 0
        if args.command in {"directory-account", "directory-inbox"}:
            from .directory_web import directory_account, directory_inbox, record_account
            from .publications import _agent_campaign, _campaign, _publisher

            home, campaign_id, agent_id = _agent_campaign()
            _, config = _campaign(home, campaign_id)
            if agent_id != _publisher(home, config)[0]:
                raise ValueError("Only the campaign publisher signs in to directories.")
            if args.command == "directory-inbox":
                result = directory_inbox(home, args.directory_id, args.email, args.since)
            elif args.mark:
                result = record_account(home, args.directory_id, args.email, args.mark)
            else:
                result = directory_account(home, args.directory_id, args.email)
            print(json.dumps(result, indent=2))
            return 0
        if args.command in {"directory-submit", "directory-status", "launch-submit", "launch-status"}:
            from .directory_listings import start_submission, submission_status
            from .publications import _agent_campaign, _campaign

            home, campaign_id, agent_id = _agent_campaign()
            _, config = _campaign(home, campaign_id)
            if agent_id not in config["agents"]:
                raise ValueError("This profile does not belong to the campaign.")
            # A launch with an API runs the same reserved, followed delivery as a routed directory listing.
            result = (start_submission(home, campaign_id, agent_id, args.publication_id, args.revision)
                      if args.command.endswith("-submit") else submission_status(home, campaign_id, args.publication_id))
            print(json.dumps(result, indent=2))
            return 0
        if args.command in {"plan-tools", "plan-save"}:
            home, campaign_id = _plan_campaign(args.id)
            if args.command == "plan-tools":
                result = plan_tools(home, campaign_id)
            else:
                try:
                    payload = json.loads(sys.stdin.read(128 * 1024))
                except ValueError:
                    raise ValueError('Supply {"goals": [...], "plans": [...], "flow": {...}} or {} as JSON on stdin.') from None
                result = save_plan(home, campaign_id, args.reviewed, args.revision, payload, args.reason)
            print(json.dumps(result, indent=2, ensure_ascii=False))
            return 0
        if args.command.startswith("activity-"):
            print(json.dumps(_activity(args), indent=2, ensure_ascii=False))
            return 0
        writes = ("analytics-save", "analytics-collector-save", "analytics-collector-test", "analytics-collect")
        home = (_analytics_home(args.id, write=args.command in writes)
                if args.command.startswith("analytics-") else default_home())
        result = handlers[args.command](home, args)
        print(json.dumps(result, indent=2))
        return 3 if args.command == "lifecycle" and result.get("missing_model") is True else 0
    except (ValueError, OSError) as exc:
        print(f"OMA campaigns: {exc}", file=sys.stderr)
        return 1


def _check_reserved_skills(kind: str, record: dict) -> None:
    """Catch analyst-only skills while the planner drafts, before install refuses them."""
    from agent.skill_selection import OMA_ANALYST_SKILLS

    agent_id = str(record.get("id") or "")
    skills = record.get("oma_skills") if isinstance(record.get("oma_skills"), list) else []
    reserved = sorted(set(skills) & OMA_ANALYST_SKILLS)
    if kind == "agent" and reserved and not agent_id.endswith("__analyst"):
        raise ValueError(f"{agent_id}: {', '.join(reserved)} belong to the campaign analyst that OMA adds; "
                         "remove them from this role's oma_skills")


if __name__ == "__main__":
    raise SystemExit(main())
