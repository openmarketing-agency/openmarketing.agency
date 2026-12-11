"""Campaign data collectors: small Python functions the analyst writes once, tests, and OMA then runs without a model.

Each measure in a campaign's monitoring plan gets one collector, `collectors/<measure-id>.py` in the campaign
folder. It defines `collect(ctx)` and returns observation rows in the fixed schema the dashboard reads:
source, account, metric, period_start, period_end, value, unit and dimensions, with the measure's own
source, metric and unit. A collector reaches providers only through `ctx.tool(server, tool, arguments)`,
which calls the analyst profile's own MCP routes; it has no network, files or imports beyond a short list.

The analyst saves a collector (checked before it is stored), then tests it (run and its rows validated).
Only a collector whose tested code is unchanged runs on a refresh. A failure is recorded and handed back
to the analyst as a repair task.
"""

import ast
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from hashlib import sha256
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory

from hermes_cli._startup_fast import project_root_str
from hermes_cli.oma_campaigns.analytics import AnalyticsError, _prepare, campaign_dir, save_observations
from hermes_cli.oma_campaigns.monitoring import read_plan
from hermes_cli.oma_campaigns.source import _member, read_mapping
from utils import atomic_write_text

FOLDER, STATUS = "collectors", "status.json"
PARALLEL = 4
MAX_CODE, MAX_ROWS, MAX_OUTPUT, TIMEOUT = 20_000, 100, 512 * 1024, 120
ALLOWED_IMPORTS = frozenset({"json", "math", "statistics", "re", "datetime", "collections", "itertools",
                             "functools", "decimal", "urllib.parse", "zoneinfo"})
BLOCKED_NAMES = frozenset({"open", "exec", "eval", "compile", "__import__", "getattr", "setattr", "delattr",
                           "globals", "locals", "vars", "breakpoint", "input", "memoryview", "help", "exit", "quit"})
_ENV = re.compile(r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}")


class CollectorError(ValueError):
    pass


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def check_code(code: str, entry: str = "collect") -> None:
    """Refuse code that could reach past ctx.tool: unlisted imports, file or eval builtins, private attributes."""
    if not isinstance(code, str) or not code.strip() or len(code) > MAX_CODE:
        raise CollectorError(f"The code is 1 to {MAX_CODE} characters of Python.")
    try:
        tree = ast.parse(code)
    except SyntaxError as error:
        raise CollectorError(f"Line {error.lineno}: {error.msg}.") from None
    for node in ast.walk(tree):
        names = ([alias.name for alias in node.names] if isinstance(node, ast.Import)
                 else [node.module or ""] if isinstance(node, ast.ImportFrom) else [])
        for name in names:
            if name not in ALLOWED_IMPORTS:
                raise CollectorError(f"Import `{name}` isn't allowed; use {', '.join(sorted(ALLOWED_IMPORTS))}.")
        if isinstance(node, ast.Name) and node.id in BLOCKED_NAMES:
            raise CollectorError(f"`{node.id}` isn't allowed here.")
        if isinstance(node, ast.Attribute) and node.attr.startswith("_"):
            raise CollectorError("Private attributes (starting with _) aren't allowed.")
        if isinstance(node, (ast.Global, ast.Nonlocal)):
            raise CollectorError("`global` and `nonlocal` aren't allowed.")
    if not any(isinstance(node, ast.FunctionDef) and node.name == entry for node in tree.body):
        raise CollectorError(f"Define `def {entry}(ctx):`" + (
            " returning a list of observation rows." if entry == "collect" else "."))


def _measure(home: Path, campaign_id: str, measure_id: str) -> dict:
    plan = read_plan(home, campaign_id)
    for measure in (plan or {}).get("measures", []):
        if measure.get("id") == measure_id:
            return measure
    raise CollectorError(f"`{measure_id}` isn't a measure in this campaign's monitoring plan.")


def _folder(home: Path, campaign_id: str, *, create: bool = False) -> Path:
    folder = _member(campaign_dir(home, campaign_id), FOLDER)
    if create:
        folder.mkdir(mode=0o700, exist_ok=True)
    return folder


