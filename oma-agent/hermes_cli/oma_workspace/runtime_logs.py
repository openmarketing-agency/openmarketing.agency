"""Readable view of Hermes runtime logs for Campaign → Agent activity.

A Hermes record repeats its session tag, logger name, provider and URL on every line, and most
lines are start-up chatter. This keeps the record's meaning: a summary, the problems, then one
short line per event. Text that is not Hermes log output is returned unchanged.
"""

import json
import re

RECORD = re.compile(
    r"^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)[,.]\d+ ([A-Z]+) (?:\[([^\]\s]{1,200})\] )?([\w.-]+): (.*)$")
API_CALL = re.compile(
    r"API call #(\d+): .*?\bin=(\d+) out=(\d+)\b.*?\blatency=([\d.]+)s(?:.*?\bcache=\d+/\d+ \((\d+)%\))?")
TOOL_DONE = re.compile(r"tool (\S+) completed \(([\d.]+)s, (\d+) chars\)")
TOOL_FAILED = re.compile(r"Tool (\S+) returned error \(([\d.]+)s\): (.*)$")
TURN = re.compile(r"conversation turn: .*?\bmodel=(\S+).*?\bplatform=(\S+).*?\bmsg='(.*)'?$")
CRON_RUN = re.compile(r"Running job '(.+?)' \(ID: [^)]*\)")
MCP_TOOLS = re.compile(r"MCP: (\d+) tool\(s\) from (\d+) server\(s\)(?: \((\d+) failed: (.*)\))?")
# Thread and object identities say nothing to the operator.
THREAD_NOISE = re.compile(r"\s*\bthread=\S+")
JSON_ERROR = re.compile(r'"error":\s*"((?:[^"\\]|\\.)*)')
JSON_OUTPUT = re.compile(r'"output":\s*"((?:[^"\\]|\\.)*)')

# Start-up and bookkeeping records that never need the operator's attention.
QUIET_LOGGERS = ("hermes_cli.plugins", "hermes_cli.plugin_capabilities", "agent.prompt_cache_lifecycle",
                 "tools.environments", "tools.file_tools", "tools.tool_result_storage", "hermes.lint", "agent.lsp")
QUIET_MESSAGES = (
    re.compile(r"check_fn \S+ returned False"),
    re.compile(r"Normalized provider-minted parallel tool-call ids"),
    re.compile(r"OpenAI client (?:created|closed)"),
    re.compile(r"Prompt: "),
    re.compile(r"loaded credential pool"),
    re.compile(r"MCP: registered \d+ already-connected"),
    re.compile(r"tool_search activated"),
    re.compile(r"Auxiliary auto-detect"),
)
MAX_PROBLEMS = 30


def _quiet(level, logger, message):
    if any(pattern.search(message) for pattern in QUIET_MESSAGES[:2]):
        return True  # routine even when logged as a warning
    return level == "INFO" and (logger.startswith(QUIET_LOGGERS) or any(p.search(message) for p in QUIET_MESSAGES))


def _thousands(count):
    return f"{count / 1000:.1f}k".replace(".0k", "k") if count >= 1000 else str(count)


def _tool(name):
    if name.startswith("mcp__"):
        server, _, tool = name[5:].partition("__")
        return f"{server}: {tool}" if tool else name
    return name


def _unescape(text):
    try:
        return json.loads(f'"{text}"')
    except ValueError:
        return text.replace("\\n", " ").replace('\\"', '"')


def _one_line(text, limit=600):
    text = " ".join(text.split())
    return text if len(text) <= limit else text[:limit].rstrip() + " …"


def _tool_error(payload):
    """The useful text of a failed tool's (often cut-off) JSON result, on one line."""
    return _one_line(_tool_error_text(payload))


def _tool_error_text(payload):
    try:
        value = json.loads(payload)
    except ValueError:
        value = None
    if isinstance(value, dict):
        for key in ("error", "output", "message", "content"):
            if isinstance(value.get(key), str) and value[key].strip():
                return value[key].strip()
    for pattern in (JSON_ERROR, JSON_OUTPUT):
        found = pattern.search(payload)
        if found and found[1].strip():
            cut = found.end() == len(payload.rstrip())
            return _unescape(found[1]).strip() + (" …" if cut else "")
    return payload.strip()


def _records(text):
    records = []
    for line in text.splitlines():
        found = RECORD.match(line)
        if found:
            date, time, level, session, logger, message = found.groups()
            records.append({"date": date, "time": time, "level": level, "session": session,
                            "logger": logger, "message": message, "extra": []})
        elif records and line.strip():
            records[-1]["extra"].append(line)
    return records


def _cause(extra):
    """A traceback's last line names the exception; the stack frames stay in the raw log."""
    if not any(line.startswith("Traceback") for line in extra):
        return [line.strip() for line in extra[:3]]
    last = next((line.strip() for line in reversed(extra) if line.strip() and not line.startswith(" ")), "")
    return [last] if last else []


