"""Reply buttons: next steps the agent offers under a message, written as one line ``[[buttons: Label | Label]]``.

A chat whose adapter has ``attach_reply_buttons`` shows them under the message, and a tap sends the label back as
the person's next message, so a button works as long as the message is there. Other chats show the labels as one
plain line, so no offer is lost. Streamed replies are not covered: they show the line as text.
"""

from __future__ import annotations

import re

MAX_BUTTONS = 4
# For the chat prompt of platforms that show the line as buttons (PlatformEntry.reply_buttons).
PROMPT_NOTE = (
    "To offer next steps, end a message with one line such as [[buttons: ✅ Approve #8 | 👀 Review #8]]: up to four "
    "short labels, each led by an emoji. They show as buttons under the message, and a tap sends you its label as "
    "the person's next message, however much later they tap."
)
MAX_LABEL = 40  # characters; a longer label is cut

_LINE = re.compile(r"^[ \t]*\[\[buttons:([^\]\n]*)\]\][ \t]*(?:\r?\n|$)", re.IGNORECASE | re.MULTILINE)


def extract(text: str) -> tuple[str, list[str]]:
    """``text`` without its button lines, and their labels: in order, without repeats, at most ``MAX_BUTTONS``."""
    if not text or "[[" not in text:
        return text, []
    labels: list[str] = []

    def take(match: re.Match) -> str:
        for raw in match.group(1).split("|"):
            label = " ".join(raw.split())[:MAX_LABEL].strip()
            if label and label not in labels:
                labels.append(label)
        return ""

    cleaned = _LINE.sub(take, text)
    if cleaned == text:
        return text, []
    return re.sub(r"\n{3,}", "\n\n", cleaned).strip(), labels[:MAX_BUTTONS]


def as_text(labels: list[str]) -> str:
    """The labels as one line, for a chat that cannot show buttons."""
    return "👉 " + " · ".join(labels)
