"""Design an OpenUI page for a saved workspace document with the default profile's model.

Plain requests send the document Markdown and stream the program back. A brand request instead
gives the model two read-only tools confined to that brand's record directory, so it reads the
knowledge base, config and research itself before it writes the page.
"""

from contextlib import contextmanager
import json
import os
import stat
from time import monotonic

from .errors import WorkspaceError
from .paths import open_directory, open_relative_file, read_file, relative_path


MAX_PROMPT = 32_768
MAX_MESSAGE = 50_000
MAX_PROGRAM = 24_000
MAX_TOKENS = 8000
TEXT_SUFFIXES = (".md", ".markdown", ".txt", ".yaml", ".yml", ".json", ".csv")
MAX_READ_CHARS = 40_000
MAX_READS = 16
MAX_TOOL_ROUNDS = 8
MAX_LISTED = 300
MAX_LIST_DEPTH = 4
DEADLINE_SECONDS = 150.0
CALL_TIMEOUT = 90.0
FAILED = "The default agent’s model request failed. Check its provider settings and try again."
TRUNCATED = "The default agent reached its response limit before finishing the page. Try again."
FINISH = ("Stop reading files now. Using what you have read, return only the complete OpenUI program "
          "starting with root = Stack(...).")
REPAIR = "Repair that draft using the validation feedback. Return the complete OpenUI program."

BRAND_TOOLS = [
    {"type": "function", "function": {
        "name": "list_brand_files",
        "description": "List the text and asset files saved in this brand's directory, with sizes in bytes.",
        "parameters": {"type": "object", "properties": {}, "additionalProperties": False},
    }},
    {"type": "function", "function": {
        "name": "read_brand_file",
        "description": "Read one text file from this brand's directory, such as config.yaml, the knowledge base, "
                       "design guidelines or research notes. Paths are relative to the brand directory.",
        "parameters": {
            "type": "object",
            "properties": {"path": {"type": "string", "description": "Relative path, for example knowledge-base.md"}},
            "required": ["path"], "additionalProperties": False,
        },
    }},
]


def _bounded(value, limit):
    return isinstance(value, str) and 0 < len(value) <= limit


def layout_request(body):
    """Return the model messages and the brand id a design request names, if any."""
    keys = set(body) if isinstance(body, dict) else set()
    if (not {"prompt", "message"} <= keys or keys - {"prompt", "message", "previous", "brand"}
            or not _bounded(body["prompt"], MAX_PROMPT) or not _bounded(body["message"], MAX_MESSAGE)
            or ("previous" in body and not _bounded(body["previous"], MAX_PROGRAM))
            or ("brand" in body and not _bounded(body["brand"], 64))):
        raise WorkspaceError(422, "Check the document layout request.")
    messages = [{"role": "system", "content": body["prompt"]}, {"role": "user", "content": body["message"]}]
    if "previous" in body:
        # Let the model fix its own component tree while keeping the original user turn.
        messages += [{"role": "assistant", "content": body["previous"]}, {"role": "user", "content": REPAIR}]
    return messages, body.get("brand")


def list_brand_files(brand_dir):
    """List regular files under the brand directory without following symlinks."""
    found = []

    def walk(directory, prefix, depth):
        for name in sorted(os.listdir(directory)):
            if len(found) >= MAX_LISTED:
                return
            if not relative_path(name):
                continue
            info = os.stat(name, dir_fd=directory, follow_symlinks=False)
            path = prefix + name
            if stat.S_ISREG(info.st_mode):
                found.append(f"{path} ({info.st_size} bytes)")
            elif stat.S_ISDIR(info.st_mode) and depth < MAX_LIST_DEPTH:
                with open_directory(name, directory) as child:
                    walk(child, path + "/", depth + 1)

    walk(brand_dir, "", 1)
    if len(found) >= MAX_LISTED:
        found.append(f"(listing stopped at {MAX_LISTED} files)")
    return "\n".join(found) or "The brand directory has no files."


def read_brand_file(brand_dir, path):
    """Return the text of one brand file, or raise WorkspaceError with a message for the model."""
    parts = relative_path(path)
    if not parts:
        raise WorkspaceError(422, "Use a relative path inside the brand directory, without dot names.")
    if not parts[-1].lower().endswith(TEXT_SUFFIXES):
        raise WorkspaceError(422, "Only text files can be read: " + ", ".join(TEXT_SUFFIXES) + ".")
    with open_relative_file(brand_dir, parts) as (parent, name):
        content, _ = read_file(parent, name)
    text = content.decode("utf-8")
    if len(text) > MAX_READ_CHARS:
        text = text[:MAX_READ_CHARS] + f"\n\n[Truncated after {MAX_READ_CHARS} characters.]"
    return text


