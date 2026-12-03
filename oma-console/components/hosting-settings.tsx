"use client";

import Link from "next/link";
import { useEffect, useState, type ComponentProps, type FormEvent } from "react";
import { z } from "zod";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CloudflareDashboardLink } from "./cloudflare-dashboard-link";

const modeNames = {
  local: "Private only",
  "public-http": "Public HTTP",
  direct: "Direct HTTPS",
  external: "External reverse proxy",
  tunnel: "Tunnel — your Cloudflare",
  "managed-tunnel": "Managed tunnel — hosting controller",
} as const;

const hostingInputMode = z.enum(["local", "direct", "external", "tunnel", "managed-tunnel"]);
const statusSchema = z.object({
  mode: z.enum([...hostingInputMode.options, "public-http"]),
  consoleUrl: z.string(),
  managed: z.boolean(),
  applied: z.boolean(),
  acmeEmail: z.string().optional(),
  bindAddress: z.string().optional(),
  httpPort: z.number().optional(),
  trustedProxyIps: z.array(z.string()).optional(),
  origin: z.string().optional(),
  connectorState: z.string().optional(),
  provisioningUrl: z.string().optional(),
  canResume: z.boolean().optional(),
  transition: z.object({ state: z.enum(["applying", "pending", "live", "failed"]), message: z.string().optional() }).optional(),
});
type HostingStatus = z.infer<typeof statusSchema>;
const changeSchema = statusSchema.extend({ mode: hostingInputMode, appDomains: z.array(z.string()), dnsRequired: z.boolean() });
type HostingChange = z.infer<typeof changeSchema>;
type StandardInputs = Pick<HostingStatus, "acmeEmail" | "bindAddress" | "httpPort" | "trustedProxyIps"> & {
  mode: "local" | "direct" | "external";
  consoleUrl?: string;
};
type TunnelInputs = { mode: "tunnel"; consoleUrl: string };
type ManagedInputs = { mode: "managed-tunnel"; provisioningUrl: string; installationId: string };
type HostingInputs = StandardInputs | TunnelInputs | ManagedInputs;
type HostingInputMode = HostingInputs["mode"];
type HostingPlan = { inputs: HostingInputs; result: HostingChange };
type ResumeRequest = { mode: "managed-tunnel"; action: "resume" };
type HostingUpdate = (HostingInputs & { action: "plan" }) | (StandardInputs & { action: "apply" }) |
  (TunnelInputs & { action: "apply"; connectorToken: string }) | (ManagedInputs & { action: "apply"; enrollmentToken: string }) | ResumeRequest;
type PasswordField = Pick<HTMLInputElement, "value">;
const tunnelCredential = {
  tunnel: { name: "connectorToken", label: "Cloudflare connector token", maxLength: 16384, hint: "Use the token for this tunnel’s connector, not a Cloudflare management API token." },
  "managed-tunnel": { name: "enrollmentToken", label: "One-time enrollment token", maxLength: 4096, hint: "Use the enrollment token your hosting controller issued for this installation ID." },
} as const;

const loadFailure = "Could not load hosting settings. Make sure the OMA host is available and try again.";
const planFailure = "Could not preview the hosting change. Check the settings and try again.";
const applyFailure = "Could not confirm the hosting change. Check status before trying again. Use private access if this address stops responding.";
const errorSchema = z.object({ error: z.string().min(1) });

export function requestHosting(update?: undefined, signal?: AbortSignal): Promise<HostingStatus>;
export function requestHosting(update: HostingUpdate): Promise<HostingChange>;
export async function requestHosting(update?: HostingUpdate, signal?: AbortSignal) {
  const sendsCredential = update?.action === "apply" && (update.mode === "tunnel" || update.mode === "managed-tunnel");
  const response = await fetch("/api/settings/hosting", {
    credentials: "same-origin", cache: "no-store", redirect: "error", signal,
    ...(update ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(update) } : { method: "GET" }),
  }).catch(() => null);
  const body: unknown = await response?.json().catch(() => null);
  if (response?.ok) {
    const result = (update ? changeSchema : statusSchema).safeParse(body);
    if (result.success) return result.data;
  } else if (!sendsCredential) {
    const failure = errorSchema.safeParse(body);
    if (failure.success) throw new Error(failure.data.error);
  }
  throw new Error(!update ? loadFailure : update.action === "plan" ? planFailure : applyFailure);
}