def _status(home: Path, campaign_id: str) -> dict:
    try:
        data = json.loads(_member(_folder(home, campaign_id), STATUS).read_text(encoding="utf-8-sig"))
    except (FileNotFoundError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _record(home: Path, campaign_id: str, measure_id: str, **fields) -> dict:
    status = _status(home, campaign_id)
    status[measure_id] = {**status.get(measure_id, {}), **fields}
    atomic_write_text(_member(_folder(home, campaign_id, create=True), STATUS), json.dumps(status, indent=2) + "\n")
    return status[measure_id]


def _code(home: Path, campaign_id: str, measure_id: str) -> str:
    try:
        return _member(_folder(home, campaign_id), f"{measure_id}.py").read_text(encoding="utf-8-sig")
    except FileNotFoundError:
        raise CollectorError(f"No collector is saved for `{measure_id}`.") from None


def _digest(code: str) -> str:
    return sha256(code.encode()).hexdigest()[:16]


def save_collector(home: Path, campaign_id: str, measure_id: str, code: str) -> dict:
    _measure(home, campaign_id, measure_id)
    check_code(code)
    atomic_write_text(_member(_folder(home, campaign_id, create=True), f"{measure_id}.py"), code)
    return {"measure": measure_id, "saved": True, "tested": False,
            **_record(home, campaign_id, measure_id, code=_digest(code), saved_at=_now(), tested=False, error=None)}


def validate_rows(rows, measure: dict, campaign_id: str) -> list[dict]:
    """The fixed schema the dashboard reads: the measure's source, metric and unit, the campaign as account.

    The dashboard is designed from the plan before any data exists, binding each measure by exactly these
    names, so a row that differs would never appear on it."""
    if not isinstance(rows, list) or len(rows) > MAX_ROWS:
        raise CollectorError(f"collect(ctx) must return a list of at most {MAX_ROWS} rows.")
    for index, row in enumerate(rows):
        where = f"Row {index}"
        try:
            _prepare(row)
        except AnalyticsError as error:
            raise CollectorError(f"{where}: {error} Use exactly source, account, metric, period_start, period_end, "
                                 "value, unit and dimensions.") from None
        for key, expected in (("source", measure["source"]), ("metric", measure["metric"]), ("unit", measure["unit"]),
                              ("account", campaign_id)):
            if row[key] != expected:
                raise CollectorError(f"{where}: `{key}` must be {expected!r} for this measure, not {row[key]!r}."
                                     + (" Put a list, property or channel in dimensions." if key == "account" else ""))
        value = row["value"]
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
            raise CollectorError(f"{where}: `value` must be a finite number.")
    return rows


def _servers(profile: Path) -> dict:
    """The analyst profile's MCP routes with their ${VAR} headers filled from its environment."""
    from agent.secret_scope import load_env_file

    config = read_mapping(_member(profile, "config.yaml"))
    try:
        env = {**load_env_file(_member(profile, ".env")), **os.environ}
    except (OSError, ValueError):
        env = dict(os.environ)
    servers = {}
    for name, server in (config.get("mcp_servers") or {}).items():
        if isinstance(server, dict) and isinstance(server.get("url"), str):
            headers = {key: _ENV.sub(lambda match: env.get(match[1], ""), str(value))
                       for key, value in (server.get("headers") or {}).items()}
            servers[name] = {"url": server["url"], "headers": headers}
    return servers


def _child_pythonpath() -> str:
    """The repo plus the runtime's extra site-packages, so the child can import mcp/anyio.

    The dev runtime keeps its dependencies in a separate venv, exposed to this process as
    HERMES_SITE (or already on PYTHONPATH by the launcher); a normal install has them in the
    interpreter itself, so nothing extra is added there.
    """
    parts = [project_root_str()]
    for source in (os.environ.get("HERMES_SITE"), os.environ.get("PYTHONPATH")):
        for entry in (source or "").split(os.pathsep):
            if entry and entry not in parts and os.path.isdir(entry):
                parts.append(entry)
    return os.pathsep.join(parts)


def _execute(profile: Path, campaign_id: str, measure: dict, code: str) -> list[dict]:
    payload = json.dumps({"code": code, "measure": measure, "campaign_id": campaign_id, "servers": _servers(profile)})
    with TemporaryDirectory(prefix="oma-collector-") as scratch:
        env = {"PATH": os.environ.get("PATH", ""), "HOME": scratch, "TMPDIR": scratch, "PYTHONDONTWRITEBYTECODE": "1",
               "PYTHONPATH": _child_pythonpath()}
        try:
            done = subprocess.run([sys.executable, "-m", "hermes_cli.oma_campaigns.collector_child"], input=payload,
                                  capture_output=True, text=True, timeout=TIMEOUT, cwd=scratch, env=env, check=False)
        except subprocess.TimeoutExpired:
            raise CollectorError(f"The collector didn't finish within {TIMEOUT} seconds.") from None
    if len(done.stdout) > MAX_OUTPUT:
        raise CollectorError("The collector's output is too large.")
    try:
        result = json.loads(done.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError):
        raise CollectorError("The collector crashed: " + (done.stderr.strip().splitlines() or ["no output"])[-1][:300]) from None
    if result.get("error"):
        raise CollectorError(result["error"][:600])
    return validate_rows(result.get("rows"), measure, campaign_id)


def try_collector(home: Path, profile: Path, campaign_id: str, measure_id: str) -> dict:
    measure, code = _measure(home, campaign_id, measure_id), _code(home, campaign_id, measure_id)
    try:
        rows = _execute(profile, campaign_id, measure, code)
    except CollectorError as error:
        _record(home, campaign_id, measure_id, code=_digest(code), tested=False, error=str(error), tested_at=_now())
        return {"measure": measure_id, "passed": False, "error": str(error)}
    _record(home, campaign_id, measure_id, code=_digest(code), tested=True, error=None, tested_at=_now(), rows=len(rows))
    return {"measure": measure_id, "passed": True, "rows": rows[:5], "row_count": len(rows),
            **({"note": "It returned no rows: pass only if the source has no data yet."} if not rows else {})}


MISSING = "No tested collector: write one for this measure and test it."


def collector_status(home: Path, campaign_id: str) -> dict:
    plan = read_plan(home, campaign_id) or {}
    status = _status(home, campaign_id)
    return {"campaign_id": campaign_id, "missing": missing(home, campaign_id), "collectors": [
        {"measure": measure["id"], "source": measure["source"], **status.get(measure["id"], {"saved_at": None})}
        for measure in plan.get("measures", []) if measure.get("source") != "oma-publications"]}


def missing(home: Path, campaign_id: str) -> list[str]:
    """Planned measures OMA doesn't collect itself and no passing collector covers."""
    covered = {measure["id"] for measure, _ in ready(home, campaign_id)}
    return [measure["id"] for measure in (read_plan(home, campaign_id) or {}).get("measures", [])
            if measure.get("source") != "oma-publications" and measure.get("id") not in covered]


def ready(home: Path, campaign_id: str) -> list[tuple[dict, str]]:
    """Measures whose saved code is the code that passed its test."""
    plan, status, found = read_plan(home, campaign_id) or {}, _status(home, campaign_id), []
    for measure in plan.get("measures", []):
        entry = status.get(measure.get("id"), {})
        if entry.get("tested"):
            try:
                code = _code(home, campaign_id, measure["id"])
            except CollectorError:
                continue
            if _digest(code) == entry.get("code"):
                found.append((measure, code))
    return found


def run_collectors(home: Path, profile: Path, campaign_id: str) -> dict | None:
    """Run every tested collector and save its rows; None when the campaign has none yet."""
    collectors = ready(home, campaign_id)
    if not collectors:
        return None
    results, failed = [], []

    def fetch(item):
        try:
            return _execute(profile, campaign_id, *item)
        except CollectorError as error:
            return error

    # Each collector waits on its provider, so they run side by side; saving stays on this thread.
    with ThreadPoolExecutor(max_workers=PARALLEL, thread_name_prefix="oma-collector") as pool:
        fetched = list(pool.map(fetch, collectors))
    for (measure, _), rows in zip(collectors, fetched, strict=True):
        try:
            if isinstance(rows, CollectorError):
                raise rows
            saved = save_observations(home, campaign_id, rows)
        except (CollectorError, AnalyticsError) as error:
            failed.append(measure)
            _record(home, campaign_id, measure["id"], last_run_at=_now(), last_ok=False, error=str(error))
            results.append({"measure": measure["id"], "saved": 0, "error": str(error)})
        else:
            _record(home, campaign_id, measure["id"], last_run_at=_now(), last_ok=True, error=None, rows=saved)
            results.append({"measure": measure["id"], "saved": saved})
    # A planned measure with no passing collector stays empty on the dashboard: report it like a failure.
    absent = missing(home, campaign_id)
    results += [{"measure": measure_id, "saved": 0, "error": MISSING} for measure_id in absent]
    return {"campaign_id": campaign_id, "results": results, "failed": [measure["id"] for measure in failed] + absent}
