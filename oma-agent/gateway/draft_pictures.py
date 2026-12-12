"""Pictures of drafts that wait for approval, sent after a chat reply that links one.

When the agent's reply links ``/approvals/<campaign>/<publication>`` on a chat whose adapter sets
``sends_draft_pictures``, the draft's picture follows the reply, so the person can review it where they
read: the draft's first image, or an HTML email drawn at phone width and cut into phone-screen pages.
A chat gets each revision's picture once. The Console shows drafts itself and gets none.
"""

from __future__ import annotations

import asyncio
import json
import logging
import math
import os
import re
import secrets
import shutil
import subprocess
import tempfile
import time
from pathlib import Path
from typing import Any
from urllib.parse import unquote

from hermes_cli.oma_workspace.paths import managed_path
from utils import atomic_json_write

logger = logging.getLogger(__name__)

# For the chat prompt of platforms that send the pictures (PlatformEntry.draft_pictures).
PROMPT_NOTE = (
    "Link each draft that waits for approval to its approval page: its picture then follows your message on its "
    "own, so don't attach one."
)
MAX_DRAFTS = 2  # pictures after one reply
MAX_PAGES = 8
PHONE_WIDTH = 390  # CSS px an email is laid out at, as on a phone
PHONE_HEIGHT = 844  # CSS px of one phone screen: one page
WINDOW_WIDTH = 500  # headless Chromium's narrowest window: the email is zoomed to fill it
PICTURE_WIDTH = 780  # pixels: a phone screen at 2x
_RENDER_TIMEOUT = 60
_KEEP_PICTURES = 7 * 86400
_KEEP_RECORDS = 30 * 86400

_LINK = re.compile(r"/approvals/([^/\s?#()<>\[\]\"'`*]+)/([^/\s?#()<>\[\]\"'`*]+)")
_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}")
_HTML_OPEN = re.compile(r"\s*(?:<!--|<!doctype|<(?:html|head|body|table|div|center|p|h[1-6]|style)\b)", re.IGNORECASE)
_HTML_CLOSE = re.compile(r"</(?:table|div|p|td|body|html|center|h[1-6])>", re.IGNORECASE)
_REFRESH = re.compile(r"<meta\b[^>]*http-equiv\s*=\s*[\"']?refresh[^>]*>", re.IGNORECASE)
_CHROMIUM_FLAGS = (
    "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-background-networking",
    "--disable-sync", "--disable-component-update", "--hide-scrollbars", "--mute-audio", "--disable-gpu",
    "--virtual-time-budget=10000",
)
# Zooms the phone-width email to fill the window, or shrinks a wider one to fit, as mail apps do.
_FIT = ("addEventListener('load',()=>{let right=" + str(PHONE_WIDTH) + ";"
        "for(const e of document.body.querySelectorAll('*'))right=Math.max(right,e.getBoundingClientRect().right);"
        "document.documentElement.style.zoom=String(innerWidth/Math.ceil(right))})")
_in_flight: set[str] = set()


def linked(text: str) -> list[tuple[str, str]]:
    """The drafts *text* links to, as (campaign, publication), in order: at most MAX_DRAFTS."""
    found: list[tuple[str, str]] = []
    for campaign, publication in _LINK.findall(text or ""):
        pair = (unquote(campaign), unquote(publication).rstrip(".,;:!"))  # a link that ends a sentence
        if all(_ID.fullmatch(part) for part in pair) and pair not in found:
            found.append(pair)
    return found[:MAX_DRAFTS]


def is_html_email(text: str) -> bool:
    """Markup that opens and closes like an email body: ``isHtmlEmail`` in oma-console/lib/email-html.ts."""
    return bool(_HTML_OPEN.match(text) and _HTML_CLOSE.search(text))


async def send_after_reply(adapter: Any, chat_id: str, text: str, metadata: dict | None = None) -> None:
    """Send *chat_id* the picture of each draft *text* links to, once per revision. Never raises."""
    try:
        from hermes_constants import get_routing_process_hermes_home

        home = get_routing_process_hermes_home()
        for campaign_id, publication_id in linked(text):
            await _send_one(adapter, home, str(chat_id), campaign_id, publication_id, metadata)
    except Exception:
        logger.warning("[%s] Could not send a draft's picture to %s", getattr(adapter, "name", "?"), chat_id,
                       exc_info=True)


