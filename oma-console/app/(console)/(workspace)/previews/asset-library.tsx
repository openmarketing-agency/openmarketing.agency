/**
 * The Assets grid: type filters with counts, a campaign filter and a search, then a card per asset, drawn the way it
 * will look. A dated or numbered series, such as a daily newsletter, stacks into one card that opens its issues.
 * The filters live in the link, so Back and a shared link keep them.
 */

"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState, type ReactNode } from "react";
import { ArrowLeft, ChevronDown, LayoutGrid, Search } from "lucide-react";

import { LocalDate } from "@/components/local-time";
import { OpenStepNote } from "@/components/open-step-note";
import { assetTypes, seriesNoun, tabLabels, type AssetType, type LibraryAsset } from "@/lib/asset-library";
import { previewPath } from "@/lib/console-links";
import type { OpenStep } from "@/lib/first-session";

import { AssetThumb, seconds, StatusPill, TypeBadge, TypeIcon } from "./asset-parts";

type Card = { asset: LibraryAsset; members?: LibraryAsset[] };

const newest = (a: LibraryAsset, b: LibraryAsset) => (seconds(b.createdAt) ?? 0) - (seconds(a.createdAt) ?? 0);
const seriesKey = (asset: LibraryAsset) => asset.series && `${asset.campaign}/${asset.series}`;

function go(changes: Record<string, string | undefined>, push = false) {
  const next = new URLSearchParams(window.location.search);
  for (const [key, value] of Object.entries(changes)) {
    if (value) next.set(key, value);
    else next.delete(key);
  }
  const url = window.location.pathname + (next.size ? `?${next}` : "");
  if (push) window.history.pushState(null, "", url);
  else window.history.replaceState(null, "", url);
}

function Day({ at }: { at: string }) {
  const time = seconds(at);
  return time === undefined ? null : <LocalDate at={time} />;
}

function AssetCard({ asset, members, onOpen }: Card & { onOpen: () => void }) {
  if (!members) {
    return <Link href={previewPath(asset.campaign, asset.name)} className="al-card" data-preview-page="">
      <span className="al-pic"><AssetThumb asset={asset} /><TypeBadge type={asset.type} kind={asset.kind} /></span>
      <span className="al-meta">
        <strong>{asset.title}</strong>
        <span className="al-sub">{asset.campaignName} · <Day at={asset.createdAt} /></span>
        <span className="al-row">{asset.status && <StatusPill status={asset.status} />}{asset.versions > 1 && <em>v{asset.versions}</em>}</span>
      </span>
    </Link>;
  }
  const waiting = members.filter((item) => item.status?.tone === "wait").length;
  const done = members.every((item) => item.status?.tone === "done");
  return <button type="button" className="al-card" data-stack="" onClick={onOpen}>
    <span className="al-pic">
      <AssetThumb asset={asset} /><TypeBadge type={asset.type} />
      <span className="al-count">{members.length} {seriesNoun(asset.series!)}</span>
    </span>
    <span className="al-meta">
      <strong>{asset.seriesTitle}</strong>
      <span className="al-sub">Series · latest <Day at={asset.createdAt} /></span>
      <span className="al-row">
        {waiting > 0 && <StatusPill status={{ tone: "wait", text: `${waiting} waiting for you` }} />}
        {!waiting && done && <StatusPill status={{ tone: "done", text: asset.type === "email" ? "All sent" : "All posted" }} />}
      </span>
    </span>
  </button>;
}

export function AssetsIntro({ search }: { search?: ReactNode }) {
  return <header className="al-head">
    <div>
      <h1>Assets</h1>
      <p>Everything your agents made, shown the way it will look. Your own logos and files live in <Link href="/brand/assets">Brand</Link>.</p>
    </div>
    {search}
  </header>;
}