@contextmanager
def _default_profile(root):
    from agent.runtime_scope import bind_profile_scope
    from hermes_cli.oma_campaigns.install import default_home

    home = default_home()
    if home != root.parent.resolve():
        raise WorkspaceError(503, "Page design needs oma-agent’s default profile.")
    with bind_profile_scope(home):
        yield


def stream_layout(root, messages, brand_dir=None):
    """Yield ``delta`` events for the program and, in brand mode, a ``read`` event per file read."""
    try:
        with _default_profile(root):
            if brand_dir is None:
                yield from _stream_program(messages)
            else:
                yield from _brand_agent(messages, brand_dir)
    except WorkspaceError:
        raise
    except Exception:
        raise WorkspaceError(502, FAILED) from None


def _stream_program(messages):
    from agent.auxiliary_client import call_llm

    result = call_llm(messages=messages, tools=[], max_tokens=MAX_TOKENS, timeout=CALL_TIMEOUT,
                      reasoning_config={"enabled": False}, stream=True)
    # Some provider shims ignore stream=True and return the completed response.
    if hasattr(result, "choices"):
        text = _final_text(result)
        if text:
            yield {"type": "delta", "text": text}
        return
    for chunk in result:
        choices = getattr(chunk, "choices", None) or []
        if not choices:
            continue
        text = getattr(getattr(choices[0], "delta", None), "content", None)
        if isinstance(text, str) and text:
            yield {"type": "delta", "text": text}
        if getattr(choices[0], "finish_reason", None) == "length":
            raise WorkspaceError(502, TRUNCATED)


def _final_text(result):
    choice = result.choices[0] if result.choices else None
    if getattr(choice, "finish_reason", None) == "length":
        raise WorkspaceError(502, TRUNCATED)
    text = getattr(getattr(choice, "message", None), "content", None)
    return text if isinstance(text, str) else ""


def _brand_agent(messages, brand_dir):
    """Run a bounded read-only tool loop, then yield the program the model returns."""
    from agent.auxiliary_client import call_llm

    messages = list(messages)
    deadline = monotonic() + DEADLINE_SECONDS
    reads = 0
    for round_number in range(MAX_TOOL_ROUNDS + 1):
        if round_number == MAX_TOOL_ROUNDS:
            messages.append({"role": "user", "content": FINISH})
        remaining = deadline - monotonic()
        if remaining < 5:
            raise WorkspaceError(504, "The default agent ran out of time while reading the brand. Try again.")
        # Tools stay declared on the last round: providers reject tool history without them.
        result = call_llm(messages=messages, tools=BRAND_TOOLS, max_tokens=MAX_TOKENS,
                          timeout=min(CALL_TIMEOUT, remaining), reasoning_config={"enabled": False})
        message = getattr(result.choices[0], "message", None) if result.choices else None
        calls = list(getattr(message, "tool_calls", None) or [])
        if not calls:
            text = _final_text(result)
            if text.strip():
                yield {"type": "delta", "text": text}
            return
        if round_number == MAX_TOOL_ROUNDS:
            break
        messages.append({"role": "assistant", "content": getattr(message, "content", None) or "", "tool_calls": [
            {"id": call.id, "type": "function", "function": {"name": call.function.name, "arguments": call.function.arguments}}
            for call in calls
        ]})
        for call in calls:
            reads += 1
            output, event = _run_tool(brand_dir, call, reads)
            if event:
                yield event
            messages.append({"role": "tool", "tool_call_id": call.id, "content": output})
    raise WorkspaceError(502, "The default agent kept reading files and never returned a page. Try again.")


def _list_tool(brand_dir, _arguments):
    return list_brand_files(brand_dir), None


def _read_tool(brand_dir, arguments):
    path = arguments.get("path")
    text = read_brand_file(brand_dir, path)
    return text, {"type": "read", "path": path, "text": text}


TOOL_HANDLERS = {"list_brand_files": _list_tool, "read_brand_file": _read_tool}


def _run_tool(brand_dir, call, count):
    """Return the tool output for the model and, for a successful read, the console's evidence event."""
    handler = TOOL_HANDLERS.get(getattr(call.function, "name", ""))
    if handler is None:
        return "Error: unknown tool. Use list_brand_files or read_brand_file.", None
    if count > MAX_READS:
        return "Read limit reached. Write the page now from what you have read.", None
    try:
        arguments = json.loads(call.function.arguments or "{}")
    except (TypeError, ValueError):
        arguments = None
    if not isinstance(arguments, dict):
        return "Error: arguments must be a JSON object.", None
    try:
        return handler(brand_dir, arguments)
    except FileNotFoundError:
        return "Error: that file does not exist. Call list_brand_files to see the saved files.", None
    except WorkspaceError as error:
        return f"Error: {error}", None
    except (OSError, UnicodeError):
        return "Error: that file cannot be read as text.", None
