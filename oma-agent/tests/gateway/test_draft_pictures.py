"""Draft pictures: a reply that links a draft waiting for approval is followed by the draft's picture, once
per revision and chat, on chats that show photos."""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, call

import pytest
from PIL import Image, ImageDraw

import hermes_constants
from gateway import draft_pictures
from gateway.config import Platform, PlatformConfig
from gateway.platforms.base import BasePlatformAdapter, SendResult
from gateway.platforms.event import MessageEvent, MessageType, SessionSource

EMAIL = "<!-- issue -->\n<table><tr><td>Hello</td></tr></table>"
REPLY = "⏳ Needs you (1)\n• [Approve Pulse #8](https://console.example/approvals/newsletter/b65d)"


def test_links_name_the_drafts_to_picture():
    text = ("• [Approve #8](https://c.example/approvals/newsletter/b65d) and `/approvals/newsletter/b65d` again\n"
            "• See /approvals/social/p%2D7. Then /approvals/x/.. and /approvals/a/b")
    assert draft_pictures.linked(text) == [("newsletter", "b65d"), ("social", "p-7")]
    assert draft_pictures.linked("Open /approvals or /approvals/newsletter") == []


def test_html_email_is_told_apart_from_text():
    assert draft_pictures.is_html_email(EMAIL)
    assert not draft_pictures.is_html_email("Hello <b>there</b>, see <p>this</p>")
    assert not draft_pictures.is_html_email("<p>never closed")


def test_the_email_frame_blocks_the_emails_scripts_and_redirects():
    page = draft_pictures._document('<meta http-equiv="refresh" content="0;url=https://x">' + EMAIL, "n0nce")
    assert "script-src 'nonce-n0nce'" in page and '<script nonce="n0nce">' in page
    assert "refresh" not in page and '<div id="oma-phone">' + EMAIL + "</div>" in page


def _screenshot(path, lines, height=13503, width=780):
    """White page with *lines* 30 px text lines, 46 px apart from y=40, each row a different grey like text."""
    image = Image.new("RGB", (width, height), "white")
    draw = ImageDraw.Draw(image)
    for line in range(lines):
        for row in range(30):
            y = 40 + 46 * line + row
            draw.line((60, y, width - 60, y), fill=(row * 7, row * 7, row * 7))
    image.save(path)
    return 40 + 46 * (lines - 1) + 30  # the last line's end


def _in_gap(y):
    return (y - 40) % 46 >= 30


