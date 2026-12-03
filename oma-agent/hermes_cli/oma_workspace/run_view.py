"""The Run view of one campaign session: what it was asked, what it did, and how it ended.

Built from the session's stored messages and its runtime log, without a model call. Each tool
call becomes one plain-language step; its full arguments and result stay in the transcript.
"""

import json
import re
import time

from .runtime_logs import log_problems

MAX_ITEMS = 1500
TEXT_LIMIT = 4000
RESULT_LIMIT = 12000
ARGUMENT_LIMIT = 2000
OUTCOME_LIMIT = 200

_WRITE = re.compile(r"(?:^|_)(?:create|save|send|publish|write|update|delete|complete|post|approve|finish|claim|"
                    r"comment|block|patch|edit|set|add|remove|reply|upload)(?:_|$)", re.IGNORECASE)
_COMPOSIO_WRITE = re.compile(r"(?:^|_)(?:CREATE|SEND|UPDATE|DELETE|POST|PUBLISH|INSERT|ADD|REMOVE|PATCH|REPLY|UPLOAD)(?:_|$)")
_CD_PREFIX = re.compile(r"^\s*cd\s+\S+\s*&&\s*")
_SCRATCH = re.compile(r"/(?:tmp|scratch|cache)/")
_HOST_PATH = re.compile(r"/\S*?/\.oma/(?:agent/(?:oma/)?)?")
_OMA_COMMAND = re.compile(r"hermes\s+--run-module\s+hermes_cli\.oma_campaigns\s+([\w-]+)\s*(.*)")
_OMA_CHANGE = re.compile(r"(?:^|-)(?:save|record|publish|approve|create|update|delete|finish|claim|set|add|remove)(?:-|$)")
_RUNTIME_NOTE = re.compile(r"^(?:IMPORTANT|CURRENT RUN TIME|SYSTEM|NOTE)\b[^:\]]*:")
_KANBAN_TITLE = re.compile(r"^#\s*Kanban task (\S+):\s*(.+)$", re.MULTILINE)


def _one_line(value, limit=160):
    text = " ".join(str(value or "").split())
    return text if len(text) <= limit else text[:limit - 1].rstrip() + "…"


def _path(value):
    """A workspace path without the host prefix the operator already knows."""
    text = str(value or "")
    for marker in ("/.oma/agent/oma/", "/.oma/agent/", "/.oma/"):
        if marker in text:
            return text.split(marker, 1)[1]
    return text


def _file_effect(args):
    """Scratch files an agent writes for itself are not changes worth auditing."""
    return "run" if _SCRATCH.search(str(args.get("path") or "")) else "change"


def _tool_name(name):
    if name.startswith("mcp__"):
        server, _, tool = name[5:].partition("__")
        return f"{server}: {tool}" if tool else name
    return name


def _names(values):
    """Distinct names in order, a repeat shown once with its count: "RUN_REPORT ×5"."""
    counts = {}
    for value in values:
        if isinstance(value, str) and value:
            counts[value] = counts.get(value, 0) + 1
    return ", ".join(_one_line(name, 60) + (f" ×{count}" if count > 1 else "") for name, count in counts.items())[:200]


def _quoted(value):
    return f"“{_one_line(value, 120)}”" if value else ""


def _command(args):
    return _one_line(_HOST_PATH.sub("", _CD_PREFIX.sub("", str(args.get("command") or ""))), 200)


def _terminal(args):
    command = _command(args)
    if found := _OMA_COMMAND.search(command):
        verb, rest = found[1], found[2]
        return "Campaign command", _one_line(f"{verb} {rest}"), "change" if _OMA_CHANGE.search(verb) else "read"
    return "Ran", command, "run"


def _queries(args):
    queries = args.get("queries") or args.get("query") or ""
    if isinstance(queries, list):
        return _names(item.get("use_case") if isinstance(item, dict) else item for item in queries)
    return _quoted(queries)


def _composio_execute(args):
    slugs = [tool.get("tool_slug") for tool in args.get("tools") or [] if isinstance(tool, dict)]
    effect = "change" if any(isinstance(slug, str) and _COMPOSIO_WRITE.search(slug) for slug in slugs) else "read"
    return "Composio", _names(slugs), effect


