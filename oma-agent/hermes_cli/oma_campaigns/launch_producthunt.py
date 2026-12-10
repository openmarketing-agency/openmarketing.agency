"""Launch approved products on Product Hunt through its MCP server.

OMA reaches Product Hunt's MCP (mcp.producthunt.com/mcp) directly with the OAuth sign-in saved by
``hermes mcp add product-hunt --url https://mcp.producthunt.com/mcp --auth oauth``, or through the
Product Hunt MCP toolkit on the Workspace's Composio router. It starts a private draft from the
approved copy, stages the images, reads Product Hunt's own assessment, previews the submission and
submits it only when the preview matches the approved draft: the person's approval in OMA is the
confirmation Product Hunt asks for. Launches are free; OMA never buys ads or asks for upvotes.
"""

from datetime import UTC, date, datetime, timedelta
from hashlib import sha256
import json
from pathlib import Path
import re
import time
from urllib.parse import urlsplit

from tools.mcp_approved_http import approved_https_url

from .directory_provider import DirectoryProviderError, _call_router

SERVER = "product-hunt"
MCP_URL = "https://mcp.producthunt.com/mcp"
_SLUG = "PRODUCT_HUNT_MCP_"
_MULTI = "COMPOSIO_MULTI_EXECUTE_TOOL"
_MAX_BODY = 4 * 1024 * 1024
_FIELDS = {"tagline", "description", "first_comment", "pricing", "topics", "thumbnail_url", "gallery_urls",
           "launch_date", "additional_links", "maker", "twitter_handle", "video_url"}
_REQUIRED = {"tagline", "description", "pricing", "topics", "thumbnail_url"}
_PRICING = ("free", "free_options", "payment_required")
_LAUNCH_ID = re.compile(r"[A-Za-z0-9-]{1,64}\Z")
_PUBLIC = re.compile(r"https://www\.producthunt\.com/(?:posts/[a-z0-9-]+|products/[a-z0-9-]+(?:/launches/[a-z0-9-]+)?)/?\Z")
_CONNECT = ("Connect Product Hunt: add Product Hunt MCP in Campaign > Tools, or run `hermes mcp add product-hunt "
            "--url https://mcp.producthunt.com/mcp --auth oauth` in the Workspace profile.")
_ASSET_TRIES = 6
_DAY_SEARCH = 30


class ProductHuntError(DirectoryProviderError):
    """A structured Product Hunt tool error with its code."""

    def __init__(self, code: str, message: str, **flags):
        super().__init__(message, **flags)
        self.code = code


def _text(value: object, minimum: int, maximum: int) -> bool:
    return isinstance(value, str) and minimum <= len(value.strip()) and len(value) <= maximum


def _day(value: object) -> date | None:
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        return None
    try:
        return date.fromisoformat(value)
    except ValueError:
        return None


def _https(value: object) -> bool:
    return isinstance(value, str) and bool(approved_https_url(value, (value,)))


def _fields(pairs):
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("Duplicate launch fields.")
    return fields


