/** Brand · Playbook: the strategy every campaign follows, one card a section, and what waits for the owner's OK. */

import { Suspense } from "react";
import Link from "next/link";

import { Loading } from "@/components/ui";
import { renderDocumentBlocks } from "@/components/workspace-document";
import { approvalWords } from "@/lib/brand-profile";
import { campaignPath } from "@/lib/console-links";
import { parseWorkspaceDocument, type DocumentGroup } from "@/lib/workspace-document";
import { BrandFrame, BrandMissing, EditLink, loadBrandPage } from "../brand-page";
import "@/components/workspace-document.css";
import "../brand.css";

export const metadata = { title: "Playbook" };

export default function BrandPlaybookPage() {
  return <Suspense fallback={<Loading label="Loading the playbook…" />}><Playbook /></Suspense>;
}

function Group({ group, tone }: { group: DocumentGroup; tone?: "do" | "dont" }) {
  return <div className="bp-group" data-tone={tone}><h3>{group.title}</h3>{renderDocumentBlocks(group.nodes)}</div>;
}

async function Playbook() {
  const { brand, playbook, campaigns, error } = await loadBrandPage();
  if (!brand) return <BrandMissing error={error} />;
  const record = playbook && "/workspace/playbooks/" + playbook.id;
  const document = playbook ? parseWorkspaceDocument(playbook.strategy) : undefined;
  const sections = document?.sections ?? [];
  // What the strategy says before its first heading opens the first card; its title is the playbook's name.
  const opening = document ? [...(document.tagline ? [document.tagline] : []), ...document.lede, ...document.intro] : [];

  return (
    <BrandFrame tab="playbook" brand={brand} campaigns={campaigns}>
      {playbook && record ? (
        <section className="bp-card" aria-labelledby="bp-playbook">
          <div className="bp-card-h"><h2 id="bp-playbook">{playbook.name}</h2><EditLink href={record + "?edit=1"} label="Edit the strategy" /></div>
          {playbook.description && <p>{playbook.description}</p>}
          {opening.length > 0 && <div className="doc-prose bp-doc">{renderDocumentBlocks(opening)}</div>}
          {!playbook.description && !opening.length && !sections.length && <p className="bp-empty">No strategy saved yet.</p>}
        </section>
      ) : (
        <section className="bp-card" aria-labelledby="bp-playbook">
          <div className="bp-card-h"><h2 id="bp-playbook">Playbook</h2></div>
          <p className="bp-empty">No playbook is saved yet. oma-agent writes it after it researches your business.</p>
        </section>
      )}
      {sections.map((section) => (
        <section key={section.id} className="bp-card" aria-labelledby={"bp-" + section.id}>
          <div className="bp-card-h"><h2 id={"bp-" + section.id}>{section.title}</h2></div>
          <div className="doc-prose bp-doc">
            {renderDocumentBlocks(section.lead)}
            {section.guidance && (
              <div className="bp-two">
                <Group group={section.guidance.dos} tone="do" />
                <Group group={section.guidance.donts} tone="dont" />
              </div>
            )}
            {section.groups.map((group, index) => <Group key={index} group={group} />)}
          </div>
        </section>
      ))}
      {campaigns.length > 0 && (
        <section className="bp-card" aria-labelledby="bp-ok">
          <div className="bp-card-h"><h2 id="bp-ok">What needs your OK</h2><small>Each campaign sets its own</small></div>
          <ul className="bp-rules">
            {campaigns.map((campaign) => {
              const words = approvalWords(campaign);
              return (
                <li key={campaign.id}>
                  <span><b>{campaign.name}</b><small>{words.detail}</small></span>
                  <span className="bp-mode" data-tone={words.tone}>{words.label}</span>
                  <Link href={campaignPath(campaign.id, "settings")} aria-label={`Change what ${campaign.name} asks you`}>Change</Link>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </BrandFrame>
  );
}