def _skill_manage(args):
    operations = [op for op in args.get("operations") or [] if isinstance(op, dict)]
    return "Updated skill", _names(f"{op.get('name')} ({op.get('action')})" for op in operations), "change"


def _clarify(args):
    questions = args.get("questions") or []
    first = questions[0] if questions and isinstance(questions[0], dict) else {}
    return "Asked you", _one_line(first.get("question") or args.get("question"), 200), "ask"


# Each describer turns a call's arguments into (label, target, effect). Effect is read, change,
# run (a command, which may do either) or ask.
DESCRIBE = {
    "read_file": lambda a: ("Read", _path(a.get("path")), "read"),
    "write_file": lambda a: ("Wrote", _path(a.get("path")), _file_effect(a)),
    "patch": lambda a: ("Edited", _path(a.get("path")), _file_effect(a)),
    "search_files": lambda a: ("Searched files", _one_line(f"{a.get('pattern') or ''} in {_path(a.get('path')) or '.'}"), "read"),
    "terminal": _terminal,
    "skill_view": lambda a: ("Loaded skill", _one_line(a.get("name")), "read"),
    "skills_search": lambda a: ("Searched skills", _quoted(a.get("query")), "read"),
    "skills_list": lambda a: ("Listed skills", "", "read"),
    "skill_manage": _skill_manage,
    "tool_search": lambda a: ("Looked up tools", _queries(a), "read"),
    "tool_describe": lambda a: ("Read tool docs", _names(map(_tool_name, filter(lambda n: isinstance(n, str), a.get("names") or []))), "read"),
    "web_search": lambda a: ("Searched the web", _quoted(a.get("query")), "read"),
    "web_extract": lambda a: ("Read web pages", _names(a.get("urls") or []), "read"),
    "clarify": _clarify,
    "delegate_task": lambda a: ("Delegated", _one_line(a.get("goal") or a.get("task"), 200), "change"),
    "memory": lambda a: ("Updated memory", _one_line(a.get("action")), "change"),
    "todo": lambda a: ("Updated its plan", "", "read"),
    "send_message": lambda a: ("Sent a message", _one_line(a.get("target")), "change"),
    "mcp__composio__COMPOSIO_MULTI_EXECUTE_TOOL": _composio_execute,
    "mcp__composio__COMPOSIO_SEARCH_TOOLS": lambda a: ("Searched Composio tools", _queries(a), "read"),
}


def _api(name, args):
    method = str(args.get("method") or "GET").upper()
    return f"{name.removesuffix('_api').capitalize()} API", _one_line(f"{method} {args.get('path') or ''}"), \
        "read" if method == "GET" else "change"


def _settings(name, args):
    app = name.removesuffix("_settings").capitalize()
    values = args.get("values")
    return (f"Changed {app} settings", _names(values), "change") if values else (f"Read {app} settings", "", "read")


def _generic(name, args):
    if name.startswith("mcp__"):
        server, _, tool = name[5:].partition("__")
        label, target = server.capitalize(), tool or name
    else:
        label, target = name.replace("_", " ").capitalize(), ""
    for key in ("title", "id", "task_id", "name", "path", "query"):
        if isinstance(args.get(key), str):
            target = _one_line(f"{target} {args[key]}".strip())
            break
    return label, target, "change" if _WRITE.search(name.rsplit("__", 1)[-1]) else "read"


def describe(name, args):
    if name in DESCRIBE:
        return DESCRIBE[name](args)
    if name.endswith("_api"):
        return _api(name, args)
    if name.endswith("_settings"):
        return _settings(name, args)
    return _generic(name, args)


def _json(text):
    try:
        return json.loads(text)
    except (TypeError, ValueError, RecursionError):
        return None


def _last_line(text):
    """The last line that says something; lines of only brackets and punctuation are skipped."""
    lines = [line for line in str(text or "").splitlines() if re.search(r"\w", line)]
    return _one_line(_HOST_PATH.sub("", lines[-1]), OUTCOME_LIMIT) if lines else ""


