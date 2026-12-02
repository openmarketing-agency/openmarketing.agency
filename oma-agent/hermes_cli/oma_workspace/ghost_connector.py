"""Ghost Admin API transport for Workspace-owned publication delivery."""

from base64 import urlsafe_b64encode
from hashlib import sha256
from hmac import digest
import json
import re
from time import monotonic, time
from urllib.parse import urlsplit

import httpx

from .integration_bindings import site_url, valid_ghost_admin_key

_POST_ID = re.compile(r"[a-f0-9]{24}")
# Ghost returns Lexical metadata for each paragraph in addition to the article text.
_MAX_RESPONSE = 4 * 1024 * 1024


def http_url(url: object) -> bool:
    if not isinstance(url, str) or not 0 < len(url) <= 2048 or any(c.isspace() or c == "\\" for c in url):
        return False
    try:
        parts = urlsplit(url)
        return (parts.scheme in {"http", "https"} and bool(parts.hostname) and parts.username is None
                and parts.password is None and parts.port != 0)
    except ValueError:
        return False


class GhostError(ValueError):
    """A diagnostic safe to show without upstream credentials or response content."""


class GhostCredentialRejected(GhostError):
    """Ghost rejected the dedicated integration key."""


def _token(admin_key: str) -> str:
    key_id, secret = admin_key.split(":")
    now = int(time())

    def encode(value: dict) -> bytes:
        return urlsafe_b64encode(json.dumps(value, separators=(",", ":")).encode()).rstrip(b"=")

    message = encode({"alg": "HS256", "typ": "JWT", "kid": key_id}) + b"." + encode(
        {"iat": now, "exp": now + 300, "aud": "/admin/"}
    )
    signature = urlsafe_b64encode(digest(bytes.fromhex(secret), message, sha256)).rstrip(b"=")
    return (message + b"." + signature).decode("ascii")


def _lexical(body: str) -> dict:
    paragraphs = []
    for line in body.split("\n"):
        children = [{"type": "extended-text", "version": 1, "text": line, "format": 0,
                     "detail": 0, "mode": "normal", "style": ""}] if line else []
        paragraphs.append({"type": "paragraph", "version": 1, "children": children,
                           "direction": None, "format": "", "indent": 0})
    return {"root": {"type": "root", "version": 1, "children": paragraphs,
                     "direction": None, "format": "", "indent": 0}}


class GhostPosts:
    def __init__(self, url: str, admin_api_key: str):
        if not site_url(url) or not valid_ghost_admin_key(admin_api_key):
            raise GhostError("Ghost requires a verified site URL and a dedicated Admin API key.")
        parsed = urlsplit(url)
        self._routing_headers = {}
        if parsed.scheme == "http":
            self._routing_headers["Host"] = parsed.netloc
            parsed = parsed._replace(netloc=f"127.0.0.1:{parsed.port or 80}")
        self._posts = parsed.geturl().rstrip("/") + "/ghost/api/admin/posts/"
        self._key = admin_api_key
        self._http = httpx.Client(timeout=5, trust_env=False, follow_redirects=False)
        self._verified_draft = None

    def __enter__(self):
        return self

    def __exit__(self, *_exc):
        self._http.close()

    def _request(self, method: str, post_id: str | None = None, *, post: dict | None = None,
                 params: dict | None = None) -> list:
        if post_id is not None and not _POST_ID.fullmatch(post_id):
            raise GhostError("Ghost did not return a usable post ID.")
        url = self._posts + (f"{post_id}/" if post_id is not None else "")
        headers = {**self._routing_headers, "Authorization": "Ghost " + _token(self._key),
                   "Accept-Version": "v6.0", "Accept-Encoding": "identity"}
        deadline = monotonic() + 10
        try:
            with self._http.stream(method, url, headers=headers, params=params,
                                   json={"posts": [post]} if post is not None else None) as response:
                if response.status_code in (401, 403):
                    raise GhostCredentialRejected("Ghost rejected the managed publishing credential.")
                if response.status_code != (201 if method == "POST" else 200):
                    raise ValueError
                if response.headers.get("Content-Encoding", "identity") != "identity":
                    raise ValueError
                payload = bytearray()
                for chunk in response.iter_raw():
                    payload.extend(chunk)
                    if len(payload) > _MAX_RESPONSE or monotonic() > deadline:
                        raise ValueError
            data = json.loads(payload)
            if not isinstance(data, dict) or not isinstance(data.get("posts"), list):
                raise ValueError
            return data["posts"]
        except GhostCredentialRejected:
            raise
        except (httpx.HTTPError, ValueError, RecursionError):
            raise GhostError("Ghost did not return a verifiable response.") from None

    def probe(self) -> None:
        self._request("GET", params={"limit": 1, "fields": "id"})

    def _one(self, method: str, post_id: str | None = None, *, post: dict | None = None) -> dict:
        posts = self._request(method, post_id, post=post)
        if len(posts) != 1 or not isinstance(posts[0], dict):
            raise GhostError("Ghost did not return a verifiable post.")
        return posts[0]

    def create_draft(self, title: str, body: str) -> str:
        post = self._one("POST", post={"title": title, "lexical": json.dumps(_lexical(body)), "status": "draft"})
        post_id = post.get("id")
        if not isinstance(post_id, str) or not _POST_ID.fullmatch(post_id) or post.get("status") != "draft":
            raise GhostError("Ghost did not return a usable draft ID.")
        return post_id

    def publish(self, post_id: str) -> None:
        if not self._verified_draft or self._verified_draft[0] != post_id:
            raise GhostError("The Ghost draft needs to be verified before publishing.")
        _, updated_at = self._verified_draft
        self._verified_draft = None
        self._one("PUT", post_id, post={"status": "published", "updated_at": updated_at})

    def read(self, post_id: str, title: str, body: str) -> tuple[str, str | None]:
        self._verified_draft = None
        post = self._one("GET", post_id)
        try:
            lexical = json.loads(post["lexical"])
        except (KeyError, TypeError, ValueError, RecursionError):
            raise GhostError("Ghost readback did not match the approved post.") from None
        if post.get("id") != post_id or post.get("title") != title or lexical != _lexical(body):
            raise GhostError("Ghost readback did not match the approved post.")
        status, link, updated_at = post.get("status"), post.get("url"), post.get("updated_at")
        if status == "draft" and isinstance(updated_at, str) and updated_at:
            self._verified_draft = (post_id, updated_at)
            return "draft", None
        if status == "published" and http_url(link):
            return "publish", link
        raise GhostError("Ghost did not return the expected status and permalink.")
