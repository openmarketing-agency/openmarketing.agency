#!/usr/bin/env python3
"""Validate the OMA search foundation under <home>/oma/brand.

Usage: python3 validate_search.py <path-to-oma/brand>

Checks research/search/foundation.yaml against references/search-foundation.md: the date and maturity,
every host's role and property coverage, page groups, at least three keyword groups, search competitors,
measured and unmeasured baselines, every eligibility key, and that research/search.md exists. Exits 1 on
any error; warnings (such as a host no search property covers) are printed but don't fail the check.
"""
import datetime as dt
import re
import sys
from pathlib import Path

try:
    from ruamel.yaml import YAML, YAMLError
except ImportError:  # pragma: no cover
    print("ERROR: ruamel.yaml is not installed; run with the Hermes environment's Python. Validation was not run.")
    sys.exit(2)

MATURITY = {"new", "growing", "established"}
ROLES = {"storefront", "marketing_site", "blog", "docs", "help", "app", "other"}
COVERAGE = {"verified", "not_covered", "not_connected", "unknown"}
PAGE_SOURCES = {"sitemap", "crawl_sample", "manual"}
PAGE_TYPES = {"home", "category", "product", "pricing", "feature", "landing", "comparison", "blog", "docs", "help",
              "location", "other"}
RENDERING = {"server", "client", "static", "mixed", "unknown"}
ROUTES = {"repository", "cms", "owner", "unknown"}
KEYWORD_SOURCES = {"search_console", "bing", "paid_provider", "public_serp"}
INTENTS = {"informational", "commercial", "comparison", "transactional", "navigational", "local"}
ELIGIBILITY = ("local", "international", "ecommerce", "video", "apps")
HOST = re.compile(r"^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$")
URL = re.compile(r"^https?://\S+$")
MIN_KEYWORD_GROUPS = 3


class Report:
    def __init__(self):
        self.errors, self.warnings = [], []

    def err(self, where, msg):
        self.errors.append(f"{where}: {msg}")

    def warn(self, where, msg):
        self.warnings.append(f"{where}: {msg}")


def text(value):
    return isinstance(value, str) and bool(value.strip())


def mapping(value, where, rep):
    if not isinstance(value, dict):
        rep.err(where, "must be a mapping")
        return {}
    return value


def items(value, where, rep, *, minimum=1):
    if not isinstance(value, list):
        rep.err(where, f"must be a list of at least {minimum}")
        return []
    if len(value) < minimum:
        rep.err(where, f"must be a list of at least {minimum}")
    return value


def choice(value, allowed, where, rep):
    if value not in allowed:
        rep.err(where, f"'{value}' must be one of {', '.join(sorted(allowed))}")


def check_properties(data, rep):
    hosts = set()
    for i, prop in enumerate(items(data.get("properties"), "properties", rep)):
        where = f"properties[{i}]"
        prop = mapping(prop, where, rep)
        host = prop.get("host")
        if not (isinstance(host, str) and HOST.match(host)):
            rep.err(where, "give `host` as a lowercase host name such as www.example.com")
        elif host in hosts:
            rep.err(where, f"host {host} is listed twice")
        hosts.add(host)
        choice(prop.get("role"), ROLES, f"{where}.role", rep)
        if not isinstance(prop.get("owned_domain"), bool):
            rep.err(where, "give `owned_domain` as true or false")
        for engine in ("search_console", "bing"):
            choice(prop.get(engine), COVERAGE, f"{where}.{engine}", rep)
        if prop.get("search_console") in {"not_covered", "not_connected"}:
            rep.warn(where, f"{host} has no Search Console property; its campaigns can't use a Search Console baseline")
        if prop.get("owned_domain") is False and prop.get("role") in {"blog", "docs", "marketing_site", "storefront"}:
            rep.warn(where, f"{host} is on a platform domain; record the hosting decision as a Technical gap")
    return hosts


def check_pages(data, hosts, rep):
    pages = mapping(data.get("pages"), "pages", rep)
    choice(pages.get("source"), PAGE_SOURCES, "pages.source", rep)
    for i, group in enumerate(items(pages.get("groups"), "pages.groups", rep)):
        where = f"pages.groups[{i}]"
        group = mapping(group, where, rep)
        choice(group.get("type"), PAGE_TYPES, f"{where}.type", rep)
        if group.get("host") not in hosts:
            rep.err(where, "give `host` as one of the listed properties")
        count = group.get("count")
        if count is not None and not (isinstance(count, int) and not isinstance(count, bool) and count >= 0):
            rep.err(where, "give `count` as a whole number, or null when it could not be observed")
        samples = items(group.get("samples"), f"{where}.samples", rep)
        if any(not (isinstance(url, str) and URL.match(url)) for url in samples):
            rep.err(where, "samples must be http(s) URLs")