def _output(text):
    """Command output in brief: a JSON object's short fields, a list's length, or its last line."""
    stripped = str(text or "").strip()
    documents = []
    decoder = json.JSONDecoder()
    while stripped:
        try:
            value, end = decoder.raw_decode(stripped)
        except ValueError:
            return _last_line(text)
        documents.append(value)
        stripped = stripped[end:].lstrip()
    value = documents[-1] if documents else None
    if isinstance(value, dict):
        fields = [f"{key}: {item}" for key, item in value.items()
                  if isinstance(item, (str, int, float, bool)) and len(str(item)) <= 40][:3]
        return _one_line(" · ".join(fields), OUTCOME_LIMIT) or f"{len(value)} fields"
    if isinstance(value, list):
        return f"{len(value)} items"
    return _last_line(text)


def _failure(value, text):
    """The reason a tool result failed, or None when it succeeded."""
    if not isinstance(value, dict):
        return _one_line(text, OUTCOME_LIMIT) if text.lstrip().startswith(("Error", "BLOCKED")) else None
    if isinstance(value.get("error"), str) and value["error"].strip():
        return _one_line(value["error"], OUTCOME_LIMIT)
    if value.get("success") is False:
        return _one_line(value.get("message") or "The tool reported a failure.", OUTCOME_LIMIT)
    code = value.get("exit_code")
    if type(code) is int and code != 0:
        return _one_line(f"exit {code}: {_last_line(value.get('output'))}", OUTCOME_LIMIT)
    status = value.get("status")
    if type(status) is int and status >= 400:
        return f"HTTP {status}"
    return None


def _outcome(value):
    """A short success summary, when the result says something worth showing."""
    if not isinstance(value, dict):
        return ""
    for key, unit in (("total_lines", "lines"), ("total_count", "matches"), ("count", "found")):
        if type(value.get(key)) is int:
            return f"{value[key]} {unit}"
    if type(value.get("status")) is int:
        return f"HTTP {value['status']}"
    if isinstance(value.get("output"), str):
        return _output(value["output"])
    return ""


def _call(raw):
    """(call id, tool name, arguments) of a stored tool call; tool_call wrappers name the inner tool."""
    function = raw.get("function") if isinstance(raw, dict) else None
    if not isinstance(function, dict) or not isinstance(function.get("name"), str):
        return None
    name, args = function["name"], function.get("arguments")
    args = _json(args) if isinstance(args, str) else args
    args = args if isinstance(args, dict) else {}
    if name == "tool_call":
        inner = args.get("calls")
        inner = _json(inner) if isinstance(inner, str) else inner
        if isinstance(inner, list) and len(inner) == 1 and isinstance(inner[0], dict):
            name, args = str(inner[0].get("name") or name), inner[0].get("arguments")
            args = _json(args) if isinstance(args, str) else args
            args = args if isinstance(args, dict) else {}
        elif isinstance(inner, list):
            return raw.get("id"), "tool_call", {"tools": [call.get("name") for call in inner if isinstance(call, dict)]}
    return raw.get("id"), name, args


def _step(call_id, name, args, at, clean):
    label, target, effect = (("Ran tools", _names(args.get("tools") or []), "run") if name == "tool_call"
                             else describe(name, args))
    arguments = json.dumps(args, ensure_ascii=False, indent=2) if args else ""
    return {"type": "step", "call": call_id, "id": None, "at": at, "tool": clean(name)[:200],
            "label": label, "target": clean(target), "effect": effect, "status": "pending", "outcome": "",
            "arguments": clean(arguments)[:ARGUMENT_LIMIT]}


def _finish(step, row, clean):
    text = row["content"] if isinstance(row["content"], str) else ""
    value = _json(text)
    failure = _failure(value, text)
    step.update(id=row["id"], at=row["timestamp"] or step["at"], status="error" if failure else "ok",
                outcome=clean(failure or _outcome(value)))


def _bracket_block(text):
    """Length of a leading [..] block, counting nested brackets, or 0."""
    depth = 0
    for index, char in enumerate(text):
        depth += {"[": 1, "]": -1}.get(char, 0)
        if depth == 0:
            return index + 1 if index else 0
    return 0


