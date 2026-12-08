/** Configures the shared model and optional Composio router for the built-in agents. */

"use client";

import { useRouter } from "next/navigation";
import { useActionState, useCallback, useState, useTransition, type ReactNode } from "react";
import { saveStandaloneModelAction } from "@/app/actions/workspace";
import type { StandaloneModels } from "@/lib/server/agent-workspace";

import "./standalone-model-settings.css";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { CamofoxSettings } from "@/components/camofox-settings";
import { keyFieldLabel, ModelPicker, pickerTakesKey, useModelCatalog } from "@/components/model-picker";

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

/** One labelled control. A hint renders as `${id}-hint`, which the control references. */
function Field({ id, label, hint, wide = false, children }: {
  id: string; label: string; hint?: string; wide?: boolean; children: ReactNode;
}) {
  return (
    <div className="standalone-model-field" data-wide={wide || undefined}>
      <label htmlFor={id}>{label}</label>
      {children}
      {hint && <p className="standalone-model-hint" id={id + "-hint"}>{hint}</p>}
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
  const [selection, setSelection] = useState({
    provider: models.default.provider || models.maintenance.provider,
    modelId: models.default.modelId || models.maintenance.modelId,
    baseUrl: models.default.baseUrl || models.maintenance.baseUrl,
  });
  const { catalog, failed, reload, refreshing: refreshingModels } = useModelCatalog();
  const takesKey = pickerTakesKey(catalog, selection);
  const [reasoningEffort, setReasoningEffort] = useState<string>(models.default.reasoningEffort);
  const [composioUrl, setComposioUrl] = useState(models.composioUrl);
  // A saved key stays in the profile; ask again only for a new or changed URL.
  const composioKeyRequired = Boolean(composioUrl.trim()) && !(current.hasComposioKey && composioUrl.trim() === current.composioUrl);
  return (
    <section aria-labelledby={setup ? undefined : "standalone-model-heading"} aria-label={setup ? "Agent settings" : undefined}>
      {/* In setup the page heading already names this form, and its sections are titled. */}
      {!setup && <h2 id="standalone-model-heading">Default and maintenance agents</h2>}
      {!setup && (
        <dl className="standalone-model-summary" aria-label="Current agent models">
          {(["default", "maintenance"] as const).map((agent) => (
            <div key={agent}>
              <dt>{agent === "default" ? "Default" : "Maintenance"}</dt>
              <dd>{current[agent].provider && <>{current[agent].provider} · </>}
                {current[agent].modelId || "No model selected"}</dd>
            </div>
          ))}
          <div>
            <dt>Composio</dt>
            <dd>{current.composioUrl || "Not set up"}</dd>
          </div>
        </dl>
      )}
      <form action={action} className="standalone-model-form">
        <input type="hidden" name="revision" value={current.revision} />
        <fieldset className="standalone-model-section" disabled={pending}>
          <legend>Model</legend>
          <p className="standalone-model-intro">Both agents use this provider, model, and key.</p>
          <div className="standalone-model-grid">
            <ModelPicker idPrefix="standalone" catalog={catalog} failed={failed} reload={reload} refreshing={refreshingModels}
              value={selection} onChange={setSelection} Field={Field} />
            {takesKey ? (
              <Field id="standalone-model-key" label={keyFieldLabel(catalog, selection, "Provider API key")}
                hint={setup ? undefined : "Leave blank to keep the saved key."}>
                <Input id="standalone-model-key" name="modelKey" type="password" autoComplete="new-password"
                  maxLength={4096} required={setup} aria-describedby={setup ? undefined : "standalone-model-key-hint"} />
              </Field>
            ) : <input type="hidden" name="modelKey" value="" />}
            <Field id="standalone-reasoning" label="Reasoning effort">
              <NativeSelect id="standalone-reasoning" name="reasoningEffort"
                value={reasoningEffort} onChange={(event) => setReasoningEffort(event.target.value)}>
                {reasoningOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </NativeSelect>
            </Field>
          </div>
        </fieldset>
        <fieldset className="standalone-model-section" disabled={pending}>
          <legend>Composio tools (optional)</legend>
          <p className="standalone-model-intro">
            Skip this for local apps or approved external MCP endpoints. Leaving both fields blank keeps any saved router.
          </p>
          <div className="standalone-model-grid">
            <Field id="composio-url" label="MCP URL" wide={!setup}>
              <Input id="composio-url" name="composioUrl" type="url" value={composioUrl}
                onChange={(event) => setComposioUrl(event.target.value)} placeholder="https://connect.composio.dev/mcp"
                maxLength={2048} spellCheck={false} />
            </Field>
            <Field id="composio-key" label="API key" wide={!setup}
              hint={current.hasComposioKey ? "A key is saved. Leave blank to keep it." : "Add your Composio consumer API key."}>
              <Input id="composio-key" name="composioKey" type="password" autoComplete="new-password"
                maxLength={4096} required={composioKeyRequired} aria-describedby="composio-key-hint" />
            </Field>
          </div>
        </fieldset>
        <CamofoxSettings blocked={pending || refreshing} onBusy={setCamofoxBusy} onSettled={reloadModels} />
        <div className="standalone-model-footer">
          <Button type="submit" disabled={pending || camofoxBusy || refreshing}>
            {pending ? "Syncing both agents…" : setup ? "Sync and continue" : "Save and sync"}
          </Button>
          {result.error && <p className="form-error" role="alert">{result.error}</p>}
          {result.models && !result.error && !pending && <p role="status">Settings synced to both agents.</p>}
        </div>
      </form>
    </section>
  );
}
