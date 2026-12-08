"""Onboarding activity lines expose page addresses, search terms, and saved file names, and nothing else."""

import json

from hermes_cli.oma_workspace.onboarding import _calls, _describe, _short_url


def lines(name, **arguments):
    return [text for _, text in _describe(name, arguments)]


def test_short_url_keeps_public_pages_and_drops_queries_private_hosts_and_endpoints():
    assert _short_url("https://www.example.com/pricing/?utm=1#plans") == "example.com/pricing"
    assert _short_url("https://user:pass@example.com/a") == "example.com/a"
    for value in ("http://localhost:3000/x", "http://192.168.1.4/", "http://10.0.0.1", "file:///etc/passwd",
                  "https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile", "https://reddit.com/user/x/about.json",
                  "https://example.com/wp-json/wp/v2/posts", None, "not a url"):
        assert _short_url(value) == ""
    assert _short_url("https://example.com/" + "a" * 80).endswith("…")


def test_tools_become_public_one_liners():
    assert lines("browser_navigate", url="https://shop.example/about") == ["Opened shop.example/about"]
    assert lines("web_extract", urls=["https://a.example/x", "http://127.0.0.1/"]) == ["Read a.example/x"]
    assert lines("web_search", query='"acme" site:linkedin.com OR site:x.com clogs') == ["Searched for “acme clogs”"]
    assert lines("write_file", path="/home/me/oma/brand/knowledge-base.md", content="secret") == ["Writing knowledge-base.md"]
    assert lines("write_file", path="/home/me/oma/brand/config.yaml") == ["Updating your brand profile"]
    assert lines("write_file", path="/home/me/.env") == []
    assert lines("vision_analyze", image_url="https://cdn.example/p.jpg") == ["Looking at an image"]
    assert lines("read_file", path="/etc/hosts") == []


def test_terminal_shows_only_the_public_pages_it_checked():
    command = ("cd /Users/me/scratch && TOKEN=abc curl -sL -H 'Authorization: Bearer abc' 'https://instagram.com/acme/' "
               "&& curl https://instagram.com/acme && curl http://localhost:8080/admin")
    assert lines("terminal", command=command) == ["Checked instagram.com/acme"]
    assert lines("terminal", command="python collect.py organic brand own") == []
    assert lines("terminal", command="hermes --run-module x collect organic /b own") == ["Collecting your recent posts"]
    assert lines("terminal", command="ls -la /Users/me") == []


def test_batched_calls_are_unpacked():
    raw = json.dumps([
        {"function": {"name": "tool_call", "arguments": json.dumps({"calls": [
            {"name": "browser_navigate", "arguments": {"url": "https://a.example/b"}},
            {"name": "web_search", "arguments": {"query": "acme"}},
        ]})}},
        {"function": {"name": "web_search", "arguments": "{not json"}},
        "garbage",
    ])
    assert [name for name, _ in _calls(raw)] == ["browser_navigate", "web_search", "web_search"]
    assert list(_calls("not json")) == []


JPEG = b"\xff\xd8\xff\xe0" + b"0" * 32


def socials(tmp_path):
    folder = tmp_path / "oma" / "brand" / "research" / "own" / "socials" / "instagram"
    folder.mkdir(parents=True)
    (folder / "index.yaml").write_text("""
posts:
- id: AAA111
  caption: "Comfort looks good.\\n\\nLong body %23clozva"
  url: https://www.instagram.com/p/AAA111/
  engagement: 2
  metrics: {likes: 2, comments: 0}
  media: [research/own/socials/instagram/AAA111/media-1.jpg]
- id: BBB222
  caption: "Sizing, without the fitting room."
  url: javascript:alert(1)
  engagement: 15
  winner: true
  metrics: {likes: 1, comments: 14}
  media: [research/own/socials/instagram/BBB222/media-1.mp4]
- id: ../escape
  caption: bad
""")
    for post in ("AAA111", "BBB222"):
        (folder / post).mkdir()
    (folder / "AAA111" / "media-1.jpg").write_bytes(JPEG)
    (folder / "BBB222" / "media-1.jpg").write_bytes(b"<html>not an image</html>")
    return folder