def validate_details(description: str, url: str) -> dict:
    """Decode the approved Product Hunt fields; anything paid (ads, boosts) is not a field."""
    try:
        data = json.loads(description, object_pairs_hook=_fields)
    except (TypeError, ValueError, RecursionError):
        raise ValueError("Product Hunt needs the approved launch fields as JSON.") from None
    if not isinstance(data, dict) or not _REQUIRED <= data.keys() <= _FIELDS:
        raise ValueError("Product Hunt needs tagline, description, pricing, topics and thumbnail_url, with optional "
                         "first_comment, gallery_urls, launch_date, additional_links, maker, twitter_handle and video_url.")
    if not _text(data["tagline"], 1, 60) or "\n" in data["tagline"] or "\r" in data["tagline"]:
        raise ValueError("Product Hunt needs a one-line tagline of 1 to 60 characters.")
    if not _text(data["description"], 1, 500):
        raise ValueError("Product Hunt needs a description of 1 to 500 characters.")
    if "first_comment" in data and not _text(data["first_comment"], 1, 20_000):
        raise ValueError("Product Hunt's first comment is 1 to 20,000 characters.")
    if data["pricing"] not in _PRICING:
        raise ValueError("Product Hunt pricing is free, free_options or payment_required.")
    topics = data["topics"]
    if (not isinstance(topics, list) or not 1 <= len(topics) <= 3 or len(set(topics)) != len(topics)
            or not all(_text(topic, 1, 120) for topic in topics)):
        raise ValueError("Product Hunt needs one to three topic names.")
    gallery = data.get("gallery_urls", [])
    links = data.get("additional_links", [])
    if (not _https(url) or not _https(data["thumbnail_url"])
            or not isinstance(gallery, list) or len(gallery) > 8 or not all(_https(item) for item in gallery)
            or not isinstance(links, list) or len(links) > 5 or not all(_https(item) for item in links)
            or ("video_url" in data and not _https(data["video_url"]))):
        raise ValueError("Product Hunt needs HTTPS URLs for the product, thumbnail, up to 8 gallery images and up to "
                         "5 extra links.")
    launch = data.get("launch_date", "next-open")
    if launch != "next-open" and _day(launch) is None:
        raise ValueError("Product Hunt's launch_date is next-open or a YYYY-MM-DD day in Pacific time.")
    if "maker" in data and type(data["maker"]) is not bool:
        raise ValueError("Product Hunt's maker is true or false.")
    if "twitter_handle" in data and not _text(data["twitter_handle"], 1, 100):
        raise ValueError("Product Hunt's twitter_handle is up to 100 characters.")
    return data


def _mapping(value):
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except (ValueError, RecursionError):
            return None
    return value if isinstance(value, dict) else None


def _result_payload(result) -> dict | None:
    """The tool's {status, data|error} payload from an MCP CallToolResult."""
    value = getattr(result, "structured_content", getattr(result, "structuredContent", None))
    if value is None:
        value = "".join(getattr(item, "text", "") for item in getattr(result, "content", []) or [])
    return _mapping(value)


def _composio_payload(result, slug: str) -> dict | None:
    """Find Product Hunt's own {status, ...} payload inside a Composio multi-execute result.

    Product Hunt reports refusals as structured errors, which Composio may also flag as failed; the
    payload is kept either way so its error code decides what OMA does next.
    """
    value = _result_payload(result)
    data = _mapping((value or {}).get("data", value))
    rows = (data or {}).get("results")
    if not isinstance(rows, list) or len(rows) != 1 or not isinstance(rows[0], dict):
        return None
    if rows[0].get("tool_slug", slug) != slug:
        return None
    response = _mapping(rows[0].get("response"))
    inner = _mapping((response or {}).get("data", response))
    for candidate in (inner, response):
        if not isinstance(candidate, dict):
            continue
        content = candidate.get("structuredContent", candidate.get("structured_content"))
        if content is None and isinstance(candidate.get("content"), list):
            content = "".join(item.get("text", "") for item in candidate["content"] if isinstance(item, dict))
        payload = _mapping(content) if content is not None else candidate
        if isinstance(payload, dict) and payload.get("status") in {"ok", "error"}:
            return payload
    return None


def _same_site(first: str, second: object) -> bool:
    if not isinstance(second, str):
        return False
    one, two = urlsplit(first), urlsplit(second)
    return ((one.hostname or "").lower().removeprefix("www.") == (two.hostname or "").lower().removeprefix("www.")
            and one.path.rstrip("/") == two.path.rstrip("/"))


def public_launch_url(data: dict) -> str | None:
    """The public launch page in a live launch's data; the editor link only when no public link is given."""
    found = []

    def walk(value, depth=0):
        if depth > 6:
            return
        if isinstance(value, str) and _PUBLIC.fullmatch(value):
            found.append(value.rstrip("/"))
        elif isinstance(value, dict):
            for item in value.values():
                walk(item, depth + 1)
        elif isinstance(value, list):
            for item in value[:50]:
                walk(item, depth + 1)

    walk({key: value for key, value in data.items() if key not in {"url", "editable_section_urls"}})
    if found:
        return min(found, key=lambda link: "/posts/" not in link)
    editor = data.get("url")
    if isinstance(editor, str) and editor.startswith("https://www.producthunt.com/"):
        return editor
    return None