def _event(record, stats):
    """Return (marker, text) for one record, or None to leave it out."""
    level, logger, message = record["level"], record["logger"], record["message"]
    if _quiet(level, logger, message):
        return None
    if found := API_CALL.search(message):
        number, tokens_in, tokens_out, latency, cached = found.groups()
        stats["model_calls"] += 1
        stats["peak"] = max(stats["peak"], int(tokens_in))
        stats["output"] += int(tokens_out)
        cache = f" · {cached}% cached" if cached else ""
        return " ", f"Model call #{number} · {float(latency):.1f}s · {_thousands(int(tokens_in))} in · {_thousands(int(tokens_out))} out{cache}"
    if found := TOOL_DONE.search(message):
        stats["tools"] += 1
        return " ", f"{_tool(found[1])} ✓ {float(found[2]):.2f}s · {_thousands(int(found[3]))} chars"
    if found := TOOL_FAILED.search(message):
        stats["tools"] += 1
        stats["tool_failures"] += 1
        return "⚠", f"{_tool(found[1])} failed: {_tool_error(found[3])}"
    if found := TURN.search(message):
        prompt = found[3].rstrip("'")
        return " ", f"Turn started · {found[2]} · {found[1]} · “{prompt[:90]}{'…' if len(prompt) > 90 else ''}”"
    if found := CRON_RUN.search(message):
        return " ", f"Cron job '{found[1]}' started"
    if found := MCP_TOOLS.search(message):
        if found[3] and int(found[3]):
            return "⚠", f"MCP: {found[3]} server(s) unavailable: {found[4]}. {found[1]} tool(s) loaded."
        return " ", f"MCP: {found[1]} tool(s) from {found[2]} server(s)"
    marker = {"WARNING": "⚠", "ERROR": "✕", "CRITICAL": "✕"}.get(level, " ")
    short = logger.rsplit(".", 1)[-1]
    return marker, f"{short}: {_one_line(THREAD_NOISE.sub('', message))}"


def _duration(start, end):
    seconds = max(0, end - start)
    hours, rest = divmod(seconds, 3600)
    minutes, seconds = divmod(rest, 60)
    return f"{hours}h {minutes}m" if hours else f"{minutes}m {seconds}s" if minutes else f"{seconds}s"


def _seconds(record):
    hours, minutes, seconds = map(int, record["time"].split(":"))
    return hours * 3600 + minutes * 60 + seconds


def readable_log(text):
    """Summarize Hermes log text for people. Unrecognized text is returned as it is."""
    records = _records(text)
    if not records:
        return text
    stats = {"model_calls": 0, "peak": 0, "output": 0, "tools": 0, "tool_failures": 0}
    sessions = {record["session"] for record in records if record["session"]}
    events, problems, counts = [], {}, {"⚠": 0, "✕": 0}
    date = session = None
    for record in records:
        event = _event(record, stats)
        if event is None:
            continue
        marker, line = event
        if record["date"] != date:
            date = record["date"]
            events.append(f"── {date}")
        if len(sessions) > 1 and record["session"] and record["session"] != session:
            session = record["session"]
            events.append(f"── Session {session[:24]}{'…' if len(session) > 24 else ''}")
        detail = _cause(record["extra"])
        events.append(f"{record['time']}  {marker} {line}")
        events.extend(f"            ↳ {extra}" for extra in detail)
        if marker in counts:
            counts[marker] += 1
            key = (marker, line)
            if key not in problems:
                problems[key] = {"time": record["time"], "count": 0, "detail": detail}
            problems[key]["count"] += 1
    start, end = records[0], records[-1]
    span = f"{start['time']} – {end['time']}" if start["date"] == end["date"] else f"{start['date']} {start['time']} – {end['date']} {end['time']}"
    elapsed = _duration(_seconds(start), _seconds(end)) if start["date"] == end["date"] else None
    facts = [f"{span}{f' ({elapsed})' if elapsed else ''}"]
    if stats["model_calls"]:
        facts.append(f"{stats['model_calls']} model calls · peak context {_thousands(stats['peak'])} tokens · "
                     f"{_thousands(stats['output'])} output tokens")
    tools = f"{stats['tools']} tool calls" + (f", {stats['tool_failures']} failed" if stats["tool_failures"] else "")
    facts.append(f"{tools} · {counts['⚠']} warnings · {counts['✕']} errors")
    if len(sessions) > 1:
        facts.append(f"{len(sessions)} sessions")
    lines = ["Summary", *(f"  {fact}" for fact in facts), ""]
    if problems:
        lines.append(f"Problems ({len(problems)})")
        for (marker, line), info in list(problems.items())[:MAX_PROBLEMS]:
            repeat = f" (×{info['count']})" if info["count"] > 1 else ""
            lines.append(f"  {info['time']}  {marker} {line}{repeat}")
            lines.extend(f"              ↳ {extra}" for extra in info["detail"])
        if len(problems) > MAX_PROBLEMS:
            lines.append(f"  … and {len(problems) - MAX_PROBLEMS} more below.")
        lines.append("")
    lines.append("Events")
    lines.extend(events)
    return "\n".join(lines) + "\n"


def log_problems(text):
    """Return (problems, stats) from Hermes log text, for views that place problems themselves.

    A problem is {date, time, level, text, detail, tool}; `tool` marks a failed tool call, which a
    transcript already shows as a failed step."""
    stats = {"model_calls": 0, "peak": 0, "output": 0, "tools": 0, "tool_failures": 0}
    problems = []
    for record in _records(text):
        event = _event(record, stats)
        if event and event[0] in ("⚠", "✕"):
            problems.append({"date": record["date"], "time": record["time"],
                             "level": "error" if event[0] == "✕" else "warning", "text": event[1],
                             "detail": _cause(record["extra"]), "tool": bool(TOOL_FAILED.search(record["message"]))})
    return problems, stats
