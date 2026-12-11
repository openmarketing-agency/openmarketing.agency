"""Apply saved OMA settings to one agent or an installed campaign roster."""

import argparse
import json
import sys
from dataclasses import dataclass, field
from hashlib import sha256
from pathlib import Path

from agent.runtime_scope import bind_profile_scope
from agent.secret_scope import load_env_file
from hermes_cli.active_sessions import _FileLock
from hermes_cli.config import (
    atomic_config_replace, atomic_config_write, require_readable_config_before_write,
)
from hermes_cli.config_backend import config_version, require_file_tooling
from hermes_cli.oma_campaigns.bundle import HUMANIZER_SKILL
from hermes_cli.oma_campaigns.connection_state import (
    APPLIED, CONNECTIONS, MANAGED_MCP, pack_bindings, role_routing, route_digest, routing_applied, saved_bindings,
)
from hermes_cli.oma_campaigns.credentials import (
    COMPOSIO_KEY, apply_credential_updates, key_status, plan_credential_updates,
    read_sync_env, remove_profile_credentials, retired_analytics_keys, validate_sync_env,
)
from hermes_cli.oma_campaigns.defaults import InheritedCredentials, snapshot
from hermes_cli.oma_campaigns.install import (
    HUMANIZER_DRAFT_GUIDANCE, _agent_data_dir, _campaign_config_path, _campaigns_dir,
    _install_lock, _status, campaign_soul, default_home,
    ensure_analyst, installed,
)
from hermes_cli.oma_campaigns.role_jobs import apply_role_jobs, plan_role_jobs
from hermes_cli.oma_campaigns.role_skills import apply_role_skills, plan_role_skills
from hermes_cli.oma_campaigns.schema import validate_record
from hermes_cli.oma_campaigns.settings import (
    apply_profile_settings, credential_keys, enforce_toolset_baseline,
    inline_mcp_credential_keys, mcp_toolset_names, settings_from,
)
from hermes_cli.oma_campaigns.source import _member, campaign_role_id, read_mapping
from hermes_cli.oma_workspace import managed_mcp
from hermes_constants import PROFILE_ID_RE, named_profile_is_live
from hermes_yaml import YAMLError, safe_load
from tools.mcp_approved_http import DIRECT_MCP_ENV_PREFIX
from utils import atomic_write_text

STANDALONE_IDS = ("default", "maintenance")
_MAX_RECORD_BYTES = 256 * 1024


class StaleRecord(ValueError):
    """A saved record or native config changed during sync."""


@dataclass(frozen=True)
class _Campaign:
    path: Path
    saved: dict = field(repr=False)
    status: dict
    resolved: dict = field(repr=False)
    inherited_credentials: InheritedCredentials = field(repr=False)

    def render_soul(self, home: Path, agent_id: str, soul: str, *, humanize_drafts: bool) -> str:
        return campaign_soul(
            soul, agent_id, self.status["orchestrator"], tuple(self.status["agents"]),
            self.status["kanban_board"], self.path,
            _agent_data_dir(home, agent_id, "saves"), _agent_data_dir(home, agent_id, "tmp"),
            humanize_drafts=humanize_drafts,
        )


@dataclass(frozen=True)
class _AgentUpdate:
    agent_id: str
    record_path: Path
    revision: str
    native_path: Path
    native_version: object
    record: dict | None = field(repr=False)
    native: dict = field(repr=False)
    source_soul: str | None = field(repr=False)
    native_soul: str | None = field(repr=False)
    rendered_soul: str | None = field(repr=False)
    updated: tuple[str, ...]
    all_keys: set[str]
    available_keys: set[str]
    credentials: dict[str, str] = field(repr=False)
    retired_keys: set[str]
    skills: tuple | None = field(repr=False)
    jobs: dict | None = field(repr=False)


def record_dir(home: Path, agent_id: str) -> Path:
    return _member(_member(_member(home, "oma"), "agents"), agent_id)


def profile_dir(home: Path, agent_id: str) -> Path:
    profile = home if agent_id == "default" else _member(_member(home, "profiles"), agent_id)
    if agent_id != "default" and not named_profile_is_live(profile):
        raise FileNotFoundError(f"The {agent_id} profile is not installed")
    return profile