def check_keywords(data, rep):
    keywords = mapping(data.get("keywords"), "keywords", rep)
    choice(keywords.get("source"), KEYWORD_SOURCES, "keywords.source", rep)
    names = set()
    for i, group in enumerate(items(keywords.get("groups"), "keywords.groups", rep, minimum=MIN_KEYWORD_GROUPS)):
        where = f"keywords.groups[{i}]"
        group = mapping(group, where, rep)
        if not text(group.get("name")):
            rep.err(where, "give the group a `name`")
        names.add(group.get("name"))
        choice(group.get("intent"), INTENTS, f"{where}.intent", rep)
        seeds = items(group.get("seeds"), f"{where}.seeds", rep)
        if not all(text(seed) for seed in seeds):
            rep.err(where, "seeds must be search queries")
        choice(group.get("target_page_type"), PAGE_TYPES, f"{where}.target_page_type", rep)
        if not text(group.get("evidence")):
            rep.err(where, "give the `evidence` for this group")
    return names


def check_competitors(data, groups, rep):
    competitors = data.get("search_competitors")
    if not isinstance(competitors, list):
        rep.err("search_competitors", "must be a list (empty only when no search result could be read)")
        return
    if not competitors:
        rep.warn("search_competitors", "no domains recorded; Authority and Content will lack a ranking reference")
    for i, entry in enumerate(competitors):
        where = f"search_competitors[{i}]"
        entry = mapping(entry, where, rep)
        if not (isinstance(entry.get("domain"), str) and HOST.match(entry["domain"])):
            rep.err(where, "give `domain` as a lowercase host name")
        unknown = [g for g in items(entry.get("groups"), f"{where}.groups", rep) if g not in groups]
        if unknown:
            rep.err(where, f"groups {', '.join(map(str, unknown))} are not keyword groups")


def check_baseline(data, rep):
    baseline = mapping(data.get("baseline"), "baseline", rep)
    measured = baseline.get("measured")
    if not isinstance(measured, list) or not all(text(m) for m in measured):
        rep.err("baseline.measured", "must list what was measured (an empty list when nothing was)")
    unmeasured = baseline.get("unmeasured", [])
    if not isinstance(unmeasured, list):
        rep.err("baseline.unmeasured", "must be a list")
        return
    for i, entry in enumerate(unmeasured):
        entry = mapping(entry, f"baseline.unmeasured[{i}]", rep)
        if not (text(entry.get("what")) and text(entry.get("reason"))):
            rep.err(f"baseline.unmeasured[{i}]", "give `what` and `reason`")


def check_eligibility(data, rep):
    eligibility = mapping(data.get("eligibility"), "eligibility", rep)
    for key in ELIGIBILITY:
        entry = eligibility.get(key)
        if not isinstance(entry, dict) or not isinstance(entry.get("eligible"), bool) or not text(entry.get("reason")):
            rep.err(f"eligibility.{key}", "give `eligible` (true or false) and a `reason`")
    if unknown := sorted(set(eligibility) - set(ELIGIBILITY)):
        rep.err("eligibility", f"unknown keys {', '.join(unknown)}")


def validate(brand: Path) -> Report:
    rep = Report()
    record = brand / "research" / "search" / "foundation.yaml"
    if not (brand / "research" / "search.md").is_file():
        rep.err("research/search.md", "missing; write the narrative with a dated source for every finding")
    if not record.is_file():
        rep.err("research/search/foundation.yaml", "missing")
        return rep
    try:
        data = YAML(typ="safe", pure=True).load(record.read_text(encoding="utf-8"))
    except (OSError, YAMLError) as exc:
        rep.err("research/search/foundation.yaml", f"cannot be read: {exc}")
        return rep
    data = mapping(data, "foundation.yaml", rep)
    try:
        dt.date.fromisoformat(str(data.get("as_of")))
    except ValueError:
        rep.err("as_of", "give the research date as YYYY-MM-DD")
    choice(data.get("maturity"), MATURITY, "maturity", rep)
    hosts = check_properties(data, rep)
    check_pages(data, hosts, rep)
    groups = check_keywords(data, rep)
    check_competitors(data, groups, rep)
    check_baseline(data, rep)
    check_eligibility(data, rep)
    platform = mapping(data.get("platform"), "platform", rep)
    if not text(platform.get("stack")):
        rep.err("platform.stack", "name the CMS or framework, or 'unknown'")
    choice(platform.get("rendering"), RENDERING, "platform.rendering", rep)
    choice(platform.get("change_route"), ROUTES, "platform.change_route", rep)
    gaps = data.get("gaps")
    if not isinstance(gaps, list) or not all(text(gap) for gap in gaps):
        rep.err("gaps", "must be a list of the gaps a campaign must fix first (empty when there are none)")
    return rep


def main(argv=None) -> int:
    args = sys.argv[1:] if argv is None else argv
    if len(args) != 1:
        print(__doc__.strip())
        return 2
    rep = validate(Path(args[0]))
    for line in rep.warnings:
        print(f"WARN  {line}")
    for line in rep.errors:
        print(f"ERROR {line}")
    print(f"{'FAIL' if rep.errors else 'OK'}: {len(rep.errors)} errors, {len(rep.warnings)} warnings")
    return 1 if rep.errors else 0


if __name__ == "__main__":
    sys.exit(main())