def prompt(text, category):
    """Split the first message into the runtime's instructions and the actual task."""
    rest, preamble = text.strip(), []
    while rest.startswith("[") and _RUNTIME_NOTE.match(rest[1:]):
        end = _bracket_block(rest)
        if not end:
            break
        preamble.append(rest[:end])
        rest = rest[end:].strip()
    title = {"cron": "Scheduled run", "worker": "Kanban task", "delegated": "Delegated task"}.get(category, "Request")
    if found := _KANBAN_TITLE.search(rest):
        title = f"Kanban task: {found[2].strip()}"
    return {"title": title, "task": rest, "preamble": "\n\n".join(preamble)}


def _epoch(problem):
    try:
        return time.mktime(time.strptime(f"{problem['date']} {problem['time']}", "%Y-%m-%d %H:%M:%S"))
    except (OverflowError, ValueError):
        return None


def _place_problems(items, problems):
    """Insert runtime problems that are not tool failures where they happened."""
    placed, seen = list(items), set()
    for problem in problems:
        if problem["tool"] or problem["text"] in seen:
            continue
        seen.add(problem["text"])
        at = _epoch(problem)
        entry = {"type": "problem", "at": at, "level": problem["level"], "text": problem["text"],
                 "detail": problem["detail"]}
        index = next((i for i, item in enumerate(placed) if at is not None and (item.get("at") or 0) > at), len(placed))
        placed.insert(index, entry)
    return placed


def _items(rows, category, clean, suffix):
    items, pending, task = [], {}, None
    for row in rows:
        text = row["content"] if isinstance(row["content"], str) else ""
        if suffix and row["role"] == "user":
            text = text.removesuffix(suffix)
        at = row["timestamp"]
        if row["role"] == "user":
            if task is None:
                task = {k: clean(v) for k, v in prompt(text, category).items()}
            else:
                items.append({"type": "user", "id": row["id"], "at": at, "text": clean(text)[:TEXT_LIMIT]})
        elif row["role"] == "assistant":
            calls = [call for call in map(_call, _json(row["tool_calls"] or "[]") or []) if call]
            if text.strip():
                items.append({"type": "note" if calls else "reply", "id": row["id"], "at": at,
                              "text": clean(text)[:RESULT_LIMIT if not calls else TEXT_LIMIT]})
            for call_id, name, args in calls:
                step = _step(call_id, name, args, at, clean)
                items.append(step)
                if call_id:
                    pending[call_id] = step
        elif row["role"] == "tool":
            step = pending.pop(row["tool_call_id"], None)
            if step is None:
                step = _step(None, str(row["tool_name"] or "tool"), {}, at, clean)
                items.append(step)
            _finish(step, row, clean)
    return task, items


def run_view(rows, category, log_text, clean, suffix=""):
    """The Run view of one session from its ordered message rows and its runtime log text."""
    task, items = _items(rows, category, clean, suffix)
    replies = [index for index, item in enumerate(items) if item["type"] == "reply"]
    last_step = max((index for index, item in enumerate(items) if item["type"] == "step"), default=-1)
    result = items.pop(replies[-1])["text"] if replies and replies[-1] > last_step else None
    problems, stats = log_problems(log_text)
    steps = [item for item in items if item["type"] == "step"]
    times = [row["timestamp"] for row in rows if type(row["timestamp"]) in (int, float)]
    header = {
        "started": min(times) if times else None, "ended": max(times) if times else None,
        "steps": len(steps), "failed": sum(step["status"] == "error" for step in steps),
        "changes": sum(step["effect"] == "change" for step in steps),
        "modelCalls": stats["model_calls"], "peakContext": stats["peak"], "outputTokens": stats["output"],
        "warnings": sum(p["level"] == "warning" and not p["tool"] for p in problems),
        "errors": sum(p["level"] == "error" and not p["tool"] for p in problems),
    }
    items = _place_problems(items, [{**p, "text": clean(p["text"]), "detail": [clean(d) for d in p["detail"]]}
                                    for p in problems])
    return {"header": header, "task": task, "result": result, "items": items[:MAX_ITEMS],
            "truncated": len(items) > MAX_ITEMS}