async def _send_one(adapter: Any, home: Path, chat_id: str, campaign_id: str, publication_id: str,
                    metadata: dict | None) -> None:
    review = await asyncio.to_thread(_review, home, campaign_id, publication_id)
    if review is None:
        return
    platform = getattr(adapter.platform, "value", adapter.platform)
    key = ":".join((str(platform), chat_id, campaign_id, publication_id, str(review["revision"])))
    if key in _in_flight:
        return
    _in_flight.add(key)
    try:
        if await asyncio.to_thread(_was_sent, home, key):
            return
        images = await asyncio.to_thread(_images, home, campaign_id, publication_id, review)
        if not images:
            return
        result = await adapter.send_multiple_images(chat_id, images, metadata=metadata)
        if getattr(result, "success", False):
            await asyncio.to_thread(_remember, home, key)
    finally:
        _in_flight.discard(key)


def _review(home: Path, campaign_id: str, publication_id: str) -> dict | None:
    from hermes_cli.oma_campaigns.publications import review_pending_publication

    try:
        review = review_pending_publication(home, campaign_id, publication_id)
    except Exception:  # unknown, no longer waiting for approval, or unreadable: nothing to show
        logger.debug("No draft to picture at %s/%s", campaign_id, publication_id, exc_info=True)
        return None
    return review if isinstance(review.get("content"), dict) else None


def _images(home: Path, campaign_id: str, publication_id: str, review: dict) -> list[tuple[str, str]]:
    """``(url, caption)`` for the draft's picture: its first web image, else its email's pages."""
    content = review["content"]
    title = content.get("title")
    caption = f"👀 {' '.join(title.split())[:200]}" if isinstance(title, str) and title.strip() else ""
    media = [item for item in content.get("media") or [] if isinstance(item, dict)]
    url = next((item["url"] for item in media if item.get("kind") == "image" and _web_image(item.get("url"))), "")
    if url:
        return [(url, caption)]
    text = content.get("text")
    if not isinstance(text, str) or not is_html_email(text):
        return []
    folder = managed_path(home, "cache", "draft-pictures", campaign_id, f"{publication_id}-r{review['revision']}")
    return [(page.as_uri(), caption if index == 0 else "") for index, page in enumerate(render_email(text, folder))]


def _web_image(url: object) -> bool:
    return isinstance(url, str) and url.startswith("https://") and len(url) <= 2048 and not any(
        ch.isspace() for ch in url)


def render_email(html: str, folder: Path) -> list[Path]:
    """Draw *html* as a phone shows it, cut into phone-screen pages kept in *folder*: [] when it can't be drawn."""
    if pages := sorted(folder.glob("page-*.png")):
        return pages
    executable = _chromium()
    if executable is None:
        logger.info("No Chromium to draw a draft's picture with.")
        return []
    folder.parent.mkdir(parents=True, exist_ok=True)
    _prune(folder.parent.parent)
    with tempfile.TemporaryDirectory(prefix="oma-draft-picture-") as tmp:
        work = Path(tmp)
        email, shot = work / "email.html", work / "shot.png"
        email.write_text(_document(html, secrets.token_hex(12)), encoding="utf-8")
        subprocess.run(_chromium_argv(executable, work, shot, email), cwd=work, stdin=subprocess.DEVNULL,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=_RENDER_TIMEOUT, check=False)
        if not shot.is_file():
            logger.warning("Chromium drew no picture of the email.")
            return []
        staged = Path(tempfile.mkdtemp(prefix=".partial-", dir=folder.parent))
        try:
            if cut_pages(shot, staged):
                os.replace(staged, folder)
        except OSError:
            if not folder.is_dir():  # another reply drew the same revision first
                raise
        finally:
            shutil.rmtree(staged, ignore_errors=True)
    return sorted(folder.glob("page-*.png"))


def _document(html: str, nonce: str) -> str:
    """The Console's email frame (emailDocument in oma-console/lib/email-html.ts) at phone width, plus the one
    script of ours that fits it to the window. The email's own scripts stay blocked."""
    return ("<!doctype html><html><head><meta charset=\"utf-8\">"
            "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src https: data:; "
            f"style-src 'unsafe-inline' https:; font-src https: data:; script-src 'nonce-{nonce}'\">"
            "<meta name=\"referrer\" content=\"no-referrer\">"
            f"<style>html,body{{margin:0;background:#fff}}#oma-phone{{width:{PHONE_WIDTH}px}}</style>"
            f"<script nonce=\"{nonce}\">{_FIT}</script></head>"
            f"<body><div id=\"oma-phone\">{_REFRESH.sub('', html)}</div></body></html>")