def test_pages_drop_the_empty_end_and_never_cut_a_line(tmp_path):
    end = _screenshot(tmp_path / "shot.png", lines=86)
    out = tmp_path / "pages"
    out.mkdir()
    assert draft_pictures.cut_pages(tmp_path / "shot.png", out) == 3
    heights = [Image.open(out / f"page-{n}.png").height for n in (1, 2, 3)]
    assert sum(heights) == end + 48  # the content, then 24 CSS px of margin; no empty end
    page = 844 * 2
    assert all(page - page // 4 <= height <= page for height in heights[:2])
    assert _in_gap(heights[0]) and _in_gap(heights[0] + heights[1])


def test_a_short_rest_stays_on_the_last_page_and_pages_stop_at_the_limit(tmp_path):
    end = _screenshot(tmp_path / "short.png", lines=37)  # just past one phone screen
    (tmp_path / "a").mkdir()
    assert draft_pictures.cut_pages(tmp_path / "short.png", tmp_path / "a") == 1
    assert Image.open(tmp_path / "a" / "page-1.png").height == end + 48

    _screenshot(tmp_path / "long.png", lines=300)
    (tmp_path / "b").mkdir()
    assert draft_pictures.cut_pages(tmp_path / "long.png", tmp_path / "b") == draft_pictures.MAX_PAGES


@pytest.fixture
def drafts(monkeypatch, tmp_path):
    state = SimpleNamespace(review={"revision": 1, "content": {"title": " Pulse\n #8 ", "text": EMAIL}})
    monkeypatch.setattr(hermes_constants, "get_routing_process_hermes_home", lambda: tmp_path)
    monkeypatch.setattr(draft_pictures, "_review", lambda home, campaign, publication: state.review)
    state.pages = [tmp_path / "page-1.png", tmp_path / "page-2.png"]
    monkeypatch.setattr(draft_pictures, "render_email", lambda html, folder: state.pages)
    state.adapter = SimpleNamespace(platform=Platform.TELEGRAM, name="Telegram",
                                    send_multiple_images=AsyncMock(return_value=SendResult(success=True)))
    return state


@pytest.mark.asyncio
async def test_a_chat_gets_each_revisions_picture_once(drafts):
    send = drafts.adapter.send_multiple_images
    await draft_pictures.send_after_reply(drafts.adapter, "42", REPLY, {"thread_id": "7"})
    pages = [(drafts.pages[0].as_uri(), "👀 Pulse #8"), (drafts.pages[1].as_uri(), "")]
    assert send.await_args_list == [call("42", pages, metadata={"thread_id": "7"})]

    await draft_pictures.send_after_reply(drafts.adapter, "42", REPLY)  # seen
    await draft_pictures.send_after_reply(drafts.adapter, "99", REPLY)  # another chat
    drafts.review = {**drafts.review, "revision": 2}  # a new revision
    await draft_pictures.send_after_reply(drafts.adapter, "42", REPLY)
    assert [args.args[0] for args in send.await_args_list] == ["42", "99", "42"]

    send.return_value = SendResult(success=False, error="flood")  # a picture that did not land is tried again
    drafts.review = {**drafts.review, "revision": 3}
    await draft_pictures.send_after_reply(drafts.adapter, "42", REPLY)
    await draft_pictures.send_after_reply(drafts.adapter, "42", REPLY)
    assert send.await_count == 5


@pytest.mark.asyncio
async def test_a_draft_with_a_web_image_sends_that_image(drafts):
    drafts.review = {"revision": 1, "content": {"title": "Launch", "text": EMAIL, "media": [
        {"kind": "video", "url": "https://cdn.example/v.mp4"}, {"kind": "image", "url": "http://cdn.example/a.png"},
        {"kind": "image", "url": "https://cdn.example/b.png"}]}}
    await draft_pictures.send_after_reply(drafts.adapter, "42", REPLY)
    assert drafts.adapter.send_multiple_images.await_args.args[1] == [("https://cdn.example/b.png", "👀 Launch")]


@pytest.mark.asyncio
@pytest.mark.parametrize("review", [None, {"revision": 1, "content": {"title": "Post", "text": "Plain words"}}])
async def test_nothing_to_show_sends_nothing(drafts, review):
    drafts.review = review
    drafts.pages = []
    await draft_pictures.send_after_reply(drafts.adapter, "42", REPLY)
    drafts.adapter.send_multiple_images.assert_not_awaited()


class _Adapter(BasePlatformAdapter):
    def __init__(self):
        super().__init__(PlatformConfig(enabled=True, token="***"), Platform.TELEGRAM)

    async def connect(self, *, is_reconnect: bool = False) -> bool:
        return True

    async def disconnect(self) -> None:
        return None

    async def send(self, chat_id, content, reply_to=None, metadata=None) -> SendResult:
        return SendResult(success=True, message_id="m1")

    async def get_chat_info(self, chat_id):
        return {"name": "c", "type": "dm"}


@pytest.mark.asyncio
@pytest.mark.parametrize(("shows", "text", "landed", "sent"), [
    (True, REPLY, True, True), (False, REPLY, True, False), (True, "No links here", True, False),
    (True, REPLY, False, False)])
async def test_the_picture_follows_a_reply_that_landed(monkeypatch, shows, text, landed, sent):
    adapter = _Adapter()
    adapter.sends_draft_pictures = shows
    result = SendResult(success=landed, message_id="m1" if landed else None)
    monkeypatch.setattr(adapter, "send_final_ledgered", AsyncMock(return_value=(result, adapter)))
    pictures = AsyncMock()
    monkeypatch.setattr(draft_pictures, "send_after_reply", pictures)
    source = SessionSource(platform=Platform.TELEGRAM, chat_id="42", chat_type="dm")
    event = MessageEvent(text="hi", message_type=MessageType.TEXT, source=source, message_id="1")
    await adapter._send_final_text(event, "k", text, {"thread_id": "7"}, False, 0, lambda _result: None)
    await asyncio.gather(*adapter._background_tasks)
    assert pictures.await_args_list == ([call(adapter, "42", text, {"thread_id": "7"})] if sent else [])
