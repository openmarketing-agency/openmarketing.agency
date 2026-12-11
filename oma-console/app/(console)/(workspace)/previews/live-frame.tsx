/**
 * An asset's own page on its card, exactly as it renders, scaled down to fit. It lays out at a set width, such as an
 * email's 600 pixels, and scales to its box; clicks fall through to the card. It loads when it nears the screen, in
 * the preview sandbox: only a web page may run its scripts, since an email or a doc runs none where it goes.
 */

"use client";

import { useEffect, useRef, type CSSProperties } from "react";

export function LiveFrame({ src, width, title, scripts = false }: { src: string; width: number; title: string; scripts?: boolean }) {
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const fit = () => { if (element.clientWidth) element.style.setProperty("--scale", String(element.clientWidth / width)); };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    return () => observer.disconnect();
  }, [width]);
  return <span ref={box} className="al-live" style={{ "--frame-width": `${width}px` } as CSSProperties}>
    <iframe src={src} title={`Preview of ${title}`} sandbox={scripts ? "allow-scripts" : ""} loading="lazy"
      referrerPolicy="no-referrer" tabIndex={-1} aria-hidden="true" />
  </span>;
}
