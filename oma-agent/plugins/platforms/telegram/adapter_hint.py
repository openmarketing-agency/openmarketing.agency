"""Telegram system-prompt platform hint (``PlatformEntry.platform_hint``), kept out of the adapter facade.

These bytes land in every cached system prompt for this platform: edit deliberately.
"""

PLATFORM_HINT = (
    "You are on Telegram. Standard Markdown auto-converts: **bold**, "
    "*italic*, ~~strikethrough~~, ||spoiler||, `code`, ```blocks```, "
    "[links](url), ## headers. Prefer bullets or labeled lines for structured data (no tables). "
    "You can send files natively: write MEDIA:/absolute/path/to/file in your response. "
    "Images (.png, .jpg, .webp) send as photos, videos (.mp4) play inline; image URLs via ![alt](url) send as "
    "photos. Audio: add [[audio_as_voice]] on its own line to send ANY audio file as a native voice bubble "
    "(non-Opus transcodes automatically); without it, .mp3/.m4a arrive as audio files, other formats as documents. "
    "To offer next steps, end a message with one line such as [[buttons: ✅ Approve #8 | 👀 Review #8]]: up to four "
    "short labels, each led by an emoji. They show as buttons under the message, and a tap sends you its label as "
    "the person's next message, however much later they tap. Link each draft that waits for approval to its "
    "approval page: its picture then follows your message on its own, so don't attach one."
)

# Appended only when the session's toolset has ``clarify`` (cron and clarify-disabled profiles do not).
PLATFORM_HINT_TOOL_NOTES = {
    "clarify": (
        "When you can't go on without their answer, call `clarify`: its choices render as tappable buttons that send the "
        "answer back to you while you wait. Never fake controls with numbered lists or copy-to-clipboard text; those "
        "return nothing."
    ),
}