def _read_saved(path: Path, agent_id: str, campaign_id: str | None, revision: str | None = None, *,
                allow_legacy_effective: bool = False) -> tuple[dict, str]:
    with path.open("rb") as stream:
        data = stream.read(_MAX_RECORD_BYTES + 1)
    if len(data) > _MAX_RECORD_BYTES:
        raise ValueError(f"{agent_id}: the saved OMA config is too large")
    digest = sha256(data).hexdigest()
    if revision is not None and revision != digest:
        raise StaleRecord(f"{agent_id}: the saved agent record changed during sync")
    try:
        record = safe_load(data.decode("utf-8-sig"))
    except (UnicodeError, YAMLError, RecursionError):
        raise ValueError(f"{agent_id}: invalid agent YAML") from None
    if not isinstance(record, dict) or record.get("id") != agent_id or record.get("campaign_id") != campaign_id:
        owner = "standalone agent" if campaign_id is None else f"member of {campaign_id}"
        raise ValueError(f"{agent_id}: the saved record must match this {owner}")
    effective = record.get("effective")
    if (allow_legacy_effective and isinstance(effective, dict) and effective.keys() == {"mcp_servers"}
            and isinstance(effective["mcp_servers"], dict)):
        # Inheritance recompiles routing from the campaign and native profile. Older installs cached it here.
        validate_record("agent", {key: value for key, value in record.items() if key != "effective"}, path)
    else:
        validate_record("agent", record, path)
    return record, digest


def _read_soul(path: Path) -> str | None:
    return path.read_text(encoding="utf-8-sig") if path.exists() else None


def _legacy_writer_soul(native: str, agent_id: str, campaign_id: str, skills: list[str]) -> str:
    """Reconcile the managed block even if an older writer only has a native persona."""
    guidance = HUMANIZER_DRAFT_GUIDANCE.rstrip()
    wants_guidance = HUMANIZER_SKILL in skills and agent_id not in (
        campaign_role_id(campaign_id, "publisher"), campaign_role_id(campaign_id, "analyst"),
    )
    if guidance in native:
        return native if wants_guidance else native.replace(f"\n\n{guidance}", "", 1).rstrip() + "\n"
    return f"{native.rstrip()}\n\n{guidance}\n" if wants_guidance else native


