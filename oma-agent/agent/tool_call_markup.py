"""Patterns for tool-call markup a model wrote into its visible text instead of a native call.

Shared by the storage stripper (``agent.agent_runtime_helpers.strip_think_blocks``) and the CLI
display stripper (``hermes_cli.cli_render._strip_reasoning_tags``). Markup that survives stripping
reaches the user as the answer; markup that is stripped leaves an empty reply, which the
empty-response recovery retries.
"""

from __future__ import annotations

import re

TOOL_CALL_TAG_NAMES = ("tool_call", "tool_calls", "tool_result", "function_call", "function_calls", "toolcall")
# Optional XML namespace prefix: some models serialize native tool calls as <ns:function_calls>.
_NS_PREFIX = r"(?:[\w.-]+:)?"
TOOL_CALL_BLOCK_PATTERNS = tuple(
    re.compile(rf"<{_NS_PREFIX}{name}\b[^>]*>.*?</{_NS_PREFIX}{name}>", re.DOTALL | re.IGNORECASE)
    for name in TOOL_CALL_TAG_NAMES
)

# Named <function name=...> blocks; boundary- and name-gated so prose mentions survive.
NAMED_FUNCTION_BLOCK_PATTERN = re.compile(
    r'(?:(?<=^)|(?<=[\n\r.!?:]))[ \t]*'
    r'<function\b[^>]*\bname\s*=[^>]*>'
    r'(?:(?:(?!</function>).)*)</function>', re.DOTALL | re.IGNORECASE,
)
STRAY_TOOL_CALL_CLOSER_PATTERN = re.compile(
    rf'</(?:{_NS_PREFIX}(?:{"|".join(TOOL_CALL_TAG_NAMES)}|function))>\s*', re.IGNORECASE
)

# An unclosed tool call is unrecoverable (#101899), so drop its remaining block.
# Stray argument tags only identify fragment lines, not the rest of the text
# (#102303). Require a line-start tag (optionally glued to a bare tool name,
# process_manage<arg_key>) or a line-ending closer (wait</arg_value>) so inline
# prose mentions and subsequent prose survive.
UNTERMINATED_TOOL_CALL_PATTERN = re.compile(
    rf'(?:^|\n)[ \t]*<{_NS_PREFIX}(?:{"|".join(TOOL_CALL_TAG_NAMES)})\b[^>]*>.*$'
    r'|(?:^|\n)[ \t]*[\w.:-]*</?arg_(?:key|value)\b[^\n]*'
    r'|(?:^|\n)[^\n<]*</arg_(?:key|value)>[ \t\r]*(?=\n|$)',
    re.DOTALL | re.IGNORECASE,
)

# DeepSeek's native call syntax (DSML) arrives as text when the serving stack fails to parse it,
# often because the sample is degenerate (<｜DSML｜ calls> for <｜DSML｜function_calls>). The
# full-width bars are special tokens, never prose, so any DSML element is a failed call: closed
# elements go and keep the prose after them, then stray closers, then an opener runs to the end.
_DSML = "｜DSML｜"
_DSML_MARKER = re.compile(rf"</?{_DSML}")
_DSML_PREFIXES = (f"<{_DSML}", f"</{_DSML}")
_DSML_NAME = re.compile(r"\s*(\w+)")
DSML_PATTERNS = (
    re.compile(rf"<{_DSML}\s*(\w+)\b[^>]*>.*?</{_DSML}\s*\1\s*>\s*", re.DOTALL),
    re.compile(rf"</{_DSML}[^>]*>\s*"),
    re.compile(rf"<{_DSML}.*$", re.DOTALL),
)


class StreamingDSMLScrubber:
    """Hide failed DeepSeek calls before any part of their payload reaches a stream consumer."""

    def __init__(self) -> None:
        self.reset()

    def reset(self) -> None:
        self._pending = ""
        self._closing: str | None = None

    def feed(self, text: str) -> str:
        buf = self._pending + text
        self._pending = ""
        visible = []
        while marker := _DSML_MARKER.search(buf):
            if self._closing is None:
                visible.append(buf[:marker.start()])
            end = buf.find(">", marker.end())
            if end < 0:
                self._pending = buf[marker.start():]
                return "".join(visible)
            header = buf[marker.end():end]
            if buf[marker.start() + 1] == "/":
                if self._closing == header.strip():
                    self._closing = None
            elif self._closing is None:
                name = _DSML_NAME.match(header)
                self._closing = name[1] if name else ""
            buf = buf[end + 1:]
        # Keep a possible marker split across deltas, including when waiting for a close tag.
        for size in range(min(len(buf), len(_DSML_PREFIXES[1]) - 1), 0, -1):
            suffix = buf[-size:]
            if any(prefix.startswith(suffix) for prefix in _DSML_PREFIXES):
                self._pending = suffix
                buf = buf[:-size]
                break
        if self._closing is None:
            visible.append(buf)
        return "".join(visible)

    def flush(self) -> str:
        tail = self._pending if self._closing is None and "｜" not in self._pending else ""
        self.reset()
        return tail


__all__ = [
    "DSML_PATTERNS",
    "NAMED_FUNCTION_BLOCK_PATTERN",
    "STRAY_TOOL_CALL_CLOSER_PATTERN",
    "TOOL_CALL_BLOCK_PATTERNS",
    "TOOL_CALL_TAG_NAMES",
    "UNTERMINATED_TOOL_CALL_PATTERN",
    "StreamingDSMLScrubber",
]
