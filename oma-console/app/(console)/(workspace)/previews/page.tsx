/** Lists the generated assets agents made for review, newest first, grouped by campaign. */

import Link from "next/link";
import { FileText } from "lucide-react";
import { Suspense } from "react";

import { Loading } from "@/components/ui";
import { LocalTime } from "@/components/local-time";
import { previewPath } from "@/lib/console-links";
import { requireUser } from "@/lib/dal";
import { WorkspaceRequestError } from "@/lib/server/agent-workspace";
import { listPreviews, type Preview } from "@/lib/server/previews";

import "./previews.css";

export const metadata = { title: "Generated assets" };
type Props = { searchParams: Promise<{ campaign?: string | string[] }> };

const seconds = (value: string) => { const time = Date.parse(value); return Number.isNaN(time) ? undefined : time / 1000; };

async function List({ searchParams }: Props) {
  await requireUser();
  const { campaign } = await searchParams;
  let previews: Preview[] = [];
  let error = "";
  try {
    previews = await listPreviews(typeof campaign === "string" ? campaign : undefined);
  } catch (caught) {
    if (!(caught instanceof WorkspaceRequestError)) throw caught;
    error = caught.message;
  }
  const campaigns = [...new Set(previews.map((item) => item.campaign))];
  return <>
    {error && <p role="alert" className="ds-problem">{error}</p>}
    {!error && !previews.length && <p className="previews-empty">
      No generated assets yet. When an agent makes a template, page or report for you to review, it appears here.
    </p>}
    {campaigns.map((id) => <section key={id} className="previews-group" aria-labelledby={`previews-${id}`}>
      <h2 id={`previews-${id}`}>{id}</h2>
      <ul className="previews-list">
        {previews.filter((item) => item.campaign === id).map((item) => {
          const [latest] = item.versions;
          return <li key={item.name}>
            <Link href={previewPath(item.campaign, item.name)} className="previews-card" data-preview-page="">
              <span className="previews-ball" aria-hidden="true"><FileText size={20} strokeWidth={2.2} /></span>
              <span className="previews-card-text">
                <strong>{item.title}</strong>
                <span>{item.name} · version {latest.version}{item.versions.length > 1 ? ` of ${item.versions.length}` : ""}</span>
                <span>{seconds(latest.createdAt) !== undefined && <LocalTime at={seconds(latest.createdAt)!} />}</span>
              </span>
            </Link>
          </li>;
        })}
      </ul>
    </section>)}
  </>;
}

export default function PreviewsPage(props: Props) {
  return <div className="ds-page previews-page">
    <header className="ds-page-head previews-heading">
      <div>
        <h1>Generated assets</h1>
        <p>Templates, pages and reports your agents made. Open one to review, edit or delete it.</p>
      </div>
    </header>
    <Suspense fallback={<Loading label="Loading assets…" />}><List {...props} /></Suspense>
  </div>;
}