def _plan_agent(home: Path, agent_id: str, env: dict[str, str], *, campaign: _Campaign | None = None,
                revision: str | None = None, managed_apps: dict | None = None) -> _AgentUpdate:
    directory = record_dir(home, agent_id)
    record_path = _member(directory, "config.yaml")
    campaign_id = campaign.status["id"] if campaign else None
    is_analyst = campaign_id is not None and agent_id == campaign_role_id(campaign_id, "analyst")
    record, digest = _read_saved(record_path, agent_id, campaign_id, revision)
    source_soul = _read_soul(_member(directory, "SOUL.md"))
    if source_soul is not None and not source_soul.strip():
        raise ValueError(f"{agent_id}: SOUL.md is missing or empty")
    skills = record.get("oma_skills")
    rendered = source_soul
    if campaign and source_soul is not None:
        rendered = campaign.render_soul(home, agent_id, source_soul, humanize_drafts=HUMANIZER_SKILL in (skills or ()))
    profile = profile_dir(home, agent_id)
    native_path = _member(profile, "config.yaml")
    before = config_version(native_path)
    native = require_readable_config_before_write(native_path)
    native_soul = _read_soul(_member(profile, "SOUL.md"))
    if campaign and source_soul is None:
        if native_soul is None or not native_soul.strip():
            raise ValueError(f"{agent_id}: SOUL.md is missing or empty")
        if skills is not None:
            rendered = _legacy_writer_soul(native_soul, agent_id, campaign.status["id"], skills)
    defaults = campaign.resolved if campaign else {}
    resolved = {**settings_from(defaults, campaign_id or agent_id), **settings_from(record, agent_id)}
    resolved.update(role_routing(campaign.saved if campaign else None, defaults.get("mcp_servers", {}), record, native))
    scope = campaign_id or (managed_mcp.DEFAULT_SCOPE if agent_id == "default" else None)
    if scope:
        _merge_managed_mcp(resolved, native, None if managed_apps is None else managed_mcp.campaign_routes(scope, managed_apps))
    next_native = {**native, **resolved}
    updated = [key for key, value in resolved.items() if native.get(key) != value]
    # The campaign and agent records own the native model. Clear a stale model
    # when neither record nor the saved default supplies one, without adding effective.model.
    if campaign and "model" not in resolved and "model" in next_native:
        del next_native["model"]
        updated.append("model")

    next_native, profile_changes = apply_profile_settings(
        next_native, record, defaults, agent_id, campaign=campaign is not None,
        orchestrator=bool(campaign and agent_id == campaign.status["orchestrator"]),
    )
    if _remove_obsolete_toolsets(native, next_native):
        updated.append("agent.enabled_toolsets")
    stored = load_env_file(_member(profile, ".env"))
    retired = retired_analytics_keys(stored) if is_analyst else set()
    if campaign:
        inherited = campaign.inherited_credentials.for_agent(campaign.saved, record, native=next_native)
        env = {**inherited, **env}
    if scope:
        if managed_apps:
            env[managed_mcp.KEY_NAME] = managed_mcp.key_for(home, scope, agent_id, stored.get(managed_mcp.KEY_NAME))
        elif managed_apps == {} and managed_mcp.KEY_NAME in stored:
            retired.add(managed_mcp.KEY_NAME)
    required = credential_keys(settings_from(next_native, agent_id))
    if campaign and COMPOSIO_KEY not in env and _retired_composio_key(native, required, stored):
        retired.add(COMPOSIO_KEY)
    inline_keys = inline_mcp_credential_keys(next_native.get("mcp_servers", {}))
    accepted = {name for name in env if not name.startswith(DIRECT_MCP_ENV_PREFIX) or name in inline_keys}
    credentials = plan_credential_updates(profile, accepted, stored, env)
    names, available = key_status(required, {key: value for key, value in {**stored, **credentials}.items()
                                              if key not in retired})
    next_record = dict(record)
    if is_analyst:
        next_record.pop("analytics_sources", None)
    next_record["all-keys"] = sorted(names)
    next_record["available-keys"] = sorted(available)
    return _AgentUpdate(agent_id, record_path, digest, native_path, before, next_record if next_record != record else None,
                        next_native, source_soul, native_soul, rendered, tuple(updated + profile_changes),
                        names, available, credentials, retired, plan_role_skills(home, profile, skills),
                        plan_role_jobs(profile, record.get("jobs"))
                        if defaults.get("mode") != "control" and not is_analyst else None)



def _remove_obsolete_toolsets(native: dict, updated: dict) -> bool:
    obsolete = set(mcp_toolset_names(native)) - set(mcp_toolset_names(updated))
    if not obsolete:
        return False
    agent = updated["agent"]
    updated["agent"] = {**agent, "enabled_toolsets": [name for name in agent["enabled_toolsets"] if name not in obsolete]}
    return True


def _retired_composio_key(native: dict, required: set[str], stored: dict[str, str]) -> bool:
    if COMPOSIO_KEY not in stored or COMPOSIO_KEY in required:
        return False
    # Only remove a key that the previous OMA-managed MCP config used. Leave
    # operator-supplied credentials and keys still referenced by another tool alone.
    servers = native.get("mcp_servers", {})
    inherited = {name: servers[name] for name in native.get(MANAGED_MCP, []) if name in servers}
    return COMPOSIO_KEY in credential_keys({"mcp_servers": inherited})


def _merge_managed_mcp(resolved: dict, native: dict, routes: dict | None) -> None:
    # A single-agent sync cannot grant new app access; keep the routes from the full campaign sync.
    previous = native.get("_oma_app_mcp_servers", [])
    servers = dict(resolved.get("mcp_servers", {}))
    if routes is None:
        routes = {name: native["mcp_servers"][name] for name in previous if name in native.get("mcp_servers", {})}
    if not routes and not previous:
        return
    for name in previous:
        servers.pop(name, None)
    if servers.keys() & routes.keys():
        raise ValueError("An existing MCP server conflicts with an OMA-managed app name")
    resolved.update(mcp_servers={**servers, **routes}, _oma_app_mcp_servers=sorted(routes),
                    **{MANAGED_MCP: sorted(set(resolved.get(MANAGED_MCP, ())) - set(previous) | routes.keys())})


