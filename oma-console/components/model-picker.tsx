/** Chooses a provider and model from this installation's Hermes catalog, including account sign-in. */

"use client";

import { useCallback, useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { catalogRowFor, modelCatalog, type ModelCatalog, type ModelCatalogProvider, type SavedModel } from "@/lib/model-catalog";
import type { ProviderAuthStarted, ProviderAuthStatus } from "@/lib/provider-auth";
import { Button } from "@/components/ui/button";
import { ClaudeSubscriptionGuide } from "@/components/claude-subscription";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOptGroup, NativeSelectOption } from "@/components/ui/native-select";

export type PickerField = ComponentType<{ id: string; label: string; hint?: string; wide?: boolean; children: ReactNode }>;

/** The catalog loads after hydration; until then, and if the agent can't list providers, fields stay free text.
 *  `reload(true)` has the agent rediscover models live, e.g. right after an account sign-in. */
export function useModelCatalog() {
  const [state, setState] = useState<{ catalog?: ModelCatalog; failed?: boolean }>({});
  const [request, setRequest] = useState({ version: 0, refresh: false });
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/agent/model-catalog${request.refresh ? "?refresh=1" : ""}`, { signal: controller.signal, cache: "no-store" })
      .then((response) => response.ok ? response.json() : Promise.reject(new Error(String(response.status))))
      .then((data) => {
        const parsed = modelCatalog.safeParse(data);
        setState(parsed.success ? { catalog: parsed.data } : { failed: true });
      })
      .catch(() => { if (!controller.signal.aborted) setState((previous) => ({ ...previous, failed: true })); })
      .finally(() => { if (!controller.signal.aborted) setRefreshing(false); });
    return () => controller.abort();
  }, [request]);
  const reload = useCallback((refresh = false) => {
    if (refresh) setRefreshing(true);
    setRequest((value) => ({ version: value.version + 1, refresh }));
  }, []);
  return { ...state, reload, refreshing };
}

/** Whether the chosen provider takes an API key; unknown providers keep the key field. */
export function pickerTakesKey(catalog: ModelCatalog | undefined, value: SavedModel) {
  const row = catalog && catalogRowFor(catalog, value);
  return !row || row.auth === "api_key";
}

/** Anthropic's key field also takes a Claude Code setup-token, which Hermes sends as subscription OAuth.
 *  Only on Anthropic's own endpoint: a gateway base URL would receive the token as an API key. */
export function acceptsClaudeToken(row: ModelCatalogProvider | undefined, baseUrl = "") {
  if (row?.id !== "anthropic") return false;
  if (!baseUrl.trim()) return true;
  try {
    return new URL(baseUrl).hostname === "api.anthropic.com";
  } catch {
    return false;
  }
}

/** The key field's label: Anthropic names the Claude token it also accepts. */
export function keyFieldLabel(catalog: ModelCatalog | undefined, value: SavedModel, apiKeyLabel: string) {
  return acceptsClaudeToken(catalog && catalogRowFor(catalog, value), value.baseUrl) ? "API key or Claude token" : apiKeyLabel;
}

const SAVED = "__saved";
const OTHER = "__other";

export function ModelPicker({ idPrefix, catalog, failed, reload, refreshing = false, value, onChange, Field, optional = false }: {
  idPrefix: string;
  catalog?: ModelCatalog;
  failed?: boolean;
  /** `true` rediscovers models live instead of reading the agent's cache. */
  reload: (refresh?: boolean) => void;
  refreshing?: boolean;
  value: SavedModel;
  onChange: (next: SavedModel) => void;
  Field: PickerField;
  /** Campaign overrides may leave every field blank to inherit the default agent's model. */
  optional?: boolean;
}) {
  const row = catalog ? catalogRowFor(catalog, value) : undefined;
  // Every listed model shows in a select; a saved ID the list lacks, or "Other", keeps free text.
  const listed = row?.models ?? [];
  const [customModel, setCustomModel] = useState(false);
  const otherModel = customModel || (Boolean(value.modelId) && !listed.includes(value.modelId));
  const named = catalog?.providers.filter((item) => item.provider !== "custom") ?? [];
  const custom = catalog?.providers.filter((item) => item.provider === "custom" && item.id !== "custom") ?? [];
  const generic = catalog?.providers.find((item) => item.id === "custom");
  const selected = row?.id ?? (value.provider || value.baseUrl ? SAVED : "");
  const required = !optional || Boolean(value.provider || value.baseUrl);
  const fromHermes = row && row.provider === "custom" && row.id !== "custom";
  // Named providers use their standard endpoint; a saved URL stays visible so saving doesn't silently drop it.
  // While the catalog loads, predict its answer so the field doesn't flash in and out on refresh.
  const showBaseUrl = Boolean(value.baseUrl) || (catalog
    ? (row ? row.provider === "custom" : selected === SAVED)
    : Boolean(failed) || value.provider === "custom");
  const baseUrlRequired = !catalog ? value.provider === "custom" : Boolean(row?.needsBaseUrl);

  function choose(id: string) {
    if (id === SAVED) return;
    setCustomModel(false);
    const next = catalog?.providers.find((item) => item.id === id);
    if (!next) return onChange({ provider: "", modelId: "", baseUrl: "" });
    const keepModel = !next.models.length || next.models.includes(value.modelId);
    onChange({ provider: next.provider, modelId: keepModel ? value.modelId : "", baseUrl: next.baseUrl });
  }

  function pickModel(model: string) {
    setCustomModel(model === OTHER);
    if (model !== OTHER) onChange({ ...value, modelId: model });
  }

  return (
    <>
      <Field id={`${idPrefix}-provider`} label="Provider"
        hint={failed ? "Couldn’t load the agent’s provider list. Enter a Hermes provider ID." : undefined}>
        {catalog ? (
          <>
            <NativeSelect id={`${idPrefix}-provider`} value={selected} required={!optional}
              onChange={(event) => choose(event.target.value)}>
              {(optional || !selected) && <NativeSelectOption value="">{optional ? "Default agent model" : "Choose a provider"}</NativeSelectOption>}
              {selected === SAVED && <NativeSelectOption value={SAVED}>{value.provider || "Custom endpoint"} (current)</NativeSelectOption>}
              <NativeSelectOptGroup label="Providers">
                {named.map((item) => <NativeSelectOption key={item.id} value={item.id}>{providerLabel(item)}</NativeSelectOption>)}
              </NativeSelectOptGroup>
              {custom.length > 0 && (
                <NativeSelectOptGroup label="Hermes custom providers">
                  {custom.map((item) => <NativeSelectOption key={item.id} value={item.id}>{item.name}</NativeSelectOption>)}
                </NativeSelectOptGroup>
              )}
              {generic && <NativeSelectOption value={generic.id}>{generic.name}</NativeSelectOption>}
            </NativeSelect>
            <input type="hidden" name="provider" value={value.provider} />
          </>
        ) : (
          <Input id={`${idPrefix}-provider`} name="provider" value={value.provider} required={!optional}
            onChange={(event) => onChange({ ...value, provider: event.target.value })}
            aria-describedby={failed ? `${idPrefix}-provider-hint` : undefined}
            maxLength={80} placeholder={optional ? "custom" : "openrouter"} spellCheck={false} />
        )}
      </Field>
      <Field id={`${idPrefix}-model`} label="Model ID">
        {listed.length > 0 ? (
          <>
            <NativeSelect id={`${idPrefix}-model`} value={otherModel ? OTHER : value.modelId} required={required}
              onChange={(event) => pickModel(event.target.value)}>
              {(optional || !value.modelId) && !otherModel && (
                <NativeSelectOption value="">{required ? "Choose a model" : "Default agent model"}</NativeSelectOption>
              )}
              {listed.map((model) => <NativeSelectOption key={model} value={model}>{model}</NativeSelectOption>)}
              <NativeSelectOption value={OTHER}>Other model ID…</NativeSelectOption>
            </NativeSelect>
            {otherModel ? (
              <Input id={`${idPrefix}-model-other`} name="modelId" value={value.modelId} required={required}
                className="model-other"
                aria-label="Other model ID" onChange={(event) => onChange({ ...value, modelId: event.target.value })}
                maxLength={200} placeholder={listed[0]} spellCheck={false} autoFocus={!value.modelId} />
            ) : <input type="hidden" name="modelId" value={value.modelId} />}
          </>
        ) : (
          <Input id={`${idPrefix}-model`} name="modelId" value={value.modelId} required={required}
            onChange={(event) => onChange({ ...value, modelId: event.target.value })} maxLength={200}
            placeholder={optional ? "model-id" : "deepseek/deepseek-v4.1-flash"} spellCheck={false} />
        )}
        {row && row.provider !== "custom" && (
          <Button type="button" variant="link" size="sm" className="model-refresh" onClick={() => reload(true)}
            disabled={refreshing}>{refreshing ? "Refreshing models…" : "Refresh models"}</Button>
        )}
      </Field>
      {showBaseUrl ? (
        <Field id={`${idPrefix}-base-url`} label="Provider base URL" wide
          hint={fromHermes ? `From the Hermes custom provider “${row.name}”.`
            : baseUrlRequired ? undefined : "Optional. Leave blank for the provider’s standard endpoint."}>
          <Input id={`${idPrefix}-base-url`} name="baseUrl" type="url" value={value.baseUrl} required={baseUrlRequired}
            readOnly={fromHermes} onChange={(event) => onChange({ ...value, baseUrl: event.target.value })}
            aria-describedby={fromHermes || !baseUrlRequired ? `${idPrefix}-base-url-hint` : undefined}
            placeholder="https://provider.example.com/v1" maxLength={2048} />
        </Field>
      ) : <input type="hidden" name="baseUrl" value="" />}
      {row && (row.auth === "account" || row.auth === "unsupported") && (
        <Field id={`${idPrefix}-sign-in`} label="Account" wide>
          <ProviderSignIn id={`${idPrefix}-sign-in`} row={row} onChanged={reload} />
        </Field>
      )}
      {acceptsClaudeToken(row, value.baseUrl) && (
        <Field id={`${idPrefix}-claude`} label="Claude subscription (optional)" wide>
          <ClaudeSubscriptionGuide id={`${idPrefix}-claude`} />
        </Field>
      )}
    </>
  );
}

function providerLabel(row: ModelCatalogProvider) {
  if (row.id === "anthropic") return `${row.name} · API key or Claude subscription`;
  if (row.auth === "account") return `${row.name} · ${row.signedIn ? "signed in" : "account sign-in"}`;
  return row.auth === "unsupported" ? `${row.name} · sign in on the agent host` : row.name;
}

async function providerAuth<T>(body: object): Promise<T> {
  const response = await fetch("/api/agent/provider-auth", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof data?.error === "string" ? data.error : "Sign-in failed. Try again.");
  return data as T;
}

/** Device-code sign-in: the provider shows a code to approve; the agent stores the credential.
 *  An approval reloads the catalog live, so models only the account can see appear at once. */
export function ProviderSignIn({ id, row, onChanged }: {
  id: string; row: ModelCatalogProvider; onChanged: (refresh?: boolean) => void;
}) {
  const [session, setSession] = useState<ProviderAuthStarted>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  // Each sign-in gets a ticket; cancelling or unmounting retires it so a late poll result is ignored.
  const ticket = useRef(0);
  useEffect(() => () => { ticket.current += 1; }, []);

  async function waitForApproval(started: ProviderAuthStarted, mine: number) {
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, started.pollInterval * 1000));
      if (ticket.current !== mine) return;
      let result: ProviderAuthStatus;
      try {
        result = await providerAuth<ProviderAuthStatus>({ action: "poll", provider: row.id, sessionId: started.sessionId });
      } catch (error) {
        result = { status: "error", message: error instanceof Error ? error.message : "Sign-in failed. Try again." };
      }
      if (ticket.current !== mine) return;
      if (result.status === "pending") continue;
      setSession(undefined);
      setMessage(result.status === "approved" ? "" : result.message);
      if (result.status === "approved") onChanged(true);
      return;
    }
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    try {
      await action();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Sign-in failed. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const start = () => run(async () => {
    const started = await providerAuth<ProviderAuthStarted>({ action: "start", provider: row.id });
    setSession(started);
    void waitForApproval(started, ++ticket.current);
  });
  const cancel = () => run(async () => {
    ticket.current += 1;
    if (session) await providerAuth({ action: "cancel", sessionId: session.sessionId });
    setSession(undefined);
  });
  const signOut = () => run(async () => {
    await providerAuth({ action: "disconnect", provider: row.id });
    onChanged();
  });

  if (row.auth === "unsupported") {
    return <p className="model-sign-in" id={id}>{row.name} needs a sign-in Console can’t start. Choose another provider.</p>;
  }
  return (
    <div className="model-sign-in" id={id} aria-live="polite">
      {session ? (
        <>
          <p>Open <a href={session.verificationUrl} target="_blank" rel="noopener noreferrer">{row.name} sign-in</a>
            {session.userCode && <> and enter <code>{session.userCode}</code></>}. This page updates when you approve.</p>
          <Button type="button" variant="outline" onClick={cancel} disabled={busy}>Cancel</Button>
        </>
      ) : row.signedIn ? (
        <>
          <p>Signed in. Both agents and campaign overrides use this account.</p>
          {row.canSignIn && <Button type="button" variant="outline" onClick={signOut} disabled={busy}>Sign out</Button>}
        </>
      ) : (
        <>
          <p>Sign in to {row.name} with your account; no API key is needed.</p>
          <Button type="button" onClick={start} disabled={busy || !row.canSignIn}>{busy ? "Starting…" : "Sign in"}</Button>
        </>
      )}
      {message && <p className="form-error" role="alert">{message}</p>}
    </div>
  );
}
