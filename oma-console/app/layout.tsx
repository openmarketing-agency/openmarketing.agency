import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "OMA", template: "%s · OMA" },
  description:
    "OMA learns your brand and turns your goals into campaigns. Your agents plan the work, create content, and track results.",
};
/** OpenUI mounts its Inspect widget in development unless this flag is already set when its package loads. */
const disableOpenUIDevtools = 'globalThis[Symbol.for("openui.devtools.autoMount")]=true;';

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="h-full antialiased">
      <head>
        <link rel="preload" href="/fonts/figtree-latin.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
        <script dangerouslySetInnerHTML={{ __html: disableOpenUIDevtools }} />
      </head>
      <body>
        <a className="skip-link" href="#main-content">
          Skip to content
        </a>
        {children}
      </body>
    </html>
  );
}
