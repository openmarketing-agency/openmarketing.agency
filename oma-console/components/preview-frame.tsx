/** The sandboxed preview frame, with desktop and mobile widths and a link to open it in its own tab. */

"use client";

import { useState } from "react";
import { ExternalLink, Monitor, Smartphone } from "lucide-react";

import "./preview-frame.css";

const widths = { desktop: undefined, mobile: 390 } as const;
type Width = keyof typeof widths;

export function PreviewFrame({ src, sandbox, title }: { src: string; sandbox: string; title: string }) {
  const [width, setWidth] = useState<Width>("desktop");
  return <section className="preview-viewer" aria-label="Preview">
    <div className="preview-toolbar">
      <div role="group" aria-label="Width" className="preview-widths">
        <button type="button" aria-pressed={width === "desktop"} onClick={() => setWidth("desktop")}>
          <Monitor size={15} aria-hidden="true" /> Desktop
        </button>
        <button type="button" aria-pressed={width === "mobile"} onClick={() => setWidth("mobile")}>
          <Smartphone size={15} aria-hidden="true" /> Mobile
        </button>
      </div>
      <a href={src} target="_blank" rel="noopener noreferrer" className="preview-open">
        Open in new tab <ExternalLink size={14} aria-hidden="true" />
      </a>
    </div>
    <div className="preview-stage" data-width={width}>
      <iframe src={src} sandbox={sandbox} title={title} referrerPolicy="no-referrer"
        style={{ width: widths[width] ? `${widths[width]}px` : "100%" }} />
    </div>
  </section>;
}
