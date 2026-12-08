/** Configures the shared model and optional Composio router for the built-in agents. */

"use client";

import { useRouter } from "next/navigation";
import { useActionState, useCallback, useState, useTransition, type ReactNode } from "react";
import { saveStandaloneModelAction } from "@/app/actions/workspace";
import type { StandaloneModels } from "@/lib/server/agent-workspace";

import { Check } from "lucide-react";
import { CamofoxSettings } from "@/components/camofox-settings";
import { Cushion, logos } from "@/components/design-system";

import "./standalone-model-settings.css";

const providers = [
  ["openrouter", "OpenRouter"],
  ["openai-api", "OpenAI API"],
  ["openai-codex", "OpenAI Codex"],
  ["anthropic", "Anthropic"],
  ["gemini", "Google Gemini"],
  ["custom", "Custom OpenAI-compatible provider"],
];

const reasoningOptions = [
  ["", "Provider default"],
  ["none", "None"],
  ["minimal", "Minimal"],
  ["low", "Low"],
  ["medium", "Medium"],
  ["high", "High"],
  ["xhigh", "Extra high"],
  ["max", "Max"],
  ["ultra", "Ultra"],
] as const;

// Shown as the base URL placeholder for providers with a well-known endpoint.
const baseUrlExamples: Record<string, string> = {
  openrouter: "https://openrouter.ai/api/v1",
  "openai-api": "https://api.openai.com/v1",
};

/** One labelled control. A hint renders as `${id}-hint`, which the control references. */
function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="ds-field">
      <label htmlFor={id}>{label}</label>
      {children}
      {hint && <small id={id + "-hint"}>{hint}</small>}
    </div>
  );
}

const providerNames: Record<string, string> = { ...Object.fromEntries(providers), composio: "Composio" };

/** What a saved selection runs on: the provider's name and logo, and the model. */
function Mini({ label, provider, detail }: { label: string; provider: string; detail: string }) {
  const logo = logos[provider]?.src;
  return (
    <div className="ds-mini">
      <span>{label}</span>
      {/* eslint-disable-next-line @next/next/no-img-element -- a small SVG from the design system */}
      <b>{logo ? <img src={logo} alt="" /> : provider && <i className="ds-mini-blank" aria-hidden="true" />}{providerNames[provider] ?? (provider || "Not set up")}</b>
      <em>{detail}</em>
    </div>
  );
}