export function AssetLibrary({ assets, campaigns, step }: {
  assets: LibraryAsset[];
  campaigns: { id: string; name: string }[];
  /** The first-session step still open, which the page passes only when there are no assets at all. */
  step?: OpenStep | null;
}) {
  const params = useSearchParams();
  const [query, setQuery] = useState("");
  const type = assetTypes.find((item) => item === params.get("type"));
  const campaign = campaigns.find((item) => item.id === params.get("campaign"))?.id;
  const series = assets.find((item) => seriesKey(item) === params.get("series"));

  const inCampaign = campaign ? assets.filter((item) => item.campaign === campaign) : assets;
  const count = (kind?: AssetType) => inCampaign.filter((item) => !kind || item.type === kind).length;
  const needle = query.trim().toLowerCase();
  const matches = (item: LibraryAsset) => !needle
    || [item.title, item.name, item.campaignName, item.kind].join(" ").toLowerCase().includes(needle);
  const members = series ? assets.filter((item) => seriesKey(item) === seriesKey(series)) : [];
  const shown = (series ? members : inCampaign.filter((item) => !type || item.type === type)).filter(matches).sort(newest);

  const cards: Card[] = [];
  const stacked = new Set<string>();
  for (const asset of shown) {
    const key = seriesKey(asset);
    // A search and a series' own view show every asset; elsewhere a series is one card, where its newest one is.
    if (!key || series || needle) { cards.push({ asset }); continue; }
    if (stacked.has(key)) continue;
    stacked.add(key);
    const group = shown.filter((item) => seriesKey(item) === key);
    cards.push(group.length > 1 ? { asset, members: group } : { asset });
  }

  const empty = needle ? `No assets match “${query.trim()}”.` : campaign ? "Nothing here for this campaign yet." : "Nothing here yet.";
  return <>
    <AssetsIntro search={<label className="al-search">
      <Search size={17} strokeWidth={2.4} aria-hidden="true" />
      <input type="search" placeholder="Search assets" aria-label="Search assets" value={query}
        onChange={(event) => setQuery(event.target.value)} />
    </label>} />
    <div className="al-filters">
      <div className="al-tabs" role="group" aria-label="Type">
        <button type="button" aria-pressed={!type} onClick={() => go({ type: undefined, series: undefined })}>
          <LayoutGrid size={16} strokeWidth={2.4} aria-hidden="true" />All<em>{count()}</em>
        </button>
        {assetTypes.map((kind) => <button key={kind} type="button" aria-pressed={type === kind}
          onClick={() => go({ type: kind, series: undefined })}>
          <TypeIcon type={kind} size={16} />{tabLabels[kind]}<em>{count(kind)}</em>
        </button>)}
      </div>
      <span className="al-select">
        <select aria-label="Campaign" value={campaign ?? ""} onChange={(event) => go({ campaign: event.target.value || undefined, series: undefined })}>
          <option value="">All campaigns</option>
          {campaigns.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        <ChevronDown size={16} strokeWidth={2.4} aria-hidden="true" />
      </span>
    </div>
    {series && <div className="al-crumbs">
      <button type="button" onClick={() => go({ series: undefined }, true)}>
        <ArrowLeft size={15} strokeWidth={2.5} aria-hidden="true" />{type ? tabLabels[type] : "All assets"}
      </button>
      <span aria-hidden="true">/</span><b>{series.seriesTitle}</b>
      <span>· {members.length} {seriesNoun(series.series!)}, newest first</span>
    </div>}
    {cards.length > 0 ? <ul className="al-grid">
      {cards.map((card) => <li key={`${card.asset.campaign}/${card.members ? `series/${card.asset.series}` : card.asset.name}`}>
        <AssetCard {...card} onOpen={() => go({ series: seriesKey(card.asset) }, true)} />
      </li>)}
    </ul> : <p className="al-empty">{assets.length ? empty : step ? <>No assets yet.
      <OpenStepNote step={step}>The emails, videos, pages and docs your agents make will show here.</OpenStepNote></>
      : "No assets yet. The emails, videos, pages and docs your agents make for you to review show up here."}</p>}
  </>;
}
