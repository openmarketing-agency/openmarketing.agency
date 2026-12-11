"""What a reply answers: a post, a comment under a post, a chat message or a review.

A reply's draft says it in ``target.type``. When the writer leaves it out, OMA reads it from the platform and the
target's own ID or link. A publication's view gives the answer as ``target_type``, so Approvals shows the reply where
it will sit (under the post, or under the comment it answers) and the publisher makes the matching call. ``None``
means OMA can't tell, and the reply shows under a post.
"""

import re
from urllib.parse import parse_qs, unquote, urlsplit

TYPES = ("post", "comment", "message", "review")
# On these, a reply is itself a post that answers another post.
_POSTS = {"x", "twitter", "threads", "bluesky", "mastodon"}
# On these, a reply answers a message in a channel or chat.
_CHATS = {"discord", "slack", "telegram", "whatsapp"}
# On these, a business answers reviews.
_REVIEWS = {"google-business-profile", "trustpilot", "g2", "capterra"}
_VIDEO_ID = re.compile(r"[\w-]{11}")


def _parts(url: str) -> tuple[str, list[str], dict[str, list[str]], str]:
    link = urlsplit(url)
    return (link.hostname or "").lower(), [part for part in link.path.split("/") if part], parse_qs(link.query), link.fragment


def _reddit(target_id: str, url: str) -> str | None:
    # A "thing" ID names its type: t1_ is a comment, t3_ a post.
    if target_id.startswith("t1_"):
        return "comment"
    if target_id.startswith("t3_"):
        return "post"
    host, path, _query, _fragment = _parts(url)
    if "comments" in path:
        # /r/<sub>/comments/<post>/<slug or "comment">/<comment>/ is a comment; without the last part, the post.
        rest = path[path.index("comments") + 1:]
        return "comment" if len(rest) >= 3 else "post" if rest else None
    return "post" if host == "redd.it" and path else None


def _youtube(target_id: str, url: str) -> str | None:
    host, path, query, _fragment = _parts(url)
    if "lc" in query:
        return "comment"
    if "v" in query or host == "youtu.be" or (path and path[0] in ("shorts", "live")):
        return "post"
    # A video's ID has 11 characters; a comment's starts with "Ug" and is longer.
    if _VIDEO_ID.fullmatch(target_id):
        return "post"
    return "comment" if target_id.startswith("Ug") else None


def _facebook(_target_id: str, url: str) -> str | None:
    _host, path, query, _fragment = _parts(url)
    if "comment_id" in query or "reply_comment_id" in query:
        return "comment"
    post = {"posts", "permalink.php", "story.php", "photo", "photo.php", "videos", "reel", "watch"}
    return "post" if "story_fbid" in query or any(part in post for part in path) else None


def _instagram(_target_id: str, url: str) -> str | None:
    # /p/<code>/c/<comment>/ (and /r/<reply>/ after it) is a comment; /p/<code>/ or /reel/<code>/ the post.
    _host, path, _query, _fragment = _parts(url)
    if len(path) >= 4 and path[0] in ("p", "reel") and path[2] == "c":
        return "comment"
    return "post" if path and path[0] in ("p", "reel", "reels", "tv") else None


def _linkedin(target_id: str, url: str) -> str | None:
    # A comment's URN holds its post's URN too, so it is looked for first.
    text = f"{target_id} {unquote(url)}"
    if "urn:li:comment:" in text:
        return "comment"
    return "post" if re.search(r"urn:li:(?:share|ugcPost|activity|post):", text) or "/posts/" in url else None


def _tiktok(_target_id: str, url: str) -> str | None:
    return "post" if "video" in _parts(url)[1] else None


def _github(_target_id: str, url: str) -> str | None:
    _host, path, _query, fragment = _parts(url)
    if fragment.startswith(("issuecomment-", "discussioncomment-", "discussion_r", "pullrequestreview-")):
        return "comment"
    return "post" if len(path) >= 4 and path[2] in ("issues", "pull", "discussions") else None


_READERS = {"reddit": _reddit, "youtube": _youtube, "facebook": _facebook, "instagram": _instagram,
            "linkedin": _linkedin, "tiktok": _tiktok, "github": _github}


def target_type(draft: dict) -> str | None:
    """What a reply answers, as the writer said or as its platform's ID or link shows; ``None`` when neither does."""
    target = draft.get("target")
    if draft.get("kind") != "reply" or not isinstance(target, dict):
        return None
    if target.get("type") in TYPES:
        return target["type"]
    platform = draft.get("platform")
    if platform in _POSTS:
        return "post"
    if platform in _CHATS:
        return "message"
    if platform in _REVIEWS:
        return "review"
    read = _READERS.get(platform) if isinstance(platform, str) else None
    return read(str(target.get("id", "")), str(target.get("url", ""))) if read else None
