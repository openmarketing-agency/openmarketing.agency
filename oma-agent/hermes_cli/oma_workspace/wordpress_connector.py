"""Narrow WordPress REST transport; called only by the trusted workspace worker."""

import json

from time import monotonic
from urllib.parse import urlsplit

import httpx

from hermes_cli.oma_workspace.integration_bindings import site_url, wordpress_request_target

_MAX_RESPONSE = 512 * 1024


class WordPressError(ValueError):
    """Safe diagnostics only; never include a request, response, or credential."""


def http_url(url: object) -> bool:
    if not isinstance(url, str) or not 0 < len(url) <= 2048 or any(c.isspace() or c == "\\" for c in url):
        return False
    try:
        parts = urlsplit(url)
        return (parts.scheme in {"http", "https"} and bool(parts.hostname) and parts.username is None
                and parts.password is None and parts.port != 0)
    except ValueError:
        return False


class WordPressPosts:
    def __init__(self, url: str, username: str, application_password: str):
        if not site_url(url):
            raise WordPressError("The managed WordPress site must use HTTPS or a pinned loopback route.")
        self._site_url = url
        self._auth = (username, application_password)
        self._http = httpx.Client(timeout=5, trust_env=False, follow_redirects=False)

    def __enter__(self):
        return self

    def __exit__(self, *_exc):
        self._http.close()

    def _request(self, method: str, post_id: int | None = None, data: dict | None = None) -> dict:
        route = "/wp/v2/posts" + (f"/{post_id}" if post_id is not None else "")
        expect = 201 if post_id is None else 200
        deadline = monotonic() + 10
        try:
            url, query, headers = wordpress_request_target(self._site_url, route)
            with self._http.stream(method, url, auth=self._auth, json=data,
                                   headers={**headers, "Accept-Encoding": "identity"},
                                   params={**query, "context": "edit", "_fields": "id,status,title,content,link"}) as response:
                if response.status_code != expect or response.headers.get("Content-Encoding", "identity") != "identity":
                    raise ValueError
                payload = bytearray()
                for chunk in response.iter_raw():
                    payload.extend(chunk)
                    if len(payload) > _MAX_RESPONSE or monotonic() > deadline:
                        raise ValueError
            decoded = json.loads(payload)
            if not isinstance(decoded, dict):
                raise ValueError
            return decoded
        except (httpx.HTTPError, ValueError, RecursionError):
            raise WordPressError("WordPress did not return a verifiable response.") from None

    def create_draft(self, title: str, body: str) -> int:
        created = self._request("POST", data={"title": title, "content": body, "status": "draft"})
        post_id = created.get("id")
        if type(post_id) is not int or not 0 < post_id < 2**53:
            raise WordPressError("WordPress did not return a usable draft ID.")
        return post_id

    def publish(self, post_id: int) -> None:
        self._request("POST", post_id, {"status": "publish"})

    def read(self, post_id: int, title: str, body: str) -> tuple[str, str | None]:
        post = self._request("GET", post_id)
        if (type(post.get("id")) is not int or post["id"] != post_id
                or any(not isinstance(post.get(key), dict) or post[key].get("raw") != expected
                       for key, expected in (("title", title), ("content", body)))):
            raise WordPressError("WordPress readback did not match the approved post.")
        status, link = post.get("status"), post.get("link")
        if status == "draft":
            return "draft", None
        if status == "publish" and http_url(link):
            return "publish", link
        raise WordPressError("WordPress did not return the expected status and permalink.")
