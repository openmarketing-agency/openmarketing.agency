/**
 * Assets: the files the owner gave at onboarding, then the generated assets agents made for review, newest first,
 * grouped by campaign.
 */

import Link from "next/link";
import { FileText } from "lucide-react";
import { Suspense } from "react";

import { Loading } from "@/components/ui";
import { LocalTime } from "@/components/local-time";
import { UploadedFiles } from "@/components/uploaded-files";
import { previewPath } from "@/lib/console-links";
import { requireUser } from "@/lib/dal";
import { WorkspaceRequestError } from "@/lib/server/agent-workspace";
import { listPreviews, type Preview } from "@/lib/server/previews";
import { listUploads, type UploadedFile } from "@/lib/server/uploads";

import "./previews.css";

export const metadata = { title: "Assets" };
type Props = { searchParams: Promise<{ campaign?: string | string[] }> };

const seconds = (value: string) => { const time = Date.parse(value); return Number.isNaN(time) ? undefined : time / 1000; };

async function List({ searchParams }: Props) {
  await requireUser();
  const { campaign } = await searchParams;
  const filtered = typeof campaign === "string";
  const [generated, uploaded] = await Promise.allSettled([
    listPreviews(filtered ? campaign : undefined),
    // Files given at onboarding belong to no campaign. An agent built before them has no such list (404).
    filtered ? Promise.resolve([]) : listUploads(),
  ]);
  const problem = (result: PromiseSettledResult<unknown>) => {
    if (result.status === "fulfilled") return "";
    if (!(result.reason instanceof WorkspaceRequestError)) throw result.reason;
    return result.reason.status === 404 && result !== generated ? "" : result.reason.message;
  };
  const error = problem(generated);
  const uploadError = problem(uploaded);
  const previews: Preview[] = generated.status === "fulfilled" ? generated.value : [];
  const files: UploadedFile[] = uploaded.status === "fulfilled" ? uploaded.value : [];
  const campaigns = [...new Set(previews.map((item) => item.campaign))];
  return <>
    {error && <p role="alert" className="ds-problem">{error}</p>}
    {uploadError && uploadError !== error && <p role="alert" className="ds-problem">{uploadError}</p>}
    {files.length > 0 && <UploadedFiles files={files} />}
    {!error && !previews.length && !files.length && <p className="previews-empty">
      No assets yet. Files you give at onboarding, and the templates, pages and reports your agents make for you to
      review, appear here.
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
        <h1>Assets</h1>
        <p>Files you gave at onboarding, and the templates, pages and reports your agents made. Open one to review it.</p>
      </div>
    </header>
    <Suspense fallback={<Loading label="Loading assets…" />}><List {...props} /></Suspense>
  </div>;
}