export async function planHosting(values: HostingInputs): Promise<HostingPlan> {
  // Keep only public setup fields, even if a caller passes extra properties.
  const inputs = values.mode === "tunnel" ? { mode: values.mode, consoleUrl: values.consoleUrl } :
    values.mode === "managed-tunnel" ? { mode: values.mode, provisioningUrl: values.provisioningUrl, installationId: values.installationId } : values;
  const result = await requestHosting({ ...inputs, action: "plan" });
  const changedController = inputs.mode === "managed-tunnel" && result.provisioningUrl !== undefined &&
    httpsOrigin(result.provisioningUrl) !== inputs.provisioningUrl;
  if (result.mode !== inputs.mode || result.managed || changedController || result.transition?.state === "applying") {
    throw new Error("Hosting changed before the preview was ready. Check hosting status and try again.");
  }
  return { inputs, result };
}

export async function applyHosting(plan: HostingPlan, field?: PasswordField): Promise<HostingChange> {
  const { inputs } = plan;
  if (inputs.mode !== "tunnel" && inputs.mode !== "managed-tunnel") return requestHosting({ ...inputs, action: "apply" });
  const token = field?.value;
  if (field) field.value = "";
  if (!token) throw new Error(`Enter the ${tunnelCredential[inputs.mode].label.toLowerCase()} before applying.`);
  if (inputs.mode === "tunnel") return requestHosting({ mode: "tunnel", consoleUrl: inputs.consoleUrl, action: "apply", connectorToken: token });
  return requestHosting({ mode: "managed-tunnel", provisioningUrl: inputs.provisioningUrl, installationId: inputs.installationId, action: "apply", enrollmentToken: token });
}

export function resumeProvisioning(): Promise<HostingChange> {
  return requestHosting({ mode: "managed-tunnel", action: "resume" });
}

const modeSelectClass = "h-11 w-full rounded-md border border-input bg-card px-3 text-base md:text-sm";

const cloudflareDnsHelp: Record<HostingStatus["mode"], string> = {
  local: "Private only does not need public DNS. Use Cloudflare DNS Records only for domains you manage separately.",
  "public-http": "Public HTTP does not require public DNS. Use Cloudflare DNS Records only for domains you manage separately.",
  direct: "If Cloudflare hosts your domain, select its zone and add a record for the Console hostname pointing to this server’s public ingress.",
  external: "If Cloudflare hosts your domain, select its zone and point the Console hostname to your public reverse proxy, not the private OMA listener.",
  tunnel: "A published application route creates its DNS record in Cloudflare. Use DNS Records to check that record, not to set up the route itself.",
  "managed-tunnel": "The hosting controller manages DNS for the assigned Console hostname. Use Cloudflare DNS Records only for domains you manage separately.",
};

function CloudflareRoute({ consoleUrl, origin }: { consoleUrl: string; origin?: string }) {
  const hostname = URL.parse(consoleUrl)?.hostname;
  return <div className="grid justify-items-start gap-2">
    <p>In Cloudflare, select your tunnel, then choose <strong>Routes → Add route → Published application</strong>.</p>
    <dl className="grid gap-1">
      {hostname && <div><dt className="inline font-medium">Hostname: </dt><dd className="inline break-all"><code>{hostname}</code></dd></div>}
      <div><dt className="inline font-medium">Service URL: </dt><dd className="inline break-all">{origin ? <code>{origin}</code> : "Use the private origin shown after applying."}</dd></div>
    </dl>
    <p>Leave the HTTP Host Header override unset to preserve the original Host. Do not expose the origin directly.</p>
    <p>Cloudflare creates the DNS record when you save the route.</p>
    <CloudflareDashboardLink page="tunnels" />
  </div>;
}

