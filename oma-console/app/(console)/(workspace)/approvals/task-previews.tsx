/**
 * The finished work a blocked task hands the reviewer, on its card: a profile kit per platform, each field with a
 * Copy button and each picture with a download, or another preview's pictures and files.
 */

"use client";

import { useState } from "react";
import { ArrowUpRight, Check, Copy, Download } from "lucide-react";

import { PlatformMark } from "@/components/native-preview";
import { platformName } from "@/lib/publication-labels";
import type { KitPlatform, PreviewFile, TaskPreview } from "@/lib/server/task-previews";

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return <button type="button" className="kit-copy" aria-label={`Copy ${label}`} onClick={() => {
    void navigator.clipboard?.writeText(value).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  }}>{copied ? <Check size={14} strokeWidth={2.6} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}{copied ? "Copied" : "Copy"}</button>;
}

function Picture({ file, label, wide }: { file: PreviewFile; label: string; wide?: boolean }) {
  return <figure className="kit-pic" data-wide={wide || undefined}>
    {/* A signed preview file at its own size. */}
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img src={file.url} alt={label} />
    <figcaption>{label}<a href={file.url} download={file.name}><Download size={13} aria-hidden="true" />Download</a></figcaption>
  </figure>;
}

function KitCard({ item }: { item: KitPlatform }) {
  const name = platformName(item.platform);
  return <section className="kit-card" aria-label={`${name} profile`}>
    <header>
      <PlatformMark platform={item.platform} size={20} />
      <strong>{name}</strong>{item.account && <span>{item.account}</span>}
    </header>
    {item.where && <p className="kit-where">{item.where}</p>}
    {(item.avatar || item.banner) && <div className="kit-pics">
      {item.avatar && <Picture file={item.avatar} label="Profile picture" />}
      {item.banner && <Picture file={item.banner} label="Banner" wide />}
    </div>}
    <dl className="kit-fields">
      {item.fields.map(({ label, value }) => <div key={label}>
        <dt>{label}<CopyButton value={value} label={`${name} ${label.toLowerCase()}`} /></dt>
        <dd>{value}</dd>
      </div>)}
    </dl>
  </section>;
}

export function TaskPreviews({ previews }: { previews: TaskPreview[] }) {
  return <>{previews.map((preview) => <div key={`${preview.campaign}/${preview.name}`} className="kit"
    aria-label={preview.kit ? "Profile kit" : preview.title}>
    <div className="kit-head">
      <strong>{preview.kit ? "Profile kit" : preview.title}</strong>
      <a href={preview.open} target="_blank" rel="noopener noreferrer">Open v{preview.version} <ArrowUpRight size={13} aria-hidden="true" /></a>
    </div>
    {preview.kit?.map((item) => <KitCard key={item.platform + item.account} item={item} />)}
    {preview.pictures.length > 0 && <div className="kit-pics">
      {preview.pictures.map((file) => <Picture key={file.url} file={file} label={file.name} />)}
    </div>}
    {preview.files.length > 0 && <ul className="kit-files">
      {preview.files.map((file) => <li key={file.url}><a href={file.url} download={file.name}><Download size={13} aria-hidden="true" />{file.name}</a></li>)}
    </ul>}
  </div>)}</>;
}
