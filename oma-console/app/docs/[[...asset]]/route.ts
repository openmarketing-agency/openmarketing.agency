/** Serve Swagger UI and its package assets from OMA's own origin. */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { connection } from "next/server";

import { loadSettings } from "@/lib/server/settings";

const assets = {
  "swagger-ui.css": "text/css",
  "swagger-ui-bundle.js": "text/javascript",
};

const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>OMA API documentation</title>
  <link rel="icon" href="/favicon.ico">
  <link rel="stylesheet" href="/docs/swagger-ui.css">
  <link rel="stylesheet" href="/oma-brand.css">
  <style>
    body { margin: 0; background: var(--ground); color: var(--text); font: 1rem/1.55 var(--font); }
    .reference-bar { background: var(--surface); border-bottom: 1px solid var(--border); }
    .reference-bar > div, .reference-heading { box-sizing: border-box; max-width: 1460px; margin: auto; padding: 14px 20px; }
    .reference-bar > div { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px; }
    .reference-bar img { display: block; }
    .reference-bar a, .reference-heading a, .swagger-ui .info a { color: var(--accent); text-underline-offset: 3px; }
    .reference-heading { padding-top: 26px; }
    .reference-heading h1 { margin: 0 0 8px; font-size: clamp(26px, 4vw, 38px); line-height: 1.12; letter-spacing: -.03em; }
    .reference-heading p { max-width: 67ch; margin: 0; color: var(--muted); }
    a:focus-visible, #swagger-ui :is(a, button, input, select, textarea, summary):focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
    .reference-skip { position: fixed; z-index: 100; inset: 8px auto auto 8px; padding: 10px; color: var(--accent); background: var(--surface); transform: translateY(-150%); }
    .reference-skip:focus { transform: none; }
    /* Swagger assigns typefaces to individual controls, labels, and example values. */
    #swagger-ui .swagger-ui, #swagger-ui .swagger-ui *, #swagger-ui .swagger-ui .loading::after { font-family: var(--font); }
    .swagger-ui { color: var(--text); }
    .swagger-ui .info { margin-block: 14px 24px; }
    .swagger-ui .info .title { color: var(--text); }
    .swagger-ui .info .title small { background: var(--accent-soft); }
    .swagger-ui .info .title small.version-stamp { background: var(--raised); }
    .swagger-ui .info .title small pre { color: var(--accent-hover); }
    .swagger-ui .scheme-container { background: var(--surface); box-shadow: none; border-block: 1px solid var(--border); }
    .swagger-ui .wrapper { box-sizing: border-box; }
    .swagger-ui .opblock-summary-path, .swagger-ui .opblock-summary-description { overflow-wrap: anywhere; }
    .swagger-ui .opblock-tag { color: var(--text); border-color: var(--border); }
    .swagger-ui .opblock-tag small { color: var(--muted); }
    .swagger-ui .btn.authorize { border-color: var(--accent); color: var(--accent); }
    .swagger-ui .btn.authorize svg { color: var(--accent); fill: currentColor; }
    .swagger-ui .btn.execute { color: var(--surface); background: var(--accent); border-color: var(--accent); }
    .swagger-ui .btn.execute:hover { background: var(--accent-hover); border-color: var(--accent-hover); }
    .swagger-ui .btn.cancel { color: var(--negative); border-color: var(--negative); }
    .swagger-ui .errors-wrapper, #swagger-ui :is(input, textarea).invalid { background: var(--negative-soft); border-color: var(--negative); }
    .swagger-ui .opblock { --method: var(--muted); --method-ink: var(--surface); }
    .swagger-ui .opblock-get { --method: var(--accent); }
    .swagger-ui .opblock-post { --method: var(--positive); }
    .swagger-ui .opblock-put { --method: var(--warning); }
    .swagger-ui .opblock-patch { --method: var(--brand-sky-blue); --method-ink: var(--text); }
    .swagger-ui .opblock-delete { --method: var(--negative); }
    .swagger-ui .opblock:not(.opblock-deprecated) {
      background: color-mix(in srgb, var(--method) 6%, var(--surface));
      border-color: color-mix(in srgb, var(--method) 38%, var(--border));
      box-shadow: none;
    }
    .swagger-ui .opblock:not(.opblock-deprecated) .opblock-summary {
      border-color: color-mix(in srgb, var(--method) 28%, var(--border));
    }
    .swagger-ui .opblock:not(.opblock-deprecated) .opblock-summary-method {
      color: var(--method-ink);
      background: var(--method);
      text-shadow: none;
    }
    .swagger-ui .opblock:not(.opblock-deprecated) .tab-header .tab-item.active h4 span::after {
      background: var(--method);
    }
  </style>
</head>
<body>
  <a class="reference-skip" href="#main-content">Skip to API reference</a>
  <header class="reference-bar"><div>
    <img src="/oma-wordmark.svg" alt="Open Marketing Agency" width="88" height="26">
    <a href="/">Open workspace</a>
  </div></header>
  <main id="main-content" tabindex="-1">
    <div class="reference-heading">
      <h1>API reference</h1>
      <p>Explore account and tool endpoints, or view the OpenAPI specification in <a href="/openapi.json">JSON</a> or <a href="/openapi.yaml">YAML</a>.</p>
    </div>
    <div id="swagger-ui"></div>
  </main>
  <script src="/docs/swagger-ui-bundle.js"></script>
  <script>
    document.querySelector(".reference-skip").addEventListener("click", () => {
      requestAnimationFrame(() => document.getElementById("main-content").focus());
    });
    SwaggerUIBundle({ url: "/openapi.json", dom_id: "#swagger-ui", validatorUrl: null });
  </script>
</body>
</html>`;

export async function GET(_request: Request, { params }: { params: Promise<{ asset?: string[] }> }) {
  await connection();
  if (!loadSettings().docsEnabled) return new Response(null, { status: 404 });

  const { asset } = await params;
  if (!asset) return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });

  const [file] = asset;
  if (asset.length !== 1 || !Object.hasOwn(assets, file)) return new Response(null, { status: 404 });
  const content = await readFile(join(process.cwd(), "node_modules", "swagger-ui-dist", file), "utf8");
  return new Response(content, {
    headers: { "Content-Type": assets[file as keyof typeof assets], "X-Content-Type-Options": "nosniff" },
  });
}