export function StandaloneModelSettings({ models, setup = false }: { models: StandaloneModels; setup?: boolean }) {
  const [result, action, pending] = useActionState(saveStandaloneModelAction.bind(null, setup), {});
  const router = useRouter();
  const [refreshing, startTransition] = useTransition();
  const [camofoxBusy, setCamofoxBusy] = useState(false);
  const [supersededRevision, setSupersededRevision] = useState<string>();
  const actionRevision = result.models?.revision;
  const reloadModels = useCallback(() => {
    // Camofox changes the same profile files, so the previous model action's revision is stale.
    setSupersededRevision(actionRevision);
    startTransition(() => router.refresh());
  }, [actionRevision, router]);
  const current = actionRevision !== supersededRevision ? result.models ?? models : models;
  const [provider, setProvider] = useState(models.default.provider || models.maintenance.provider);
  const [modelId, setModelId] = useState(models.default.modelId || models.maintenance.modelId);
  const [baseUrl, setBaseUrl] = useState(models.default.baseUrl || models.maintenance.baseUrl);
  const [reasoningEffort, setReasoningEffort] = useState<string>(models.default.reasoningEffort);
  const [composioUrl, setComposioUrl] = useState(models.composioUrl);
  // A saved key stays in the profile; ask again only for a new or changed URL.
  const composioKeyRequired = Boolean(composioUrl.trim()) && !(current.hasComposioKey && composioUrl.trim() === current.composioUrl);
  const composioHost = URL.parse(current.composioUrl);
  return (
    <form action={action} className="ds-group settings-agents" aria-label="Agent settings">
      <input type="hidden" name="revision" value={current.revision} />
      {/* In setup the page heading already names this form. */}
      {!setup && (
        <section className="ds-panel ds-section" aria-labelledby="standalone-model-heading">
          <h3 id="standalone-model-heading">Default and maintenance agents</h3>
          <p className="ds-lead">The model your agents think with, and the one that keeps things tidy in the background.</p>
          <div className="ds-three" aria-label="Current agent models">
            <Mini label="Default" provider={current.default.provider} detail={current.default.modelId || "No model selected"} />
            <Mini label="Maintenance" provider={current.maintenance.provider} detail={current.maintenance.modelId || "No model selected"} />
            <Mini label="Tools" provider={current.composioUrl ? "composio" : ""}
              detail={composioHost ? composioHost.host + composioHost.pathname.replace(/\/$/, "") : "Composio isn’t set up"} />
          </div>
        </section>
      )}
      <fieldset className="ds-panel ds-section" disabled={pending}>
        <legend className="sr-only">Model</legend>
        <h3 aria-hidden="true">Model</h3>
        <p className="ds-lead">Agents use this provider, model and key.{setup ? "" : " Leave the key blank to keep the saved one."}</p>
        <div className="ds-two">
          <Field id="standalone-provider" label="Provider">
            <input className="ds-input" id="standalone-provider" name="provider" list="standalone-providers" value={provider}
              onChange={(event) => {
                const next = event.target.value;
                if (next !== models.default.provider) setBaseUrl("");
                setProvider(next);
              }} maxLength={80} placeholder="openrouter" required spellCheck={false} />
            <datalist id="standalone-providers">
              {providers.filter(([id]) => !setup || id !== "openai-codex")
                .map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </datalist>
          </Field>
          <Field id="standalone-model" label="Model ID">
            <input className="ds-input" id="standalone-model" name="modelId" value={modelId} onChange={(event) => setModelId(event.target.value)}
              maxLength={200} placeholder="deepseek/deepseek-v4.1-flash" required spellCheck={false} />
          </Field>
        </div>
        <Field id="standalone-base-url" label="Provider base URL">
          <input className="ds-input" id="standalone-base-url" name="baseUrl" type="url" value={baseUrl}
            onChange={(event) => setBaseUrl(event.target.value)} placeholder={baseUrlExamples[provider] ?? "https://provider.example.com/v1"}
            maxLength={2048} required />
        </Field>
        <div className="ds-two">
          <Field id="standalone-model-key" label="Provider API key" hint={setup ? undefined : "Saved. Leave blank to keep it."}>
            <input className="ds-input" id="standalone-model-key" name="modelKey" type="password" autoComplete="new-password"
              maxLength={4096} required={setup} aria-describedby={setup ? undefined : "standalone-model-key-hint"}
              placeholder={setup ? undefined : "••••••••••••"} />
          </Field>
          <Field id="standalone-reasoning" label="Reasoning effort">
            <select className="ds-input" id="standalone-reasoning" name="reasoningEffort"
              value={reasoningEffort} onChange={(event) => setReasoningEffort(event.target.value)}>
              {reasoningOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </Field>
        </div>
      </fieldset>
      <fieldset className="ds-panel ds-section" disabled={pending}>
        <legend className="sr-only">Composio tools (optional)</legend>
        <h3 aria-hidden="true">Composio tools <small>optional</small></h3>
        <p className="ds-lead">
          Lets agents use apps like Gmail or Notion through Composio. Skip it if you only use apps on this host or approved
          external MCPs.
        </p>
        <div className="ds-two">
          <Field id="composio-key" label="Composio API key"
            hint={current.hasComposioKey ? "Leave both blank to keep what’s saved." : "Add your Composio consumer API key."}>
            <input className="ds-input" id="composio-key" name="composioKey" type="password" autoComplete="new-password"
              placeholder={current.hasComposioKey ? "••••••••" : undefined}
              maxLength={4096} required={composioKeyRequired} aria-describedby="composio-key-hint" />
          </Field>
          <Field id="composio-url" label="MCP endpoint">
            <input className="ds-input" id="composio-url" name="composioUrl" type="url" value={composioUrl}
              onChange={(event) => setComposioUrl(event.target.value)} placeholder="https://connect.composio.dev/mcp"
              maxLength={2048} spellCheck={false} />
          </Field>
        </div>
      </fieldset>
      <CamofoxSettings blocked={pending || refreshing} onBusy={setCamofoxBusy} onSettled={reloadModels} />
      <div className="ds-savebar">
        {result.error && <p className="ds-problem" role="alert">{result.error}</p>}
        {result.models && !result.error && !pending && <p className="ds-saved" role="status"><Check size={15} strokeWidth={3} aria-hidden="true" />Saved to both agents</p>}
        <Cushion type="submit" tone="navy" size="control" disabled={pending || camofoxBusy || refreshing}>
          {pending ? "Syncing both agents…" : setup ? "Sync and continue" : "Save changes"}
        </Cushion>
      </div>
    </form>
  );
}