function HostingStatusView({ status }: { status: HostingStatus }) {
  const { applied, consoleUrl, mode, transition } = status;
  const privateManaged = mode === "managed-tunnel" && URL.parse(consoleUrl)?.protocol !== "https:";
  const label = privateManaged && transition?.state !== "applying" && transition?.state !== "failed" ? "Pending publication" : transition ? {
    applying: "Applying hosting changes",
    pending: "Pending verification",
    live: !applied ? "Pending apply" : mode === "local" ? "Private access verified" : "Live",
    failed: "Hosting change failed",
  }[transition.state] : applied ? mode === "local" ? "Applied" : "Applied; public reachability not verified" : "Pending apply";
  const waiting = transition?.state === "applying" || (transition?.state === "pending" && !applied);
  const checkPublic = !privateManaged && mode !== "local" && mode !== "public-http" && applied && (!transition || transition.state === "pending");

  return <div className="grid gap-1 text-sm" role="status">
    <p>{modeNames[mode]} · {label}</p>
    <p>{privateManaged ? "Private recovery address" : "Console address"}: <strong className="break-all">{consoleUrl}</strong></p>
    {mode === "public-http" && <p className="text-muted-foreground">Public HTTP is unencrypted and can only be enabled from the OMA CLI.</p>}
    {privateManaged && <p className="text-muted-foreground">The assigned Console URL is not published yet. Continue using private recovery.</p>}
    {status.connectorState && <p>Connector status: <strong>{status.connectorState}</strong></p>}
    {transition?.message && <p className="break-words text-muted-foreground">{transition.message}</p>}
    {waiting && <p className="text-muted-foreground">Check status again after the host is ready. If this page stops responding, use private recovery.</p>}
    {checkPublic && <p className="text-muted-foreground">From a different network, verify DNS, a valid HTTPS certificate, and that the address serves the expected Console before signing in.</p>}
  </div>;
}

function HostingInput({ label, name, hint, ...props }: ComponentProps<typeof Input> & { label: string; name: string; hint?: string }) {
  const id = `hosting-${name}`;
  return <div className="grid gap-1.5">
    <label className="text-sm font-medium" htmlFor={id}>{label}</label>
    <Input name={name} id={id} aria-describedby={hint ? `${id}-hint` : undefined} autoComplete="off" spellCheck={false} {...props} />
    {hint && <p id={`${id}-hint`} className="text-sm text-muted-foreground">{hint}</p>}
  </div>;
}