def _refresh_inherited_servers(native: dict, defaults: dict) -> dict:
    """Update the definitions of default servers this profile already routes, without re-choosing routes."""
    servers = native.get("mcp_servers", {})
    inherited = set(native.get(MANAGED_MCP, ())) & set(servers) & set(defaults)
    if not any(servers[name] != defaults[name] for name in inherited):
        return {}
    return {"mcp_servers": {**servers, **{name: defaults[name] for name in inherited}}}


def _plan_inheritance(home: Path, agent_id: str, campaign: _Campaign) -> _AgentUpdate:
    directory = record_dir(home, agent_id)
    record_path = _member(directory, "config.yaml")
    record, digest = _read_saved(record_path, agent_id, campaign.status["id"], allow_legacy_effective=True)
    profile = profile_dir(home, agent_id)
    native_path = _member(profile, "config.yaml")
    before = config_version(native_path)
    native = require_readable_config_before_write(native_path)
    next_native = dict(native)
    # A default-only edit must not partially apply or roll back an explicit route: recompile
    # only applied campaign routes; otherwise refresh the inherited servers already routed here
    # (e.g. the Composio router for a campaign that uses Composio tools). The model follows below.
    if CONNECTIONS not in record and routing_applied(campaign.saved):
        next_native.update(role_routing(campaign.saved, campaign.resolved.get("mcp_servers", {}), record, native))
    else:
        next_native.update(_refresh_inherited_servers(native, campaign.resolved.get("mcp_servers", {})))
    if native.get("mcp_servers") != next_native.get("mcp_servers"):
        policy = enforce_toolset_baseline(next_native, agent_id)
        next_native["agent"] = {**next_native.get("agent", {}), "enabled_toolsets": policy["agent"]["enabled_toolsets"]}
        _remove_obsolete_toolsets(native, next_native)
    stored = load_env_file(_member(profile, ".env"))
    if "model" not in record and "model" not in campaign.saved:
        if "model" in campaign.resolved:
            next_native["model"] = campaign.resolved["model"]
        else:
            next_native.pop("model", None)
    inherited = campaign.inherited_credentials.for_agent(campaign.saved, record, native=next_native)
    credentials = plan_credential_updates(profile, set(inherited), stored, inherited)
    required = credential_keys(settings_from(next_native, agent_id))
    retired = {COMPOSIO_KEY} if _retired_composio_key(native, required, stored) else set()
    names, available = key_status(required, {key: value for key, value in {**stored, **credentials}.items() if key not in retired})
    next_record = {**record, "all-keys": sorted(names), "available-keys": sorted(available)}
    updated = tuple(key for key in ("model", "mcp_servers", MANAGED_MCP, "agent") if native.get(key) != next_native.get(key))
    return _AgentUpdate(
        agent_id, record_path, digest, native_path, before, next_record if next_record != record else None,
        next_native, _read_soul(_member(directory, "SOUL.md")), _read_soul(_member(profile, "SOUL.md")),
        None, updated, names, available, credentials, retired, None, None,
    )


def _verify_record(update: _AgentUpdate) -> None:
    authored_path = _member(update.record_path.parent, "config.yaml")
    with authored_path.open("rb") as stream:  # config-reader: ok — authored OMA record, not native config
        digest = sha256(stream.read(_MAX_RECORD_BYTES + 1)).hexdigest()
    if (digest != update.revision
            or _read_soul(_member(update.record_path.parent, "SOUL.md")) != update.source_soul):
        raise StaleRecord(f"{update.agent_id}: the saved agent record changed during sync")


def _verify_plan(update: _AgentUpdate) -> None:
    _verify_record(update)
    if (config_version(update.native_path) != update.native_version
            or _read_soul(_member(update.native_path.parent, "SOUL.md")) != update.native_soul):
        raise StaleRecord(f"{update.agent_id}: the native profile changed during sync")