def _chromium() -> str | None:
    from hermes_cli.browser_runtime import chromium_executable

    try:
        executable = chromium_executable()
    except Exception:
        logger.debug("Chromium lookup failed.", exc_info=True)
        return None
    if executable and not os.path.isfile(executable):
        executable = shutil.which(executable)  # a bare command name in browser.executable_path
    return executable or None


def _chromium_argv(executable: str, work: Path, shot: Path, email: Path) -> list[str]:
    from tools.browser_launcher import CHROMIUM_SANDBOX_BYPASS_ARGS, needs_chromium_sandbox_bypass

    height = math.ceil(MAX_PAGES * PHONE_HEIGHT * WINDOW_WIDTH / PHONE_WIDTH)
    argv = [executable, "--headless=new", f"--user-data-dir={work / 'profile'}", *_CHROMIUM_FLAGS,
            f"--window-size={WINDOW_WIDTH},{height}", f"--force-device-scale-factor={PICTURE_WIDTH / WINDOW_WIDTH:g}",
            f"--screenshot={shot}", email.as_uri()]
    if needs_chromium_sandbox_bypass():
        argv[1:1] = CHROMIUM_SANDBOX_BYPASS_ARGS
    return argv


def cut_pages(shot: Path, folder: Path) -> int:
    """Cut the screenshot into phone-screen pages in *folder*, without its empty end and without cutting a line
    of text in two. Returns how many pages it wrote."""
    from PIL import Image, ImageChops

    with Image.open(shot) as raw:
        image = raw.convert("RGB")
    width, height = image.size
    background = Image.new("RGB", image.size, image.getpixel((0, height - 1)))
    box = ImageChops.difference(image, background).convert("L").point(lambda v: 255 if v > 8 else 0).getbbox()
    if box is None:
        return 0
    scale = width / PHONE_WIDTH
    bottom = min(height, box[3] + round(24 * scale))
    page = round(PHONE_HEIGHT * scale)
    top = count = 0
    while top < bottom and count < MAX_PAGES:
        end = top + page
        if bottom - end < page // 4:  # what would be left is a sliver: keep it on this page
            end = bottom
        else:
            end = _blank_row_above(image, end, end - page // 4)
        count += 1
        image.crop((0, top, width, end)).save(folder / f"page-{count}.png", optimize=True)
        top = end
    return count


def _blank_row_above(image: Any, y: int, floor: int) -> int:
    """The lowest row in (floor, y] inside a blank band (the same as the rows on both sides), else *y*."""
    width = image.width
    stride = width * 3
    band = image.crop((0, floor, width, y + 2)).tobytes()
    rows = [band[index * stride:(index + 1) * stride] for index in range(y + 2 - floor)]
    for index in range(y - floor, 0, -1):
        if rows[index - 1] == rows[index] == rows[index + 1]:
            return floor + index
    return y


def _prune(root: Path) -> None:
    cutoff = time.time() - _KEEP_PICTURES
    for folder in root.glob("*/*"):
        try:
            if folder.is_dir() and not folder.is_symlink() and folder.stat().st_mtime < cutoff:
                shutil.rmtree(folder)
        except OSError:
            continue


def _record_path(home: Path) -> Path:
    return managed_path(home, "oma", "draft-pictures-sent.json")


def _records(home: Path) -> dict[str, float]:
    try:
        data = json.loads(_record_path(home).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    if not isinstance(data, dict):
        return {}
    return {key: at for key, at in data.items() if isinstance(key, str) and isinstance(at, (int, float))}


def _was_sent(home: Path, key: str) -> bool:
    return key in _records(home)


def _remember(home: Path, key: str) -> None:
    now = time.time()
    records = {name: at for name, at in _records(home).items() if at >= now - _KEEP_RECORDS}
    records[key] = now
    path = _record_path(home)
    path.parent.mkdir(parents=True, exist_ok=True)
    atomic_json_write(path, records, mode=0o600)