function httpsOrigin(value?: string) {
  if (!value || !/^https:\/\/[^\s/@?#\\]+\/?$/i.test(value)) return;
  const url = URL.parse(value);
  if (url?.protocol === "https:") return url.origin;
}

const trustedControllerHelp = "Ask your host administrator to set hosting.trustedProvisioningUrl to the trusted controller origin (HTTPS), then check status again.";

export function HostingModeFields({ mode, status }: { mode: HostingInputMode; status: HostingStatus }) {
  if (mode === "local") return <p className="text-sm text-muted-foreground">Keep the Console on its private loopback address. Access it from the host or through SSH port forwarding.</p>;
  if (mode === "managed-tunnel") {
    const trustedOrigin = httpsOrigin(status.provisioningUrl);
    if (!trustedOrigin) return <p className="text-sm text-muted-foreground">{trustedControllerHelp}</p>;
    return <>
      <HostingInput label="Provisioning URL" name="provisioningUrl" type="url" required maxLength={2048} autoCapitalize="none"
        defaultValue={trustedOrigin} hint="Confirm the trusted HTTPS origin of your hosting controller. This is not the Console URL." />
      <HostingInput label="Installation ID" name="installationId" required maxLength={128} autoCapitalize="none"
        hint="Enter the installation ID reserved by your hosting controller. You’ll enter its one-time enrollment token only when applying." />
    </>;
  }
  const current = status.mode === mode ? status : undefined;
  const consoleUrl = <HostingInput label="Console URL" name="consoleUrl" type="url" required maxLength={512} autoCapitalize="none"
      defaultValue={status.mode !== "local" && status.consoleUrl.startsWith("https://") ? status.consoleUrl : ""} placeholder="https://console.example.com"
      hint="Enter the public HTTPS origin only, without a path, query, credentials, or fragment." />;
  if (mode === "tunnel") return <>
    {consoleUrl}
    <p className="text-sm text-muted-foreground">Create a remotely managed tunnel in your Cloudflare account. Have its connector token ready; you’ll enter it only when applying.</p>
    <div><CloudflareDashboardLink page="tunnels" /></div>
  </>;
  return <>
    {consoleUrl}
    {mode === "direct" ?
      <HostingInput label="ACME contact email" name="acmeEmail" type="email" required maxLength={254} defaultValue={current?.acmeEmail}
        hint="OMA’s ingress uses this email when obtaining HTTPS certificates." /> :
      <HostingInput label="Trusted proxy IPs or CIDRs" name="trustedProxyIps" required maxLength={2100}
        defaultValue={current?.trustedProxyIps?.join(", ")} placeholder="127.0.0.1, 10.0.0.2/32"
        hint="List the actual proxy peers seen by OMA, separated by commas. Keep the origin listener private and preserve the original Host at your edge." />}
    <details className="grid text-sm">
      <summary className="cursor-pointer font-medium">Advanced listener settings</summary>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <HostingInput label="Bind address" name="bindAddress" defaultValue={current?.bindAddress} maxLength={15}
          placeholder={mode === "direct" ? "0.0.0.0" : "127.0.0.1"} />
        <HostingInput label="HTTP port" name="httpPort" type="number" min={1} max={65535} step={1}
          defaultValue={current?.httpPort} placeholder={mode === "direct" ? "80" : "8080"} />
      </div>
    </details>
  </>;
}

export function readHostingInputs(data: FormData, mode: HostingInputMode, trustedProvisioningUrl?: string): HostingInputs {
  if (mode === "local") return { mode };
  const get = (name: string) => String(data.get(name) ?? "").trim();
  if (mode === "managed-tunnel") {
    const trustedOrigin = httpsOrigin(trustedProvisioningUrl);
    if (!trustedOrigin) throw new Error(trustedControllerHelp);
    if (httpsOrigin(get("provisioningUrl")) !== trustedOrigin) {
      throw new Error("Enter the trusted controller origin configured on this host, without a path, query, credentials, or fragment.");
    }
    const installationId = data.get("installationId");
    if (typeof installationId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(installationId)) {
      throw new Error("Enter the installation ID provided by your hosting controller.");
    }
    return { mode, provisioningUrl: trustedOrigin, installationId };
  }
  const consoleUrl = get("consoleUrl");
  if (!httpsOrigin(consoleUrl)) {
    throw new Error("Enter a public HTTPS origin without a path, query, credentials, or fragment.");
  }
  if (mode === "tunnel") return { mode, consoleUrl };
  const bindAddress = get("bindAddress");
  const httpPort = get("httpPort");
  const listeners = { ...(bindAddress && { bindAddress }), ...(httpPort && { httpPort: Number(httpPort) }) };
  if (mode === "direct") return { mode, consoleUrl, acmeEmail: get("acmeEmail"), ...listeners };
  const trustedProxyIps = get("trustedProxyIps").split(/[\s,]+/).filter(Boolean);
  if (!trustedProxyIps.length || trustedProxyIps.length > 32 || trustedProxyIps.some((ip) => ip.length > 64)) {
    throw new Error("Enter between 1 and 32 exact proxy IPs or specific CIDRs.");
  }
  return { mode, consoleUrl, trustedProxyIps, ...listeners };
}

export function HostingPlanReview({ result, managedSetup, onApply, onEdit }: {
  result: HostingChange;
  managedSetup?: Omit<ManagedInputs, "mode">;
  onApply: (field?: PasswordField) => void;
  onEdit: () => void;
}) {
  const edit = <Button type="button" variant="outline" onClick={onEdit}>Edit settings</Button>;
  const credential = result.mode === "tunnel" || result.mode === "managed-tunnel" ? tunnelCredential[result.mode] : undefined;
  const managed = result.mode === "managed-tunnel";
  return <section className="grid gap-3 rounded-md border p-4 text-sm" aria-labelledby="hosting-preview-title">
    <h3 id="hosting-preview-title" className="font-semibold" tabIndex={-1} ref={(node) => { node?.focus(); }}>Review hosting change</h3>
    <p>No changes have been made. Applying may briefly interrupt access, and a new hostname may require signing in again.</p>
    <p>{modeNames[result.mode]}{(!managed || httpsOrigin(result.consoleUrl)) && <> · <strong className="break-all">{result.consoleUrl}</strong></>}</p>
    {managed && managedSetup && <dl className="grid gap-1">
      <div><dt className="inline">Provisioning URL: </dt><dd className="inline break-all font-semibold">{managedSetup.provisioningUrl}</dd></div>
      <div><dt className="inline">Installation ID: </dt><dd className="inline break-all font-semibold">{managedSetup.installationId}</dd></div>
    </dl>}
    {result.mode === "local"
      ? <p>Private mode removes public ingress for the Console. Keep your loopback access available.</p>
      : managed
        ? <p>The hosting controller assigns the Console URL and handles publication. Enrollment locks the hosting mode and Console address. Public hosting turns off public sign-up.</p>
        : <p>Public hosting turns off public sign-up. The Console can become reachable at this URL once the public route is ready.</p>}
    {result.mode === "tunnel" && <CloudflareRoute consoleUrl={result.consoleUrl} origin={result.origin} />}
    {result.dnsRequired && (result.mode === "direct" || result.mode === "external") && <p>{result.mode === "direct"
      ? "Point public DNS at this server (A record, and AAAA only if IPv6 is reachable). Allow public TCP 80 for ACME and 443 for HTTPS."
      : "Point public DNS at your reverse proxy and configure HTTPS there. Verify that it forwards the original Host and HTTPS scheme to the configured OMA listener."}</p>}
    <p>Existing app domains may change reachability or have downtime. {managed ? "This does not publish app domains." : "This does not add app domains or create DNS records."}</p>
    {result.appDomains.length > 0 && <ul aria-label="Existing app domains" className="list-disc space-y-1 pl-5">
      {result.appDomains.map((domain) => <li className="break-all" key={domain}>{domain}</li>)}
    </ul>}
    <p>Keep private host access open before applying. This page won’t take you to the new address.</p>
    {credential ? <form className="grid gap-3" method="post" onSubmit={(event) => {
      event.preventDefault();
      const field = event.currentTarget.elements.namedItem(credential.name);
      if (field instanceof HTMLInputElement) onApply(field);
    }}>
      <HostingInput label={credential.label} name={credential.name} type="password" required maxLength={credential.maxLength} autoCapitalize="none"
        pattern="\S+" hint={credential.hint} />
      <div className="flex flex-wrap gap-2"><Button type="submit">Apply hosting changes</Button>{edit}</div>
    </form> : <div className="flex flex-wrap gap-2"><Button type="button" onClick={() => onApply()}>Apply hosting changes</Button>{edit}</div>}
  </section>;
}

export function HostingEditor({ initial }: { initial: HostingStatus }) {
  const [status, setStatus] = useState(initial);
  const [mode, setMode] = useState<HostingStatus["mode"]>(editableMode(initial));
  const [formVersion, setFormVersion] = useState(0);
  const [plan, setPlan] = useState<HostingPlan>();
  const [busy, setBusy] = useState<"plan" | "apply" | "check">();
  const [error, setError] = useState<string>();
  const [uncertain, setUncertain] = useState(false);
  const readOnly = status.managed || status.mode === "managed-tunnel" || status.mode === "tunnel" && status.connectorState !== "disabled";
  const editableModes: HostingInputMode[] = ["local", "direct", "external"];
  if (status.mode === "local" && status.applied) editableModes.push("tunnel", "managed-tunnel");
  const canPreview = mode !== "public-http" && (mode !== "managed-tunnel" || !!httpsOrigin(status.provisioningUrl));
  const applying = busy === "apply" || status.transition?.state === "applying";
  const canResume = status.mode === "managed-tunnel" && status.canResume === true;

  function editableMode(next: HostingStatus): HostingStatus["mode"] {
    return next.mode === "tunnel" && !next.managed && next.connectorState === "disabled" ? "local" : next.mode;
  }

  function showStatus(next: HostingStatus) {
    setStatus(next);
    setMode(editableMode(next));
    setFormVersion((version) => version + 1);
  }

  async function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (readOnly || applying || uncertain || busy || plan || !canPreview || !editableModes.includes(mode)) return;
    setError(undefined);
    setBusy("plan");
    try {
      setPlan(await planHosting(readHostingInputs(new FormData(event.currentTarget), mode, status.provisioningUrl)));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : planFailure);
    } finally {
      setBusy(undefined);
    }
  }

  async function runChange(change: () => Promise<HostingChange>) {
    setPlan(undefined);
    setError(undefined);
    setBusy("apply");
    try {
      showStatus(await change());
    } catch (cause) {
      setUncertain(true);
      setError(cause instanceof Error ? cause.message : applyFailure);
    } finally {
      setBusy(undefined);
    }
  }

  function confirm(field?: PasswordField) {
    if (!plan || busy || readOnly || applying || uncertain) return;
    void runChange(() => applyHosting(plan, field));
  }

  function resume() {
    if (!canResume || plan || busy || uncertain) return;
    void runChange(resumeProvisioning);
  }

  async function checkStatus() {
    if (busy || plan) return;
    setError(undefined);
    setBusy("check");
    try {
      showStatus(await requestHosting());
      setUncertain(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : loadFailure);
    } finally {
      setBusy(undefined);
    }
  }

  return <div className="grid gap-4">
    <HostingStatusView status={status} />
    {status.mode === "tunnel" && status.origin && status.connectorState !== "disabled" &&
      <div className="text-sm"><CloudflareRoute consoleUrl={status.consoleUrl} origin={status.origin} /></div>}
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="outline" disabled={!!busy || !!plan} onClick={checkStatus}>
        {busy === "check" ? "Checking…" : "Check status"}
      </Button>
      {canResume && <Button type="button" disabled={!!busy || uncertain} onClick={resume}>Resume provisioning</Button>}
      {busy === "apply" && <p className="text-sm" role="status">Applying hosting changes…</p>}
    </div>
    {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
    {uncertain && <p className="text-sm text-muted-foreground">Check status before applying another change. If the Console is unreachable here, use the private recovery instructions below.</p>}
    {!readOnly && !applying && !uncertain && <form onSubmit={preview} className="grid gap-3">
      <fieldset className="grid min-w-0 gap-3" disabled={!!busy || !!plan}>
        <label className="grid gap-2 text-sm font-medium" htmlFor="hosting-mode">Hosting mode
          <select id="hosting-mode" name="mode" value={mode} className={modeSelectClass} onChange={(event) => {
            const value = editableModes.find((option) => option === event.currentTarget.value);
            if (value) setMode(value);
            setError(undefined);
          }}>
            {status.mode === "public-http" && <option value="public-http" disabled>{modeNames["public-http"]} (current)</option>}
            {editableModes.map((value) => <option key={value} value={value}>{modeNames[value]}</option>)}
          </select>
        </label>
        {mode !== "public-http" && <HostingModeFields key={`${mode}-${formVersion}`} mode={mode} status={status} />}
        {!plan && <Button type="submit" className="justify-self-start" disabled={!canPreview}>{busy === "plan" ? "Planning…" : "Plan hosting change"}</Button>}
      </fieldset>
    </form>}
    {plan && <HostingPlanReview result={plan.result} managedSetup={plan.inputs.mode === "managed-tunnel" ? plan.inputs : undefined}
      onApply={confirm} onEdit={() => setPlan(undefined)} />}
    <div className="grid justify-items-start gap-2 text-sm">
      <p className="text-muted-foreground">{cloudflareDnsHelp[mode]}</p>
      <CloudflareDashboardLink page="dns" />
    </div>
    {status.mode === "tunnel" && readOnly ? <p className="text-sm text-muted-foreground">Disable the existing tunnel on the host (<code>sudo oma tunnel disable --apply</code>), then check status from the private Console before changing hosting.</p> :
      readOnly ? <p className="text-sm text-muted-foreground">The hosting provider manages this installation’s mode and Console address.</p> :
      status.mode !== "local" ? <p className="text-sm text-muted-foreground">Switch to Private only and reopen the private Console before setting up a tunnel.</p> :
      !status.applied && <p className="text-sm text-muted-foreground">Wait for private hosting to be applied before setting up a tunnel.</p>}
    <p className="text-sm text-muted-foreground">Manage catalog app domains separately in <Link href="/apps" className="underline">Apps</Link>.</p>
  </div>;
}

type LoadState = { status: "loading" } | { status: "ready"; hosting: HostingStatus } | { status: "unavailable"; error: string };

export function HostingSettings() {
  const [load, setLoad] = useState<LoadState>({ status: "loading" });

  useEffect(() => {
    if (load.status !== "loading") return;
    const controller = new AbortController();
    void requestHosting(undefined, controller.signal).then(
      (hosting) => { if (!controller.signal.aborted) setLoad({ status: "ready", hosting }); },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setLoad({ status: "unavailable", error: error instanceof Error ? error.message : loadFailure });
        }
      },
    );
    return () => controller.abort();
  }, [load.status]);

  return <section className="workspace-settings-panel grid gap-4" aria-labelledby="hosting-title">
    <h2 id="hosting-title">Console hosting</h2>
    {load.status === "loading" && <p role="status" className="text-sm">Loading hosting settings…</p>}
    {load.status === "unavailable" && <div className="grid justify-items-start gap-3">
      <p className="text-sm text-destructive" role="alert">{load.error}</p>
      <Button type="button" variant="outline" onClick={() => setLoad({ status: "loading" })}>Retry</Button>
    </div>}
    {load.status === "ready" && <HostingEditor initial={load.hosting} />}
    <div className="grid gap-1 border-t pt-4 text-sm text-muted-foreground">
      <h3 className="font-medium text-foreground">Private recovery</h3>
      <p>Keep SSH or local host access open before changing hosting. If the public Console is unreachable, open the configured loopback Console over SSH port forwarding or from the host (default <code>http://localhost:3000</code>). On the host, run <code>sudo oma doctor</code> from the installation directory.</p>
    </div>
  </section>;
}