def _apply(update: _AgentUpdate) -> tuple[list[str], str]:
    profile = update.native_path.parent
    changed = list(update.updated)
    revision = update.revision
    with bind_profile_scope(profile, hydrate_secrets=False):
        _verify_plan(update)
        with apply_role_skills(update.skills) as skills_changed:
            if update.credentials or update.retired_keys:
                remove_profile_credentials(profile, update.retired_keys)
                apply_credential_updates(profile, update.credentials)
                changed.append("env")
            if update.updated:
                atomic_config_replace(update.native_path, update.native)
            if update.rendered_soul is not None and update.rendered_soul != update.native_soul:
                atomic_write_text(_member(profile, "SOUL.md"), update.rendered_soul, preserve_mode=True, create_mode=0o644)
                changed.append("SOUL.md")
            if apply_role_jobs(profile, update.jobs):
                changed.append("jobs")
            if skills_changed:
                changed.append("oma_skills")
        if update.record is not None:
            _verify_record(update)
            atomic_config_replace(update.record_path, update.record)
            revision = sha256(update.record_path.read_bytes()).hexdigest()
    return changed, revision


def _load_installed(home: Path, path: Path, campaign_id: str) -> _Campaign:
    saved = read_mapping(path)
    status = _status(home, campaign_id, saved)
    if status["state"] != "installed":
        raise ValueError(f"Campaign {campaign_id!r} is not fully installed; no settings were synced")
    validate_record("campaign", saved, path)
    resolved, inherited_credentials = snapshot(home, saved)
    return _Campaign(path, saved, status, resolved, inherited_credentials)


def _verify_campaign(campaign: _Campaign) -> None:
    if read_mapping(campaign.path) != campaign.saved:
        raise StaleRecord(f"{campaign.status['id']}: campaign changed during sync; retry")


def _publish_campaign_keys(campaign: _Campaign, pairs: list[tuple[set[str], set[str]]]) -> None:
    _verify_campaign(campaign)
    names = {key for listed, _ in pairs for key in listed}
    missing = {key for listed, available in pairs for key in listed - available}
    summary = {"all-keys": sorted(names), "available-keys": sorted(names - missing)}
    if any(campaign.saved.get(key) != value for key, value in summary.items()):
        atomic_config_write(campaign.path, {**campaign.saved, **summary})


def _apply_campaign_plans(campaign: _Campaign, plans: list[_AgentUpdate]) -> list[str]:
    for plan in plans:
        _verify_plan(plan)
    _verify_campaign(campaign)
    updates = []
    for plan in plans:
        changed, _ = _apply(plan)
        if changed or plan.record is not None:
            updates.append(plan.agent_id)
    _publish_campaign_keys(campaign, [(plan.all_keys, plan.available_keys) for plan in plans])
    return updates


def sync_campaign(home: Path, campaign_id: str, *, env: dict[str, str] | None = None) -> dict:
    require_file_tooling("OMA campaign settings sync")
    supplied = validate_sync_env(env) if env is not None else {}
    campaign_path = _campaign_config_path(_campaigns_dir(home), campaign_id)
    with _install_lock(campaign_path):
        print(f"OMA sync: validating {campaign_id}", file=sys.stderr)
        campaign = _load_installed(home, campaign_path, campaign_id)
        agents = campaign.status["agents"]
        managed_apps = managed_mcp.active_bindings(home, campaign.saved) if managed_mcp.configured(home) else None
        plans = [_plan_agent(home, agent_id, supplied, campaign=campaign, managed_apps=managed_apps) for agent_id in agents]
        updates = _apply_campaign_plans(campaign, plans)
        config = ensure_analyst(home, campaign_path, read_mapping(campaign_path))
        if managed_apps is not None:
            if managed_apps and set(config["agents"]) != set(agents):
                campaign = _load_installed(home, campaign_path, campaign_id)
                plans = [_plan_agent(home, agent_id, supplied, campaign=campaign, managed_apps=managed_apps)
                         for agent_id in config["agents"]]
                updates = sorted(set(updates) | set(_apply_campaign_plans(campaign, plans)))
                config = read_mapping(campaign_path)
            keys = {agent: load_env_file(_member(profile_dir(home, agent), ".env"))[managed_mcp.KEY_NAME]
                    for agent in config["agents"]} if managed_apps else {}
            managed_mcp.save_access(home, campaign_id, managed_apps, keys)
        if CONNECTIONS in config:
            packed = pack_bindings(saved_bindings(config))
            if packed != config[CONNECTIONS] or not routing_applied(config):
                applied = {**config, CONNECTIONS: packed}
                atomic_config_replace(campaign_path, {**applied, APPLIED: route_digest(applied)})
        # A connected, changed or removed tool changes which activity watchers the orchestrator needs.
        from hermes_cli.oma_campaigns.watchers_cron import start_watchers

        synced = read_mapping(campaign_path)
        start_watchers(home, campaign_id, synced, resumed=synced.get("lifecycle_state") == "resumed")
        agents = config["agents"]
        message = f"updated {len(updates)} profile(s)" if updates else "no agent changes"
        print(f"OMA sync: {message}", file=sys.stderr)
    return {"id": campaign_id, "agents": agents, "updated_agents": updates}