def test_posts_list_top_performers_first_with_safe_fields(tmp_path):
    from hermes_cli.oma_workspace.onboarding import onboarding_posts

    socials(tmp_path)
    posts = onboarding_posts(tmp_path)["posts"]
    assert [post["id"] for post in posts] == ["BBB222", "AAA111"]
    assert posts[0]["winner"] is True and posts[0]["comments"] == 14
    assert posts[0]["url"] == "" and posts[0]["media"] is None
    assert posts[1]["title"] == "Comfort looks good." and posts[1]["media"] == "media-1.jpg"
    assert onboarding_posts(tmp_path / "missing") == {"posts": []}


def test_post_media_serves_only_verified_images_inside_the_post_folder(tmp_path):
    import base64

    import pytest

    from hermes_cli.oma_workspace.errors import WorkspaceError
    from hermes_cli.oma_workspace.onboarding import onboarding_post_media

    folder = socials(tmp_path)
    image = onboarding_post_media(tmp_path, "instagram", "AAA111", "media-1.jpg")
    assert image["mediaType"] == "image/jpeg" and base64.b64decode(image["content"]) == JPEG
    (folder / "AAA111" / "media-2.jpg").symlink_to(folder / "AAA111" / "media-1.jpg")
    for args in (("instagram", "BBB222", "media-1.jpg"), ("instagram", "AAA111", "media-2.jpg"),
                 ("instagram", "..", "media-1.jpg"), ("instagram", "AAA111", "index.yaml"), ("tiktok", "AAA111", "media-1.jpg")):
        with pytest.raises(WorkspaceError) as error:
            onboarding_post_media(tmp_path, *args)
        assert error.value.status == 404


def test_search_preview_reads_the_foundation_record_with_safe_fields(tmp_path):
    from hermes_cli.oma_workspace.onboarding import onboarding_search

    assert onboarding_search(tmp_path) == {"foundation": None}
    folder = tmp_path / "oma" / "brand" / "research" / "search"
    folder.mkdir(parents=True)
    (folder / "foundation.yaml").write_text("""
as_of: 2026-12-08
maturity: new
properties:
  - {host: www.acme.example, role: storefront, search_console: verified}
  - {host: blog.acme.example, role: blog, search_console: sideways}
pages:
  groups:
    - {type: product, count: 11}
    - {type: mystery, count: null}
keywords:
  source: public_serp
  groups:
    - {name: Everyday clogs, intent: commercial, seeds: [a, b, c, d]}
    - {name: Sizing, intent: made_up, seeds: not-a-list}
    - {intent: informational}
search_competitors:
  - {domain: once.example, groups: [Sizing]}
  - {domain: twice.example, groups: [Sizing, Everyday clogs]}
gaps: [No Search Console property covers the blog., 7]
""")
    found = onboarding_search(tmp_path)["foundation"]
    assert found["asOf"] == "2026-12-08" and found["maturity"] == "new"
    assert found["hosts"] == [{"host": "www.acme.example", "searchConsole": "verified"},
                              {"host": "blog.acme.example", "searchConsole": ""}]
    assert found["pages"] == [{"type": "product", "count": 11}, {"type": "other", "count": None}]
    assert found["keywordSource"] == "public_serp"
    assert found["keywords"] == [{"name": "Everyday clogs", "intent": "commercial", "seeds": ["a", "b", "c"]},
                                 {"name": "Sizing", "intent": "", "seeds": []}]
    assert found["competitors"] == ["twice.example", "once.example"]
    assert found["gaps"] == ["No Search Console property covers the blog."]

    (folder / "foundation.yaml").write_text("- not a mapping\n")
    assert onboarding_search(tmp_path) == {"foundation": None}
