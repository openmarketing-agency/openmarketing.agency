/** The Brand pages' frame: the brand's name and site, its three tabs, and the side column every tab keeps. */

import type { ReactNode } from "react";
import Link from "next/link";
import { BookOpen, Image as ImageIcon, Pencil, UserRound } from "lucide-react";

import { BrandTile } from "@/components/brand-tile";
import { CrewAvatar, Cushion } from "@/components/design-system";
import { campaignLifecycleLabel } from "@/components/workspace-records";
import { brandIcon, brandRecords, brandWebsite } from "@/lib/brand-profile";
import { followingCampaigns } from "@/lib/brand-words";
import { campaignPath } from "@/lib/console-links";
import { requireUser } from "@/lib/dal";
import { loadAgentWorkspace, type SavedBrand, type SavedCampaign } from "@/lib/server/agent-workspace";
import { BrandNote } from "./brand-note";
import "@/components/brand-switcher.css";

export type BrandTab = "profile" | "playbook" | "assets";

const tabs = [
  { id: "profile", href: "/brand", label: "Profile", Icon: UserRound },
  { id: "playbook", href: "/brand/playbook", label: "Playbook", Icon: BookOpen },
  { id: "assets", href: "/brand/assets", label: "Assets", Icon: ImageIcon },
] as const;

/** The brand every campaign shares, its playbook and campaigns, or why the workspace couldn't say. */
export async function loadBrandPage() {
  await requireUser();
  const { records, error } = await loadAgentWorkspace();
  return { ...(records ? brandRecords(records) : { brand: undefined, playbook: undefined, campaigns: [] as SavedCampaign[] }), error };
}

export function BrandFrame({ tab, brand, campaigns, children }: {
  tab: BrandTab; brand: SavedBrand; campaigns: SavedCampaign[]; children: ReactNode;
}) {
  const site = brandWebsite(brand);
  return (
    <div className="bp">
      <header className="bp-h">
        <BrandTile name={brand.name} icon={brandIcon(brand)} size="hero" />
        <div>
          <h1>{brand.name}</h1>
          <p>
            {site && <><a href={site.href} target="_blank" rel="noreferrer">{site.host}</a> · </>}
            {campaigns.length ? `the brand behind ${followingCampaigns(campaigns.length)}` : "no campaigns use it yet"}
          </p>
        </div>
      </header>
      <nav className="bp-tabs" aria-label="Brand">
        {tabs.map(({ id, href, label, Icon }) => (
          <Link key={id} href={href} aria-current={id === tab ? "page" : undefined} scroll={false}>
            <Icon size={17} strokeWidth={2.3} aria-hidden="true" />{label}
          </Link>
        ))}
      </nav>
      <div className="bp-g">
        <div className="bp-col">{children}</div>
        <BrandSide campaigns={campaigns} />
      </div>
    </div>
  );
}

function BrandSide({ campaigns }: { campaigns: SavedCampaign[] }) {
  return (
    <aside className="bp-side" aria-label="Who uses this brand">
      <div className="bp-note">
        <CrewAvatar role="lead" size={40} />
        <p>
          <b>Your agents read this first.</b>{" "}
          Change something here, and the next drafts in {campaigns.length ? followingCampaigns(campaigns.length) : "every campaign"} follow it.
        </p>
      </div>
      {campaigns.length > 0 && (
        <section className="bp-box" aria-labelledby="bp-used">
          <h2 id="bp-used">Used by</h2>
          {campaigns.map((campaign) => {
            const label = campaignLifecycleLabel(campaign);
            return (
              <Link key={campaign.id} href={campaignPath(campaign.id)}>
                <i data-on={label === "Running" || undefined} aria-hidden="true" />
                <span>{campaign.name}</span>
                <em>{label}</em>
              </Link>
            );
          })}
        </section>
      )}
      <section className="bp-box" aria-labelledby="bp-change">
        <h2 id="bp-change">Change it in words</h2>
        <BrandNote />
      </section>
    </aside>
  );
}

/** A card's Edit button: it opens the record's own editor. */
export function EditLink({ href, label }: { href: string; label: string }) {
  return (
    <Cushion size="xs" className="bp-edit" asChild>
      <Link href={href} aria-label={label}><Pencil size={13} strokeWidth={2.4} aria-hidden="true" />Edit</Link>
    </Cushion>
  );
}

/** Shown before onboarding saves a brand, or when the workspace can't be read. */
export function BrandMissing({ error }: { error?: string }) {
  return (
    <div className="bp">
      <header className="bp-h">
        <div>
          <h1>Brand</h1>
          {error
            ? <p className="ds-problem" role="alert">{error}</p>
            : <p>No brand is saved yet. oma-agent saves it when it researches your business at the start.</p>}
        </div>
      </header>
    </div>
  );
}
