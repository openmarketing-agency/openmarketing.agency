/** The files the owner gave at onboarding, as cards on the Assets page: a thumbnail for images, open and download links. */

import { Download, FileText } from "lucide-react";

import { LocalTime } from "@/components/local-time";
import { fileSize } from "@/lib/chat-attachments";
import type { UploadedFile } from "@/lib/server/uploads";

const images = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const seconds = (value: string) => { const time = Date.parse(value); return Number.isNaN(time) ? undefined : time / 1000; };

export function UploadedFiles({ files }: { files: UploadedFile[] }) {
  return (
    <section className="previews-group" aria-labelledby="previews-uploads">
      <h2 id="previews-uploads">Your files</h2>
      <ul className="previews-list">
        {files.map(({ id, name, size, type, createdAt }) => {
          const url = `/api/uploads/${id}`;
          const at = seconds(createdAt);
          return <li key={id} className="previews-upload">
            <a href={url} target="_blank" rel="noreferrer" className="previews-card">
              {images.has(type)
                // A signed-in, same-origin file; next/image would only proxy it again.
                // eslint-disable-next-line @next/next/no-img-element
                ? <img className="previews-thumb" src={url} alt="" loading="lazy" />
                : <span className="previews-ball" aria-hidden="true"><FileText size={20} strokeWidth={2.2} /></span>}
              <span className="previews-card-text">
                <strong>{name}</strong>
                <span>{fileSize(size)} · given at onboarding</span>
                <span>{at !== undefined && <LocalTime at={at} />}</span>
              </span>
            </a>
            <a href={`${url}?download=1`} className="previews-download" aria-label={`Download ${name}`} title="Download">
              <Download size={16} strokeWidth={2.4} aria-hidden="true" />
            </a>
          </li>;
        })}
      </ul>
    </section>
  );
}
