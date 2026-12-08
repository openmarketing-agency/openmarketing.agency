/** Chooses a provider and model from this installation's Hermes catalog, including account sign-in. */

"use client";

import { useCallback, useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { catalogRowFor, modelCatalog, type ModelCatalog, type ModelCatalogProvider, type SavedModel } from "@/lib/model-catalog";
import type { ProviderAuthStarted, ProviderAuthStatus } from "@/lib/provider-auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOptGroup, NativeSelectOption } from "@/components/ui/native-select";

export type PickerField = ComponentType<{ id: string; label: string; hint?: string; wide?: boolean; children: ReactNode }>;

/** The catalog loads after hydration; until then, and if the agent can't list providers, fields stay free text. */
export function useModelCatalog() {
  const [state, setState] = useState<{ catalog?: ModelCatalog; failed?: boolean }>({});
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/agent/model-catalog", { signal: controller.signal, cache: "no-store" })
      .then((response) => response.ok ? response.json() : Promise.reject(new Error(String(response.status))))
      .then((data) => {
        const parsed = modelCatalog.safeParse(data);
        setState(parsed.success ? { catalog: parsed.data } : { failed: true });
      })
      .catch(() => { if (!controller.signal.aborted) setState((previous) => ({ ...previous, failed: true })); });
    return () => controller.abort();
  }, [version]);
  const reload = useCallback(() => setVersion((value) => value + 1), []);
  return { ...state, reload };
}

/** Whether the chosen provider takes an API key; unknown providers keep the key field. */
export function pickerTakesKey(catalog: ModelCatalog | undefined, value: SavedModel) {
  const row = catalog && catalogRowFor(catalog, value);
  return !row || row.auth === "api_key";
}

const SAVED = "__saved";

export function ModelPicker({ idPrefix, catalog, failed, reload, value, onChange, Field, optional = false }: {
  idPrefix: string;
  catalog?: ModelCatalog;
  failed?: boolean;
  reload: () => void;
  value: SavedModel;
  onChange: (next: SavedModel) => void;
  Field: PickerField;
  /** Campaign overrides may leave every field blank to inherit the default agent's model. */
  optional?: boolean;
}) {
  const row = catalog ? catalogRowFor(catalog, value) : undefined;
  const named = catalog?.providers.filter((item) => item.provider !== "custom") ?? [];
  const custom = catalog?.providers.filter((item) => item.provider === "custom" && item.id !== "custom") ?? [];
  const generic = catalog?.providers.find((item) => item.id === "custom");
  const selected = row?.id ?? (value.provider || value.baseUrl ? SAVED : "");
  const required = !optional || Boolean(value.provider || value.baseUrl);
  const fromHermes = row && row.provider === "custom" && row.id !== "custom";
  const showBaseUrl = !catalog || !row || row.auth === "api_key" || row.auth === "keyless" || Boolean(value.baseUrl);
  const baseUrlRequired = !catalog ? value.provider === "custom" : Boolean(row?.needsBaseUrl);

  function choose(id: string) {
    if (id === SAVED) return;
    const next = catalog?.providers.find((item) => item.id === id);
    if (!next) return onChange({ provider: "", modelId: "", baseUrl: "" });
    const keepModel = !next.models.length || next.models.includes(value.modelId);
    onChange({ provider: next.provider, modelId: keepModel ? value.modelId : "", baseUrl: next.baseUrl });
  }

  const modelsId = `${idPrefix}-models`;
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
        <Input id={`${idPrefix}-model`} name="modelId" value={value.modelId} required={required}
          onChange={(event) => onChange({ ...value, modelId: event.target.value })}
          list={row?.models.length ? modelsId : undefined} maxLength={200}
          placeholder={row?.models[0] ?? (optional ? "model-id" : "deepseek/deepseek-v4.1-flash")} spellCheck={false} />
        {row && row.models.length > 0 && (
          <datalist id={modelsId}>{row.models.map((model) => <option key={model} value={model} />)}</datalist>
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
    </>
  );
}

function providerLabel(row: ModelCatalogProvider) {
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

/** Device-code sign-in: the provider shows a code to approve; the agent stores the credential. */
export function ProviderSignIn({ id, row, onChanged }: { id: string; row: ModelCatalogProvider; onChanged: () => void }) {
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
      if (result.status === "approved") onChanged();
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