def _sync_campaign_agent(home: Path, agent_id: str, supplied: dict[str, str], revision: str | None) -> dict:
    campaign_id = agent_id.partition("__")[0]
    path = _campaign_config_path(_campaigns_dir(home), campaign_id)
    with _install_lock(path):
        campaign = _load_installed(home, path, campaign_id)
        if not routing_applied(campaign.saved):
            raise ValueError("Sync the whole campaign to apply pending integration connections.")
        if agent_id not in campaign.status["agents"]:
            raise ValueError(f"{agent_id}: not on the installed campaign roster")
        plan = _plan_agent(home, agent_id, supplied, campaign=campaign, revision=revision)
        pairs = [(plan.all_keys, plan.available_keys)]
        for member in campaign.status["agents"]:
            if member != agent_id:
                profile = profile_dir(home, member)
                native = require_readable_config_before_write(_member(profile, "config.yaml"))
                pairs.append(key_status(credential_keys(settings_from(native, member)), load_env_file(_member(profile, ".env"))))
        _verify_campaign(campaign)
        changed, digest = _apply(plan)
        _publish_campaign_keys(campaign, pairs)
    return {"id": agent_id, "revision": digest, "updated": changed}


def _sync_default_inheritance(home: Path) -> list[str]:
    updated = []
    for status in installed(home):
        if status["state"] != "installed":
            continue
        campaign_id = status["id"]
        path = _campaign_config_path(_campaigns_dir(home), campaign_id)
        with _install_lock(path):
            campaign = _load_installed(home, path, campaign_id)
            plans = [_plan_inheritance(home, member, campaign) for member in campaign.status["agents"]]
            if _apply_campaign_plans(campaign, plans):
                updated.append(campaign_id)
    return updated


def sync_agent(home: Path, agent_id: str, *, revision: str | None = None, env: dict[str, str] | None = None) -> dict:
    require_file_tooling("OMA agent sync")
    supplied = validate_sync_env(env) if env is not None else {}
    if agent_id in STANDALONE_IDS:
        directory = record_dir(home, agent_id)
        if not directory.is_dir():
            raise FileNotFoundError(f"The {agent_id} agent record is missing")
        with _FileLock(_member(directory, ".sync.lock"), timeout=10):
            apps = None
            if agent_id == "default" and managed_mcp.configured(home):
                # Route exactly the bindings of the revision this sync applies.
                record, revision = _read_saved(_member(directory, "config.yaml"), agent_id, None, revision)
                apps = managed_mcp.default_bindings(home, record)
            plan = _plan_agent(home, agent_id, supplied, revision=revision, managed_apps=apps)
            changed, digest = _apply(plan)
            if apps is not None:
                keys = {agent_id: load_env_file(_member(home, ".env"))[managed_mcp.KEY_NAME]} if apps else {}
                managed_mcp.save_access(home, managed_mcp.DEFAULT_SCOPE, apps, keys)
            result = {"id": agent_id, "revision": digest, "updated": changed}
            if agent_id == "default":
                result["updated_campaigns"] = _sync_default_inheritance(home)
        return result
    if not PROFILE_ID_RE.fullmatch(agent_id) or "__" not in agent_id:
        raise ValueError("Expected default, maintenance, or a canonical campaign agent ID")
    return _sync_campaign_agent(home, agent_id, supplied, revision)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="sync-campaign", description=__doc__)
    parser.add_argument("campaign_id", metavar="CAMPAIGN_ID")
    parser.add_argument("--env-stdin", action="store_true", help="Read a JSON map of profile environment values from stdin")
    args = parser.parse_args(argv)
    try:
        print(json.dumps(sync_campaign(default_home(), args.campaign_id,
                                       env=read_sync_env() if args.env_stdin else None), indent=2))
        return 0
    except (ValueError, OSError, RuntimeError) as exc:
        print(f"OMA sync: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