class ProductHuntProvider:
    """Run fixed Product Hunt launch tools; tokens and tool output stay inside this adapter."""

    def __init__(self, home: Path, *, call=None, sleep=time.sleep, clock=time.time):
        self.home = Path(home)
        self._call_tool = call
        self._sleep = sleep
        self._clock = clock

    # Transport ---------------------------------------------------------------------------------

    def _direct_tokens(self) -> bool:
        try:
            from tools.mcp_oauth import HermesTokenStorage

            return HermesTokenStorage(SERVER, hermes_home=self.home).has_cached_tokens()
        except Exception:
            return False

    def _direct(self, tool: str, arguments: dict) -> dict | None:
        import anyio
        from mcp import ClientSession
        from mcp.client.streamable_http import streamable_http_client

        from agent.runtime_scope import bind_profile_scope
        from tools.mcp_oauth import suppress_interactive_oauth
        from tools.mcp_oauth_manager import get_manager
        from tools.mcp_tool import sdk_httpx
        from tools.mcp_tool_errors import _make_mcp_body_cap_transport

        httpx = sdk_httpx()

        async def request():
            auth = get_manager().get_or_build_provider(SERVER, MCP_URL, None)
            transport = _make_mcp_body_cap_transport(httpx, httpx.AsyncHTTPTransport(), _MAX_BODY)
            with anyio.fail_after(60):
                async with httpx.AsyncClient(auth=auth, timeout=30, follow_redirects=False, trust_env=False,
                                             headers={"Accept-Encoding": "identity"}, transport=transport) as client:
                    async with streamable_http_client(MCP_URL, http_client=client, max_sse_event_size=_MAX_BODY) as streams:
                        async with ClientSession(*streams[:2]) as session:
                            await session.initialize()
                            return await session.call_tool(tool, arguments)

        with bind_profile_scope(self.home, hydrate_secrets=False), suppress_interactive_oauth():
            try:
                return _result_payload(anyio.run(request))
            finally:
                # Rebuild from the saved tokens next time instead of reusing state from a finished event loop.
                get_manager().evict(SERVER)

    def _composio(self, tool: str, arguments: dict) -> dict | None:
        slug = _SLUG + tool.upper()
        result = _call_router(self.home, _MULTI, {
            "tools": [{"tool_slug": slug, "arguments": arguments}], "sync_response_to_workbench": False,
            "thought": "Run the approved product launch step.",
            "current_step": "PROCESSING_PRODUCT_LAUNCH", "current_step_metric": "1/1 tools",
        })
        return _composio_payload(result, slug)

    def _call(self, tool: str, arguments: dict, *, may_write: bool = False) -> dict:
        try:
            if self._call_tool is not None:
                payload = self._call_tool(tool, arguments)
            elif self._direct_tokens():
                payload = self._direct(tool, arguments)
            else:
                payload = self._composio(tool, arguments)
        except DirectoryProviderError as error:
            raise DirectoryProviderError(str(error), may_have_written=may_write) from None
        except Exception:
            # Transport errors can carry tokens or private launch text.
            raise DirectoryProviderError("Product Hunt did not answer. OMA tries again later.",
                                         may_have_written=may_write) from None
        if not isinstance(payload, dict) or payload.get("status") not in {"ok", "error"}:
            raise DirectoryProviderError("Product Hunt returned an unexpected result.", may_have_written=may_write)
        if payload["status"] == "error":
            error = payload.get("error") if isinstance(payload.get("error"), dict) else {}
            code = str(error.get("code") or "error")
            message = str(error.get("message") or "Product Hunt refused the launch step.")[:400]
            if code in {"unauthorized", "insufficient_scope"}:
                raise ProductHuntError(code, _CONNECT, needs_action=True, next_step="reconnect")
            raise ProductHuntError(code, f"Product Hunt: {message}",
                                   may_have_written=may_write and code not in {"invalid_input", "validation_failed"})
        data = payload.get("data")
        if not isinstance(data, dict):
            raise DirectoryProviderError("Product Hunt returned an unexpected result.", may_have_written=may_write)
        return data

    # Route interface ---------------------------------------------------------------------------

    def mailbox(self, address: str, account_id: str | None = None) -> None:
        """Product Hunt signs in with OAuth, not an inbox: confirm the connection instead."""
        try:
            account = self._call("get_my_account", {})
        except ProductHuntError:
            raise
        except DirectoryProviderError:
            raise DirectoryProviderError(_CONNECT, needs_action=True, next_step="reconnect") from None
        if "launches:write" not in (account.get("scopes") or ["launches:write"]):
            raise DirectoryProviderError("Reconnect Product Hunt with permission to write launches.",
                                         needs_action=True, next_step="reconnect")

    def _receipt(self, launch: dict) -> dict:
        launch_id = launch.get("launch_id")
        status = launch.get("status")
        values = launch.get("values") if isinstance(launch.get("values"), dict) else {}
        day = _day(values.get("launchDate"))
        receipt = {"submission_id": launch_id} if isinstance(launch_id, str) and _LAUNCH_ID.fullmatch(launch_id) else {}
        if day:
            receipt["launch_date"] = day.isoformat()
        if status == "live":
            link = public_launch_url(launch)
            return {"status": "live", **receipt, "listing_url": link} if link and receipt else {"status": "unknown"}
        if status in {"scheduled", "unscheduled"}:
            return {"status": "queued", **receipt}
        return {"status": "unknown", **receipt}

    def status(self, url, submission_id=None, *, email=None, name=None, description=None, launch_date=None,
               key=None, account_id=None) -> dict:
        if submission_id is not None:
            if not isinstance(submission_id, str) or not _LAUNCH_ID.fullmatch(submission_id):
                raise DirectoryProviderError("The Product Hunt launch identifier is invalid.", needs_action=True)
            return self._receipt(self._call("get_launch", {"launch_id": submission_id}))
        listing = self._call("list_my_launches", {"limit": 50})
        for item in listing.get("items") or []:
            if isinstance(item, dict) and _same_site(url, item.get("url")) and item.get("status") in {
                "scheduled", "live", "unscheduled",
            }:
                return {"status": "existing"}
        return {"status": "missing"}

    def _context(self, **arguments) -> dict:
        context = self._call("get_launch_context", arguments).get("context")
        if not isinstance(context, dict):
            raise DirectoryProviderError("Product Hunt returned no launch context.")
        return context

    def _launch_day(self, url: str, wanted: str, requirements: dict) -> str:
        window = requirements.get("launch_date") if isinstance(requirements.get("launch_date"), dict) else {}
        earliest, latest = _day(window.get("earliest")), _day(window.get("latest"))
        if wanted != "next-open":
            days = [_day(wanted)]
        else:
            start = earliest or datetime.fromtimestamp(self._clock(), UTC).date() + timedelta(days=1)
            days = [start + timedelta(days=offset) for offset in range(_DAY_SEARCH)]
        for day in days:
            if latest and day > latest:
                break
            check = self._context(url=url, launch_date=day.isoformat()).get("date")
            if isinstance(check, dict) and check.get("available") is True:
                return day.isoformat()
        if wanted == "next-open":
            raise DirectoryProviderError("Product Hunt has no open launch day in the next month for this account. "
                                         "OMA checks again later.")
        raise DirectoryProviderError(f"Product Hunt cannot launch this product on {wanted}. Revise the launch with "
                                     "next-open or another day.", needs_action=True, next_step="revise")

    def _topics(self, url: str, names: list[str]) -> list[str]:
        ids = []
        for name in names:
            rows = (self._context(url=url, topic=name).get("lookups") or {}).get("topics") or []
            rows = [row for row in rows if isinstance(row, dict) and isinstance(row.get("id"), str)]
            exact = [row for row in rows if str(row.get("name", "")).casefold() == name.casefold()]
            match = (exact or [row for row in rows if row.get("match") in {"name", "alias"}] or [None])[0]
            if match is None:
                found = [str(row["name"])[:60] for row in rows if isinstance(row.get("name"), str)][:6]
                near = f" Its closest topics are: {', '.join(found)}." if found else ""
                raise DirectoryProviderError(f"Product Hunt has no topic named {name!r}.{near} Revise the launch with "
                                             "Product Hunt topic names (get_launch_context with topic=..., not "
                                             "get_categories).", needs_action=True, next_step="revise")
            if match["id"] not in ids:
                ids.append(match["id"])
        return ids

    def _check_limits(self, name: str, data: dict, requirements: dict) -> None:
        limits = requirements.get("composer_limits") if isinstance(requirements.get("composer_limits"), dict) else {}
        checks = (("name", name, 1, limits.get("name_maximum")),
                  ("tagline", data["tagline"], 1, limits.get("tagline_maximum")),
                  ("description", data["description"], limits.get("description_minimum") or 1,
                   limits.get("description_maximum")))
        for field, value, low, high in checks:
            if (type(high) is int and len(value) > high) or (type(low) is int and len(value.strip()) < low):
                bounds = f"{low} to {high}" if type(high) is int else f"at least {low}"
                raise DirectoryProviderError(f"Product Hunt takes a {field} of {bounds} characters. Revise the "
                                             "launch.", needs_action=True, next_step="revise")
        allowed = requirements.get("allowed_pricing_types")
        if isinstance(allowed, list) and allowed and data["pricing"] not in allowed:
            raise DirectoryProviderError("Product Hunt does not offer that pricing option. Revise the launch.",
                                         needs_action=True, next_step="revise")

    def _asset(self, launch_id: str, kind: str, source: str, key: str) -> str:
        for attempt in range(_ASSET_TRIES):
            data = self._call("prepare_launch_asset", {"launch_id": launch_id, "kind": kind, "source_url": source,
                                                       "idempotency_key": key})
            asset = data.get("asset") if isinstance(data.get("asset"), dict) else {}
            if asset.get("status") == "ready" and isinstance(asset.get("id"), str):
                return asset["id"]
            if asset.get("status") == "failed":
                reason = str(asset.get("error") or "the image was refused")[:200]
                raise DirectoryProviderError(f"Product Hunt refused the {kind} image ({reason}). Revise the launch "
                                             "with another image.", needs_action=True, next_step="revise")
            if attempt + 1 < _ASSET_TRIES:
                self._sleep(5)
        raise DirectoryProviderError(f"Product Hunt is still processing the {kind} image. OMA tries again later.")

    def submit(self, url, email, name, description, *, key=None, account_id=None) -> dict:
        """Create the launch from the approved copy and submit it once its preview matches the approval."""
        if not isinstance(key, str) or not re.fullmatch(r"[0-9a-f]{32}", key):
            raise DirectoryProviderError("The launch has no publication key.", needs_action=True)
        try:
            data = validate_details(description, url)
        except ValueError as error:
            raise DirectoryProviderError(str(error), needs_action=True, next_step="revise") from None
        context = self._context(url=url)
        eligibility = context.get("eligibility") if isinstance(context.get("eligibility"), dict) else {}
        if eligibility.get("eligible") is False:
            reasons = "; ".join(str(item) for item in eligibility.get("blockers") or [])[:400]
            raise DirectoryProviderError("The connected Product Hunt account cannot launch yet"
                                         + (f": {reasons}." if reasons else ".")
                                         + " Product Hunt needs a personal account with a real name and photo, at "
                                           "least a week old.", needs_action=True, next_step="manual")
        if context.get("resolution") == "duplicate":
            return {"status": "existing"}
        requirements = context.get("requirements") if isinstance(context.get("requirements"), dict) else {}
        self._check_limits(name, data, requirements)
        launch_day = self._launch_day(url, data.get("launch_date", "next-open"), requirements)
        values = {"name": name, "tagline": data["tagline"], "description": data["description"],
                  "pricingType": data["pricing"], "launchDate": launch_day,
                  "topics": self._topics(url, data["topics"])}
        if data.get("first_comment"):
            values["commentBody"] = data["first_comment"]
        if data.get("additional_links"):
            values["additionalLinks"] = data["additional_links"]
        if data.get("twitter_handle"):
            values["productTwitterHandle"] = data["twitter_handle"]
        if data.get("video_url"):
            values["videoUrl"] = data["video_url"]
        if data.get("maker", True):
            account = self._call("get_my_account", {})
            if isinstance(account.get("id"), str) and re.fullmatch(r"[1-9][0-9]{0,18}", account["id"]):
                values["makerIds"] = [account["id"]]
        product = context.get("product") if isinstance(context.get("product"), dict) else None
        start = {"url": url, "idempotency_key": f"oma-{key}-start", "values": values}
        if product and isinstance(product.get("id"), str):
            # A link that already has a Product Hunt product can only launch under that product.
            start.update(product_choice="existing", product_id=product["id"])
        launch = self._call("start_launch", start)
        launch_id = launch.get("launch_id")
        if not isinstance(launch_id, str) or not _LAUNCH_ID.fullmatch(launch_id):
            raise DirectoryProviderError("Product Hunt did not return the launch.")
        if launch.get("status") != "draft":
            return self._receipt(launch)
        changes = {}
        if launch.get("created") is False:
            # start_launch resumed an earlier draft as it was; apply the approved copy to it.
            changes.update(values)
        changes["thumbnailAssetId"] = self._asset(launch_id, "thumbnail", data["thumbnail_url"], f"oma-{key}-thumbnail")
        gallery = [self._asset(launch_id, "gallery", source, f"oma-{key}-gallery-{index}")
                   for index, source in enumerate(data.get("gallery_urls", []))]
        if gallery:
            changes["galleryAssetIds"] = gallery
        current = self._call("get_launch", {"launch_id": launch_id})
        revision = str(current.get("revision") or "")
        digest = sha256(json.dumps(changes, sort_keys=True).encode()).hexdigest()[:16]
        updated = self._call("update_launch", {"launch_id": launch_id, "changes": changes, "expected_revision": revision,
                                               "idempotency_key": f"oma-{key}-update-{digest}"})
        if updated.get("outcome") not in {None, "applied"}:
            raise DirectoryProviderError("Product Hunt did not save the approved launch copy.")
        current = self._call("get_launch", {"launch_id": launch_id})
        assessment = current.get("assessment") if isinstance(current.get("assessment"), dict) else {}
        if assessment.get("submission") == "blocked":
            problems = [str(finding.get("message"))
                        for component in assessment.get("components") or [] if isinstance(component, dict)
                        for finding in component.get("findings") or []
                        if isinstance(finding, dict) and finding.get("impact") == "blocks_submission"]
            raise DirectoryProviderError("Product Hunt needs changes before this launch can be submitted: "
                                         + ("; ".join(problems)[:600] or "see the launch in Product Hunt") + ".",
                                         needs_action=True, next_step="revise")
        revision = str(current.get("revision") or "")
        preview = self._call("submit_launch", {"launch_id": launch_id, "preview": True,
                                               "idempotency_key": f"oma-{key}-preview-{revision}"})
        if preview.get("outcome") != "needs_confirmation" or not isinstance(preview.get("confirmation_token"), str):
            if preview.get("status") in {"scheduled", "live", "unscheduled"}:
                return self._receipt(preview)
            raise DirectoryProviderError("Product Hunt did not return a submission preview.")
        submission = (preview.get("preview") or {}).get("submit") or {}
        post = submission.get("post") if isinstance(submission.get("post"), dict) else {}
        scheduled = submission.get("launch") if isinstance(submission.get("launch"), dict) else {}
        if (post.get("name") != name or post.get("tagline") != data["tagline"]
                or not _same_site(url, post.get("url")) or scheduled.get("date") != launch_day):
            raise DirectoryProviderError("Product Hunt's submission preview differs from the approved launch. Check "
                                         "the draft on Product Hunt.", needs_action=True, next_step="manual")
        token = preview["confirmation_token"]
        submitted = self._call("submit_launch", {
            "launch_id": launch_id, "confirmation_token": token,
            "idempotency_key": f"oma-{key}-submit-{sha256(token.encode()).hexdigest()[:16]}",
        }, may_write=True)
        receipt = self._receipt(submitted)
        if receipt["status"] not in {"queued", "live"}:
            raise DirectoryProviderError("Product Hunt did not confirm the submission. Check the launch status.",
                                         may_have_written=True)
        receipt.setdefault("launch_date", launch_day)
        return receipt



def check_topics(home: Path, description: str, url: str, *, provider: "ProductHuntProvider | None" = None) -> None:
    """Resolve each topic the way launch day will, when the draft is saved, so its writer fixes a wrong one before
    anyone approves it. Only Product Hunt's own answer refuses a draft; when it can't be asked, launch day checks."""
    topics = validate_details(description, url)["topics"]
    try:
        (provider or ProductHuntProvider(home))._topics(url, topics)
    except DirectoryProviderError as error:
        if error.next_step == "revise":
            raise ValueError(str(error)) from None
