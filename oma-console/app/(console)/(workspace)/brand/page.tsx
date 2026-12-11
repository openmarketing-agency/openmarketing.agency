/** Brand · Profile: what the brand sells, who it is for, what sets it apart, and where people find it. */

import { Suspense } from "react";
import Link from "next/link";
import { ArrowUpRight, Check } from "lucide-react";

import { ChannelMark } from "@/components/design-system";
import { Loading } from "@/components/ui";
import { renderDocumentInline } from "@/components/workspace-document";
import { brandAudience, brandDifference, brandLinks } from "@/lib/brand-profile";
import { BrandFrame, BrandMissing, EditLink, loadBrandPage } from "./brand-page";
import "./brand.css";

export const metadata = { title: "Brand" };

export default function BrandProfilePage() {
  return <Suspense fallback={<Loading label="Loading the brand…" />}><Profile /></Suspense>;
}

async function Profile() {
  const { brand, campaigns, error } = await loadBrandPage();
  if (!brand) return <BrandMissing error={error} />;
  const record = "/workspace/brands/" + brand.id;
  // Brand knowledge kept in its own file has its own editor; older records keep it with the name and description.
  const knowledgeEditor = brand.knowledgeRevision ? record + "?edit=knowledge" : record + "?edit=1";
  const audience = brandAudience(brand);
  const difference = brandDifference(brand);
  const links = brandLinks(brand);
  const competitors = brand.competitors ?? [];

  return (
    <BrandFrame tab="profile" brand={brand} campaigns={campaigns}>
      <section className="bp-card" aria-labelledby="bp-sell">
        <div className="bp-card-h"><h2 id="bp-sell">What you sell</h2><EditLink href={record + "?edit=1"} label="Edit what you sell" /></div>
        {brand.description ? <p>{brand.description}</p> : <p className="bp-empty">Not written yet.</p>}
      </section>
      {audience.length > 0 && (
        <section className="bp-card" aria-labelledby="bp-who">
          <div className="bp-card-h"><h2 id="bp-who">Who it’s for</h2><EditLink href={knowledgeEditor} label="Edit who it’s for" /></div>
          <ul className="bp-who">
            {audience.map(({ lead, text }, index) => (
              <li key={index}>
                {lead && <span className="bp-chip" data-tone="mint">{lead}</span>}
                <span>{renderDocumentInline(text)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {difference.length > 0 && (
        <section className="bp-card" aria-labelledby="bp-different">
          <div className="bp-card-h"><h2 id="bp-different">What makes it different</h2><EditLink href={knowledgeEditor} label="Edit what makes it different" /></div>
          <ul className="bp-points">
            {difference.map(({ lead, text }, index) => (
              <li key={index}>
                <Check size={16} strokeWidth={2.8} aria-hidden="true" />
                <span>{lead && <strong>{lead}: </strong>}{renderDocumentInline(text)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {links.length > 0 && (
        <section className="bp-card" aria-labelledby="bp-links">
          <div className="bp-card-h"><h2 id="bp-links">Links</h2><small>Where people find {brand.name}</small></div>
          <div className="bp-links">
            {links.map(({ label, href, detail }) => (
              <a key={href} href={href} target="_blank" rel="noreferrer" className="bp-link">
                <span className="bp-link-mark"><ChannelMark name={label} size={16} /></span>
                <span><b>{label}</b><small>{detail}</small></span>
                <ArrowUpRight size={15} strokeWidth={2.4} aria-hidden="true" />
              </a>
            ))}
          </div>
        </section>
      )}
      {competitors.length > 0 && (
        <section className="bp-card" aria-labelledby="bp-competitors">
          <div className="bp-card-h"><h2 id="bp-competitors">Competitors</h2></div>
          <div className="bp-chips">
            {competitors.map(({ label, url }) => url
              ? <a key={label + url} className="bp-chip" href={url} target="_blank" rel="noreferrer">{label}</a>
              : <span key={label} className="bp-chip">{label}</span>)}
          </div>
        </section>
      )}
      <nav className="bp-more" aria-label="More about the brand">
        <Link href={record}>The full brand knowledge</Link>
        {Boolean(brand.documents?.length) && <Link href={record + "?view=research"}>Research</Link>}
        <Link href={record + "?view=channels"}>Channels</Link>
      </nav>
    </BrandFrame>
  );
}
