"""Check a publication draft against what its social platform accepts, before anyone reviews it."""

from functools import cache
import json
from pathlib import Path
import re

_RULES = Path(__file__).with_name("schemas") / "platform-rules.json"
_HASHTAG = re.compile(r"(?<![\w&])#\w+")
# A thread is one publication whose posts are separated by a line holding only "---".
_THREAD_BREAK = re.compile(r"\n[ \t]*---[ \t]*\n")
_MEDIA_WORDS = {"image": "an image", "video": "a video", "document": "a document"}


@cache
def rules() -> dict:
    """Every platform's rules, keyed by integration ID."""
    return json.loads(_RULES.read_text(encoding="utf-8"))["platforms"]


def channel_file(platform: str) -> str:
    """The channel rules file an agent should read for this platform."""
    rule = rules().get(platform)
    return f"channels/{rule['channel']}.md" if rule else "channels/README.md"


def _either(kinds: list[str]) -> str:
    words = [_MEDIA_WORDS[kind] for kind in kinds]
    return words[0] if len(words) == 1 else ", ".join(words[:-1]) + " or " + words[-1]


def check(draft: dict) -> tuple[list[str], list[str]]:
    """The problems that stop this draft being saved for review, and advice that does not."""
    platform, kind = draft.get("platform"), draft.get("kind")
    rule = rules().get(platform) if isinstance(platform, str) else None
    if rule is None or kind not in ("post", "reply"):
        return [], []
    limits = rule["post" if kind == "post" else "reply"]
    content = draft.get("content") or {}
    text = content.get("text") or ""
    media = content.get("media") or []
    name, guide = rule["name"], channel_file(platform)
    errors: list[str] = []
    warnings: list[str] = []
    if limits.get("api") is False:
        errors.append(f"{name} {kind}s can't be sent through the API. Hand the copy to a person to send "
                      f"from the app (see {guide}).")
        return errors, warnings
    if kind == "post":
        allowed = limits.get("media_kinds", [])
        if limits.get("media") == "required" and not media:
            errors.append(f"{name} posts need {_either(allowed)} ({limits['formats']}). Add a compatible cleared "
                          "or original asset to content.media and save again "
                          f"(see {guide} and references/social-publishing.md).")
        wrong = sorted({item.get("kind") for item in media} - set(allowed))
        if wrong:
            errors.append(f"{name} posts take {_either(allowed)}, not {', '.join(wrong)}.")
        if len(media) > limits.get("max_media", len(media)):
            errors.append(f"{name} posts take at most {limits['max_media']} media items; this has {len(media)}.")
        if limits.get("single_video") and any(item.get("kind") == "video" for item in media) and len(media) > 1:
            errors.append(f"A {name} video post has exactly one video and nothing else.")
        if limits.get("public_media_url") and any(not str(item.get("url", "")).startswith("https://")
                                                  and not (limits.get("media_upload") and item.get("preview"))
                                                  for item in media):
            uploads = " or a preview file (`preview`)" if limits.get("media_upload") else ""
            errors.append(f"{name} fetches media from a public link: give every media item a public https `url`"
                          f"{uploads}.")
        title = content.get("title") or ""
        if limits.get("title") == "required" and not title.strip():
            errors.append(f"{name} posts need a title in content.title.")
        if title and len(title) > limits.get("max_title", len(title)):
            errors.append(f"{name} titles are at most {limits['max_title']} characters; this has {len(title)}.")
        hashtags = len(_HASHTAG.findall(text))
        if hashtags > limits.get("max_hashtags", hashtags):
            errors.append(f"{name} allows at most {limits['max_hashtags']} hashtags; this has {hashtags}.")
    limit = limits.get("max_text_with_media") if media and limits.get("max_text_with_media") else limits.get("max_text")
    parts = _THREAD_BREAK.split(text) if limits.get("thread") else [text]
    for number, part in enumerate(parts, 1):
        if limit and len(part) > limit:
            what = "captions with media" if limit == limits.get("max_text_with_media") else f"{kind}s"
            subject = f"post {number} of the thread" if len(parts) > 1 else "this"
            errors.append(f"{name} {what} are at most {limit:,} characters; {subject} has {len(part):,}.")
    soft = limits.get("soft_max_text")
    if soft and any(len(part) > soft for part in parts) and not errors:
        warnings.append(limits.get("soft_max_text_note") or f"{name} {kind}s usually stay under {soft} characters.")
    return errors, warnings
