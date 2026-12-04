"use client";

import Link from "next/link";
import { ArrowRight, Check, ChevronDown, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState, type ComponentProps, type FormEvent } from "react";
import { z } from "zod";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { usePublicAccessPolling } from "@/lib/public-access-polling";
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
  managed: z.boolean(), editable: z.boolean().optional(),
  applied: z.boolean(),
  acmeEmail: z.string().optional(),
  bindAddress: z.string().optional(),
  httpPort: z.number().optional(),
  trustedProxyIps: z.array(z.string()).optional(),
  origin: z.string().optional(),
  connectorState: z.enum(["connected", "ready", "disabled", "missing", "starting", "degraded", "unavailable"]).optional(),
  provisioningUrl: z.string().optional(),
  canResume: z.boolean().optional(),
  canSwitchFromTunnel: z.literal(true).optional(),
  publicAccess: z.enum(["unconfirmed", "confirmed", "verified"]).optional(),
  publicVerifiedAt: z.iso.datetime().optional(),
  verificationEnabled: z.boolean().optional(),
  transition: z.object({ state: z.enum(["applying", "pending", "live", "failed"]), message: z.string().optional() }).optional(),
});
export type HostingStatus = z.infer<typeof statusSchema>;
const changeSchema = statusSchema.extend({
  mode: hostingInputMode, appDomains: z.array(z.string()), dnsRequired: z.boolean(), stopsOwnConnector: z.literal(true).optional(),
});
const connectorChangeSchema = changeSchema.extend({ mode: z.literal("local"), managed: z.literal(false) });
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
type ConnectRequest = { mode: "tunnel"; action: "connect"; connectorToken: string };
type ConfirmPublicAccessRequest = { mode: Exclude<HostingStatus["mode"], "local">; action: "confirm-public-access"; consoleUrl: string };
type HostingUpdate = (HostingInputs & { action: "plan" }) | ((StandardInputs | TunnelInputs) & { action: "apply" }) |
  (ManagedInputs & { action: "apply"; enrollmentToken: string }) | ResumeRequest | ConnectRequest;
type PasswordField = Pick<HTMLInputElement, "value">;
const tunnelCredential = {
  tunnel: { name: "connectorToken", label: "Cloudflare connector token or Docker command", hint: "Paste the full Docker command or just its connector token, not a Cloudflare management API token. OMA extracts the token and never runs the pasted command." },
  "managed-tunnel": { name: "enrollmentToken", label: "One-time enrollment token", maxLength: 4096, hint: "Use the enrollment token your hosting controller issued for this installation ID." },
} as const;

const loadFailure = "Could not load hosting settings. Make sure the OMA host is available and try again.";
const planFailure = "Could not preview the hosting change. Check the settings and try again.";
const applyFailure = "Could not confirm the hosting change. Check status before trying again. Use private access if this address stops responding.";
const confirmFailure = "Could not record public access. Check status before trying again.";
const connectFailure = "Could not connect the Cloudflare connector on the OMA host. This step does not publish the Console. Check status or try again from the private loopback Console. If it keeps failing, ask your host operator to check local Docker.";
const errorSchema = z.object({ error: z.string().min(1) });
const connectorOwnershipConflict = z.object({ code: z.literal("CONNECTOR_OWNERSHIP_CONFLICT") });
class HostingConnectorConflict extends Error {
  constructor() { super("An existing Docker tunnel resource belongs to a different connector. The Console is still private. Ask your host operator to review the old tunnel resources before retrying."); }
}

export function requestHosting(update?: ConfirmPublicAccessRequest, signal?: AbortSignal): Promise<HostingStatus>;
export function requestHosting(update: HostingUpdate): Promise<HostingChange>;
export async function requestHosting(update?: HostingUpdate | ConfirmPublicAccessRequest, signal?: AbortSignal) {
  const connecting = update?.action === "connect";
  const sendsCredential = connecting || (update?.action === "apply" && update.mode === "managed-tunnel");
  const response = await fetch("/api/settings/hosting", {
    credentials: "same-origin", cache: "no-store", redirect: "error", signal,
    ...(update ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(update) } : { method: "GET" }),
  }).catch(() => null);
  const body: unknown = await response?.json().catch(() => null);
  if (response?.ok) {
    const result = (connecting ? connectorChangeSchema : !update || update.action === "confirm-public-access" ? statusSchema : changeSchema).safeParse(body);
    if (result.success) return result.data;
  } else if (connecting && response?.status === 409 && connectorOwnershipConflict.safeParse(body).success) {
    throw new HostingConnectorConflict();
  } else if (!sendsCredential) {
    const failure = errorSchema.safeParse(body);
    if (failure.success) throw new Error(failure.data.error);
  }
  throw new Error(!update ? loadFailure : connecting ? connectFailure : update.action === "plan" ? planFailure :
    update.action === "confirm-public-access" ? confirmFailure : applyFailure);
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

class HostingCredentialError extends Error {}

function readCloudflareConnectorToken(value: string): string {
  const input = value.trim();
  // Recognize the dashboard command as text, never as shell syntax.
  const dockerCommand = /^docker[ \t]+run[ \t]+cloudflare\/cloudflared:latest[ \t]+tunnel[ \t]+--no-autoupdate[ \t]+run[ \t]+--token[ \t]+(["']?)([A-Za-z0-9_+/=\-]{1,16384})\1$/;
  const token = /^[A-Za-z0-9_+/=\-]{1,16384}$/.test(input) ? input : dockerCommand.exec(input)?.[2];
  if (!token) throw new HostingCredentialError("Paste the Cloudflare connector token or the full Docker command shown by Cloudflare.");
  return token;
}

export async function applyHosting(plan: HostingPlan, field?: PasswordField): Promise<HostingChange> {
  const { inputs } = plan;
  if (inputs.mode === "tunnel") return requestHosting({ mode: "tunnel", consoleUrl: inputs.consoleUrl, action: "apply" });
  if (inputs.mode !== "managed-tunnel") return requestHosting({ ...inputs, action: "apply" });
  const value = field?.value ?? "";
  if (field) field.value = "";
  if (!value) throw new HostingCredentialError("Enter the one-time enrollment token before applying.");
  return requestHosting({ mode: "managed-tunnel", provisioningUrl: inputs.provisioningUrl, installationId: inputs.installationId, action: "apply", enrollmentToken: value });
}

export async function connectHosting(field: PasswordField): Promise<HostingChange> {
  const value = field.value;
  field.value = "";
  return requestHosting({ mode: "tunnel", action: "connect", connectorToken: readCloudflareConnectorToken(value) });
}

export function resumeProvisioning(): Promise<HostingChange> {
  return requestHosting({ mode: "managed-tunnel", action: "resume" });
}

const modeSelectClass = "h-11 w-full appearance-none rounded-md border border-input bg-card px-3 pr-9 text-base md:text-sm";
const setupCard = "grid min-w-0 gap-4 rounded-xl border border-border bg-card p-4 sm:p-5";
const modeHelp: Record<HostingStatus["mode"], string> = {
  local: "Access from this host or over SSH. Nothing is published.",
  direct: "Point a domain to this server. OMA handles HTTPS.",
  external: "Use an existing reverse proxy or load balancer for HTTPS.",
  tunnel: "Connect your Cloudflare tunnel without opening inbound ports.",
  "managed-tunnel": "Your hosting provider assigns and publishes the Console address.",
  "public-http": "Unencrypted access by IPv4. Enable this mode from the OMA CLI only.",
};
type SetupStep = "choose" | "configure" | "review" | "finish";
const setupSteps = [
  ["choose", "Choose mode"], ["configure", "Configure"], ["review", "Review"], ["finish", "Finish"],
] as const;

function HostingSteps({ current }: { current: SetupStep }) {
  const active = setupSteps.findIndex(([step]) => step === current);
  return <ol aria-label="Hosting setup steps" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
    {setupSteps.map(([step, label], index) => <li key={step} aria-current={step === current ? "step" : undefined}
      className={`flex min-w-0 items-center gap-2 rounded-lg border px-2.5 py-2 text-xs font-medium sm:text-sm ${step === current ? "border-primary/40 bg-primary/10 text-foreground" : "border-transparent text-muted-foreground"}`}>
      <span aria-hidden="true" className={`grid size-6 shrink-0 place-items-center rounded-full text-xs ${step === current ? "bg-primary text-primary-foreground" : "bg-muted"}`}>
        {index < active ? <Check className="size-3.5" /> : index + 1}
      </span><span>{label}</span>
    </li>)}
  </ol>;
}

const sharedIngressHelp = "This public mode shares one Traefik listener for the Console hostname and exact aliases for public app routes. Private APIs and recovery are not exposed on that listener.";

function ManagedAppPublication() {
  return <p>Managed provisioning asks the hosting controller to publish the assigned Console URL and configured app hostnames using the same private origin, <code>http://oma-tunnel-origin:8093</code>. App publication requires a compatible controller. After adding app domains, rerun <code>oma console provision</code> on the host.</p>;
}

function CloudflareRoute({ consoleUrl, origin, phase, focus }: { consoleUrl: string; origin?: string; phase: "waiting" | "ready"; focus: boolean }) {
  const hostname = URL.parse(consoleUrl)?.hostname;
  return <section className={`${setupCard} text-sm`} aria-labelledby="hosting-publish-title">
    <div className="grid gap-1">
      <h3 id="hosting-publish-title" className="font-semibold" tabIndex={-1} ref={focus ? focusHeading : undefined}>Publish the Console hostname</h3>
      {phase === "waiting" && <p className="text-muted-foreground">Wait for the connector and hostname to be ready. Use <strong>Check status</strong> to continue.</p>}
      {phase === "ready" && <p className="text-muted-foreground">The connector is ready. If you haven’t published this hostname yet, add the Cloudflare route below.</p>}
    </div>
    {phase !== "waiting" && <>
      <ol className="grid list-decimal gap-3 pl-5 marker:font-semibold">
        <li>In Cloudflare, choose <strong>Routes → Add route → Published application</strong>.</li>
        <li>Enter the route details:
          <dl className="mt-2 grid gap-2 rounded-lg bg-muted/50 p-3 sm:grid-cols-[max-content_1fr] sm:gap-x-4">
            {hostname && <><dt className="font-medium">Full hostname</dt><dd className="min-w-0 break-all font-mono">{hostname}</dd></>}
            <dt className="font-medium">Service URL</dt><dd className="min-w-0 break-all">{origin ? <code>{origin}</code> : "Shown after applying"}</dd>
            <dt className="font-medium">Path &amp; HTTP Host Header</dt><dd>Leave both blank.</dd>
          </dl>
        </li>
        <li>Save the route. Cloudflare creates the DNS record automatically.</li>
        {phase === "ready" && <li><strong>Verify public access.</strong> From another network, open the Console address. Check the expected Console and a valid HTTPS certificate before signing in.</li>}
      </ol>
      <div><CloudflareDashboardLink page="tunnels" /></div>
      <details className="rounded-lg border px-3 py-2 text-muted-foreground">
        <summary className="cursor-pointer font-medium text-foreground">Hostname, origin, and app alias details</summary>
        <div className="mt-2 grid gap-2">
          <p>Select the Cloudflare zone and enter the part before it as Subdomain, such as <code>console</code> in the <code>example.com</code> zone. Leave the subdomain blank for the zone itself.</p>
          <p>Use OMA’s peer-isolated HTTP origin, not localhost or the public HTTPS URL. Leave the HTTP Host Header override unset to preserve the original Host.</p>
          <p>No manual DNS record or public server IP is needed. If the hostname conflicts with an existing record, review it or choose an unused hostname.</p>
          <p>Publish each configured app alias on the same private origin. A same-zone wildcard can cover multiple aliases, but Traefik still matches only exact configured hostnames. Verify each alias separately.</p>
        </div>
      </details>
    </>}
  </section>;
}

function PublicDnsGuide({ mode, consoleUrl }: { mode: "direct" | "external"; consoleUrl: string }) {
  const hostname = URL.parse(consoleUrl)?.hostname;
  const direct = mode === "direct";
  return <div className="grid gap-3">
    <h3 className="font-semibold">Set up public DNS</h3>
    <ol className="grid list-decimal gap-2 pl-5 marker:font-semibold">
      <li>Add an <strong>A record</strong> for the Console hostname: <code className="block break-all">{hostname}</code></li>
      <li>Point it to {direct ? "your server’s public IPv4 address" : "your proxy’s public IPv4 address, not OMA’s private listener"}.</li>
      <li>Add DNS for each app alias you want to publish.</li>
    </ol>
    <details className="rounded-lg border px-3 py-2">
      <summary className="cursor-pointer font-medium">DNS and listener details</summary>
      <div className="mt-2 grid gap-2 text-muted-foreground">
        {direct ? <>
          <p>Add an <strong>AAAA record</strong> only if IPv6 reaches the server. With Cloudflare, start with <strong>DNS only</strong>.</p>
          <p>Allow public TCP 80 for ACME and 443 for HTTPS. Keep private recovery ports closed.</p>
        </> : <>
          <p>Use a <strong>CNAME</strong> to the proxy hostname instead if your DNS provider supports it.</p>
          <p>Configure HTTPS on the proxy and forward the original Host and HTTPS scheme.</p>
        </>}
      </div>
    </details>
  </div>;
}

function privateConnectorStage(status: HostingStatus) {
  if (status.mode !== "local" || status.managed) return;
  if (status.connectorState === "connected" && status.applied) return "connected";
  if (status.connectorState === "starting") return "starting";
  if (status.connectorState === "degraded" || status.connectorState === "unavailable") return "retry";
}

function isPrivateManaged(status: HostingStatus) {
  return status.mode === "managed-tunnel" && URL.parse(status.consoleUrl)?.protocol !== "https:";
}

function isPublicAccessRecorded(status: HostingStatus) {
  return status.publicAccess === "confirmed" || status.publicAccess === "verified";
}

function canConfirmPublicAccess(status: HostingStatus) {
  return status.applied && status.mode !== "local" && !isPrivateManaged(status) && status.publicAccess === "unconfirmed";
}

function checksPublicAccessAutomatically(status: HostingStatus) {
  return status.verificationEnabled === true && canConfirmPublicAccess(status) && status.transition?.state !== "applying";
}

function HostingStatusView({ status }: { status: HostingStatus }) {
  const { applied, consoleUrl, mode, transition, publicAccess } = status;
  const privateManaged = isPrivateManaged(status);
  const connector = privateConnectorStage(status);
  const controllerState = mode === "managed-tunnel" && isPublicAccessRecorded(status) &&
    (transition?.state === "pending" || transition?.state === "failed") ? transition.state : undefined;
  const label = connector === "connected" ? "Cloudflare connector connected" :
    connector === "starting" ? "Connecting the Cloudflare connector" : connector === "retry" ? "Cloudflare connector not connected" :
    publicAccess === "verified" ? "Public access verified automatically" :
    publicAccess === "confirmed" ? "Public access confirmed" :
    privateManaged && transition?.state !== "applying" && transition?.state !== "failed" ? "Pending publication" : transition ? {
    applying: "Applying hosting changes",
    pending: "Pending verification",
    live: !applied ? "Pending apply" : mode === "local" ? "Private access verified" : mode === "tunnel" ? "Applied; public reachability not verified" :
      publicAccess === "unconfirmed" ? "Published; public access not confirmed" : "Live",
    failed: "Hosting change failed",
  }[transition.state] : applied ? mode === "local" ? "Applied" : "Applied; public reachability not verified" : "Pending apply";
  const waiting = transition?.state === "applying" || (transition?.state === "pending" && !applied);
  const caution = connector === "retry" || !connector && transition?.state === "failed" && !controllerState;

  return <div className="grid min-w-0 gap-1.5 text-sm" role="status">
    <p className="text-xs font-medium text-muted-foreground">Current hosting</p>
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <p className="font-semibold">{modeNames[mode]}</p>
      <span title={publicAccess === "verified" ? status.publicVerifiedAt : undefined} className={`inline-block rounded-full border px-2 py-0.5 text-xs font-medium ${caution ? "border-destructive/35 bg-destructive/10 text-destructive" : "border-border bg-muted"}`}>{label}</span>
    </div>
    <dl className="mt-1 grid gap-0.5">
      <dt className="text-muted-foreground">{privateManaged ? "Private recovery address" : "Console address"}</dt>
      <dd className="min-w-0"><code className="break-all text-foreground">{consoleUrl}</code></dd>
    </dl>
    {connector === "connected" && <p className="text-muted-foreground">The Console is still private. Set its public hostname next.</p>}
    {connector === "retry" && <p className="text-muted-foreground">The connector is not ready on the OMA host. No public hostname has been configured.</p>}
    {mode === "public-http" && <p className="text-muted-foreground">Public HTTP is unencrypted and can only be enabled from the OMA CLI. The Console and exact app aliases use the same port.</p>}
    {privateManaged && <p className="text-muted-foreground">The assigned Console URL is not published yet. Continue using private recovery.</p>}
    {!connector && status.connectorState && <p className="text-muted-foreground">Connector status: <strong>{status.connectorState}</strong></p>}
    {checksPublicAccessAutomatically(status) && <p className="text-muted-foreground">Checking automatically for public access.</p>}
    {publicAccess === "verified" && <p className="text-muted-foreground">OMA verified this address automatically. It is not continuously monitored.</p>}
    {publicAccess === "confirmed" && <p className="text-muted-foreground">An operator confirmed this address from another network. OMA does not monitor its public availability.</p>}
    {controllerState && <p className={controllerState === "failed" ? "text-destructive" : "text-muted-foreground"}>Hosting controller: {controllerState}</p>}
    {!connector && transition?.message && <p className="break-words text-muted-foreground">{transition.message}</p>}
    {waiting && <p className="text-muted-foreground">Check status again after the host is ready.</p>}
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
  if (mode === "tunnel") {
    const connector = privateConnectorStage(status);
    if (connector === "starting") return null;
    if (connector === "connected") return <>
      <h4 className="text-sm font-semibold">Set the Console URL</h4>
      <p className="text-sm text-muted-foreground">Choose an unused hostname in a Cloudflare DNS zone you control.</p>
      {consoleUrl}
      <div><CloudflareDashboardLink page="tunnels" /></div>
    </>;
    return <>
      <div className="grid justify-items-start gap-2 text-sm">
        <h4 className="font-semibold">Connect the Cloudflare tunnel</h4>
        <p className="text-muted-foreground">Open your tunnel, choose <strong>Docker</strong>, and copy the install command. Don’t run it: OMA starts the connector.</p>
        <CloudflareDashboardLink page="tunnels" />
      </div>
      <HostingInput {...tunnelCredential.tunnel} type="password" required autoCapitalize="none" />
    </>;
  }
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
  const managed = result.mode === "managed-tunnel";
  const credential = tunnelCredential["managed-tunnel"];
  return <section className={`${setupCard} text-sm`} aria-labelledby="hosting-preview-title">
    <div>
      <h3 id="hosting-preview-title" className="text-base font-semibold" tabIndex={-1} ref={focusHeading}>Review hosting change</h3>
      <p className="mt-1 text-muted-foreground">{result.mode === "tunnel" ? "No hostname changes have been made." : "No changes have been made."}</p>
    </div>
    <div className="grid gap-1 rounded-lg bg-muted/50 px-3 py-2.5">
      <p className="font-medium">{modeNames[result.mode]}</p>
      {(!managed || httpsOrigin(result.consoleUrl)) && <code className="break-all text-muted-foreground">{result.consoleUrl}</code>}
    </div>
    {managed && managedSetup && <dl className="grid gap-1">
      <div><dt className="inline">Provisioning URL: </dt><dd className="inline break-all font-semibold">{managedSetup.provisioningUrl}</dd></div>
      <div><dt className="inline">Installation ID: </dt><dd className="inline break-all font-semibold">{managedSetup.installationId}</dd></div>
    </dl>}
    <ul className="grid list-disc gap-1.5 pl-5">
      <li>Keep private access open. Applying can briefly disconnect you and require signing in again.</li>
      {result.stopsOwnConnector && <li>OMA will stop its local Cloudflare connector after the replacement is ready on this host. The Cloudflare tunnel and its DNS records are not changed.</li>}
      {result.mode === "local" ? <li>Public access to the Console and app aliases will stop. Saved aliases stay configured.</li> :
        <li>Public hosting turns off public sign-up. Existing app domains may change reachability or have downtime.</li>}
      {managed && <li>The controller assigns the Console URL. Enrollment locks the hosting mode and Console address.</li>}
    </ul>
    {result.appDomains.length > 0 && <details className="rounded-lg border px-3 py-2">
      <summary className="cursor-pointer font-medium">Existing app domains ({result.appDomains.length})</summary>
      <ul aria-label="Existing app domains" className="mt-2 list-disc space-y-1 pl-5">
        {result.appDomains.map((domain) => <li className="break-all" key={domain}>{domain}</li>)}
      </ul>
      {result.mode !== "local" && <p className="mt-2 text-muted-foreground">Review existing DNS and edge routes, including wildcards, that could expose these aliases.</p>}
    </details>}
    {result.mode === "tunnel" && <p className="text-muted-foreground">After applying, publish the hostname in Cloudflare. No separate DNS setup is needed.</p>}
    {result.dnsRequired && (result.mode === "direct" || result.mode === "external") && <p className="text-muted-foreground">After applying, configure DNS and verify the address.</p>}
    {managed ? <form className="grid gap-3" method="post" onSubmit={(event) => {
      event.preventDefault();
      const field = event.currentTarget.elements.namedItem(credential.name);
      if (field instanceof HTMLInputElement) onApply(field);
    }}>
      <HostingInput label={credential.label} name={credential.name} type="password" required autoCapitalize="none"
        maxLength={credential.maxLength} pattern="\S+" hint={credential.hint} />
      <div className="flex flex-wrap gap-2"><Button type="submit">Apply hosting changes</Button>{edit}</div>
    </form> : <div className="flex flex-wrap gap-2"><Button type="button" onClick={() => onApply()}>Apply hosting changes</Button>{edit}</div>}
  </section>;
}

function focusHeading(node: HTMLHeadingElement | null) { node?.focus(); }

function editableMode(next: HostingStatus, keepTunnel = false): HostingStatus["mode"] {
  if (next.mode === "local" && next.applied && !next.managed && (keepTunnel || privateConnectorStage(next))) return "tunnel";
  return next.mode === "tunnel" ? "local" : next.mode;
}

const readHostingStatus = (signal: AbortSignal) => requestHosting(undefined, signal);

function HostingNextSteps({ status, expanded }: { status: HostingStatus; expanded: boolean }) {
  const { mode, consoleUrl, applied, transition, connectorState } = status;
  if (mode === "local") return expanded ? <p className={`${setupCard} text-sm`}>
    {applied ? "Private access is configured. No DNS or public route is needed." : "Check status again once the host applies private access."}
  </p> : null;
  if (mode === "tunnel") return !isPublicAccessRecorded(status) && connectorState !== "disabled" && status.origin ?
    <CloudflareRoute consoleUrl={consoleUrl} origin={status.origin} phase={applied && connectorState === "ready" ? "ready" : "waiting"} focus={expanded} /> : null;
  if (mode === "managed-tunnel") return <details className="rounded-lg border px-3 py-2 text-sm">
    <summary className="cursor-pointer font-medium">How the controller publishes domains</summary>
    <div className="mt-2 text-muted-foreground"><ManagedAppPublication /></div>
  </details>;
  if (mode === "public-http") return <details className="rounded-lg border px-3 py-2 text-sm">
    <summary className="cursor-pointer font-medium">DNS for app aliases</summary>
    <p className="mt-2 text-muted-foreground">The Console’s IPv4 address does not need DNS. For an app alias, point DNS at that IPv4 address and use the Console’s public port.</p>
  </details>;
  if (!applied || isPublicAccessRecorded(status)) return null;
  const steps = <div className="grid justify-items-start gap-3">
    <PublicDnsGuide mode={mode} consoleUrl={consoleUrl} />
    <CloudflareDashboardLink page="dns" />
    {transition?.state !== "live" && <p className="text-muted-foreground">From another network, verify DNS, a valid HTTPS certificate, and the expected Console before signing in.</p>}
  </div>;
  return expanded ? <section className={`${setupCard} text-sm`} aria-label="Finish public setup">{steps}</section> :
    <details className="rounded-lg border px-3 py-2 text-sm">
      <summary className="cursor-pointer font-medium">DNS and verification</summary>
      <div className="mt-3">{steps}</div>
    </details>;
}

export function HostingEditor({ initial }: { initial: HostingStatus }) {
  const [status, setStatus] = useState(initial);
  const [mode, setMode] = useState<HostingStatus["mode"]>(editableMode(initial));
  const [step, setStep] = useState<Exclude<SetupStep, "review">>(() => privateConnectorStage(initial) ? "configure" : "choose");
  const [formVersion, setFormVersion] = useState(0);
  const [plan, setPlan] = useState<HostingPlan>();
  const [busy, setBusy] = useState<"connect" | "plan" | "apply" | "check" | "confirm">();
  const [error, setError] = useState<string>();
  const [uncertain, setUncertain] = useState(false);
  const editingDisabled = status.editable === false;
  const tunnelLocked = status.mode === "tunnel" && status.connectorState !== "disabled" && !(status.applied && status.canSwitchFromTunnel);
  const readOnly = editingDisabled || status.managed || status.mode === "managed-tunnel" || tunnelLocked;
  const editableModes: HostingInputMode[] = ["local", "direct", "external"];
  if (status.mode === "local" && status.applied) editableModes.push("tunnel", "managed-tunnel");
  const connector = privateConnectorStage(status);
  const needsConnect = mode === "tunnel" && connector !== "connected";
  const canPreview = !needsConnect && mode !== "public-http" && (mode !== "managed-tunnel" || !!httpsOrigin(status.provisioningUrl));
  const applying = busy === "apply" || status.transition?.state === "applying";
  const canResume = !editingDisabled && status.mode === "managed-tunnel" && status.canResume === true;
  const showWizard = !readOnly && !applying && !uncertain;

  const showStatus = useCallback((next: HostingStatus, keepTunnel = false) => {
    const nextMode = editableMode(next, keepTunnel);
    setStatus(next);
    setMode(nextMode);
    if (privateConnectorStage(next) || keepTunnel && nextMode === "tunnel") setStep("configure");
    // Once tunnel hosting is reported, don't reuse the old configuration step for the exit target.
    else if (next.mode === "tunnel") setStep((current) => current === "finish" ? current : "choose");
    setFormVersion((version) => version + 1);
  }, []);

  const acceptPolledStatus = useCallback((next: HostingStatus) => {
    // A receipt for the current address should not reset an in-progress form.
    if (next.mode === status.mode && next.consoleUrl === status.consoleUrl) setStatus(next);
    else showStatus(next);
    return checksPublicAccessAutomatically(next);
  }, [status.mode, status.consoleUrl, showStatus]);
  const cancelPolling = usePublicAccessPolling(!busy && !plan && !applying && !uncertain && checksPublicAccessAutomatically(status),
    readHostingStatus, acceptPolledStatus);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (step !== "configure" || readOnly || applying || uncertain || busy || plan || mode === "public-http" || !editableModes.includes(mode)) return;
    if (needsConnect) {
      if (connector === "starting") return;
      const field = event.currentTarget.elements.namedItem(tunnelCredential.tunnel.name);
      if (!(field instanceof HTMLInputElement)) return;
      cancelPolling();
      setError(undefined);
      setBusy("connect");
      try {
        showStatus(await connectHosting(field), true);
      } catch (cause) {
        setError(cause instanceof HostingCredentialError || cause instanceof HostingConnectorConflict ? cause.message : connectFailure);
      } finally {
        setBusy(undefined);
      }
      return;
    }
    if (!canPreview) return;
    cancelPolling();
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
    cancelPolling();
    setError(undefined);
    setBusy("apply");
    try {
      showStatus(await change());
      setPlan(undefined);
      setStep("finish");
    } catch (cause) {
      if (!(cause instanceof HostingCredentialError)) {
        setPlan(undefined);
        setUncertain(true);
      }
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
    cancelPolling();
    setError(undefined);
    setBusy("check");
    try {
      showStatus(await requestHosting(), mode === "tunnel");
      setUncertain(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : loadFailure);
    } finally {
      setBusy(undefined);
    }
  }

  async function confirmPublicAccess() {
    if (editingDisabled || busy || plan || applying || uncertain || status.mode === "local" || !canConfirmPublicAccess(status)) return;
    cancelPolling();
    setError(undefined);
    setBusy("confirm");
    try {
      const next = await requestHosting({ mode: status.mode, action: "confirm-public-access", consoleUrl: status.consoleUrl });
      if (!isPublicAccessRecorded(next) || next.mode !== status.mode || next.consoleUrl !== status.consoleUrl) throw new Error(confirmFailure);
      showStatus(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : confirmFailure);
    } finally {
      setBusy(undefined);
    }
  }

  return <div className="grid min-w-0 gap-4">
    <section aria-label="Current hosting" className={`${setupCard} sm:grid-cols-[1fr_auto] sm:items-start`}>
      <HostingStatusView status={status} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" disabled={!!busy || !!plan} onClick={checkStatus}>
          <RefreshCw aria-hidden="true" />{busy === "check" ? "Checking…" : "Check status"}
        </Button>
        {canResume && <Button type="button" size="sm" disabled={!!busy || uncertain || applying} onClick={resume}>Resume provisioning</Button>}
      </div>
    </section>
    {busy === "apply" && <p className="text-sm" role="status">Applying hosting changes…</p>}
    {error && <p className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive" role="alert">{error}</p>}
    {uncertain && <p className="text-sm text-muted-foreground">Check status before retrying. If the Console is unreachable, use private recovery below.</p>}
    {(showWizard || step === "finish" || busy === "apply" && !!plan) && <HostingSteps current={plan ? "review" : step} />}
    {showWizard && step === "choose" && <section className={setupCard} aria-labelledby="hosting-choose-title">
      <h3 id="hosting-choose-title" className="font-semibold">Choose how to reach the Console</h3>
      <div className="grid max-w-lg gap-2">
        <label className="sr-only" htmlFor="hosting-mode">Hosting mode</label>
        <div className="relative">
          <select id="hosting-mode" name="mode" value={mode} className={modeSelectClass} aria-describedby="hosting-mode-hint" disabled={!!busy} onChange={(event) => {
            const value = editableModes.find((option) => option === event.currentTarget.value);
            if (value) setMode(value);
            setError(undefined);
          }}>
            {status.mode === "public-http" && <option value="public-http" disabled>{modeNames["public-http"]} (current)</option>}
            {editableModes.map((value) => <option key={value} value={value}>{modeNames[value]}</option>)}
          </select>
          <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        </div>
        <p id="hosting-mode-hint" className="text-sm text-muted-foreground">{modeHelp[mode]}</p>
        {status.mode !== "local" ? <p className="text-sm text-muted-foreground">Switch to Private only before setting up a tunnel.</p> :
          !status.applied && <p className="text-sm text-muted-foreground">Wait for private hosting to be applied before setting up a tunnel.</p>}
      </div>
      <Button type="button" disabled={!!busy || mode === "public-http"} className="justify-self-start"
        onClick={() => setStep("configure")}>Continue<ArrowRight aria-hidden="true" /></Button>
    </section>}
    {showWizard && step === "configure" && mode !== "public-http" && <form method="post" onSubmit={submit} hidden={!!plan}>
      <fieldset className={setupCard} disabled={!!busy || !!plan}>
        <h3 className="font-semibold" tabIndex={-1} ref={plan ? undefined : focusHeading}>{modeNames[mode]}</h3>
        <div className="grid max-w-xl gap-3">
          <HostingModeFields key={`${mode}-${formVersion}`} mode={mode} status={status} />
          {mode === "tunnel" && connector === "starting" && <p className="text-sm text-muted-foreground">Use <strong>Check status</strong> before setting the Console URL.</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          {needsConnect ? connector !== "starting" &&
            <Button type="submit">{busy === "connect" ? "Connecting…" : connector === "retry" || error ? "Try connecting again" : "Connect tunnel"}</Button> :
            <Button type="submit" disabled={!canPreview}>{busy === "plan" ? "Preparing review…" : "Review change"}</Button>}
          <Button type="button" variant="outline" onClick={() => { setStep("choose"); setError(undefined); }}>Back</Button>
        </div>
      </fieldset>
    </form>}
    {!editingDisabled && plan && busy !== "apply" && <HostingPlanReview result={plan.result} managedSetup={plan.inputs.mode === "managed-tunnel" ? plan.inputs : undefined}
      onApply={confirm} onEdit={() => setPlan(undefined)} />}
    {!editingDisabled && (readOnly || !plan && step !== "configure") && <HostingNextSteps status={status} expanded={step === "finish"} />}
    {!editingDisabled && canConfirmPublicAccess(status) && !plan && !applying && <section className={`${setupCard} text-sm`} aria-labelledby="hosting-confirm-public">
      <h3 className="font-semibold" id="hosting-confirm-public">Verify the Console address</h3>
      <p className="text-muted-foreground">{status.mode === "public-http"
        ? "From an allowed client outside this host, open the address and check that it reaches the expected Console. The connection is unencrypted."
        : "From another network, open the address and check that it reaches the expected Console with a valid HTTPS certificate before signing in."}</p>
      <Button type="button" variant="outline" className="justify-self-start" disabled={!!busy || uncertain} onClick={confirmPublicAccess}>
        {busy === "confirm" ? "Recording…" : "Confirm public access"}
      </Button>
    </section>}
    {showWizard && step === "finish" && <Button type="button" variant="outline" className="justify-self-start" onClick={() => setStep("choose")}>Change hosting again</Button>}
    {editingDisabled ? <p className="text-sm text-muted-foreground">The host operator has disabled Hosting changes in the Console.</p>
      : status.mode === "tunnel" && readOnly ? <details className="rounded-lg border px-3 py-2 text-sm">
      <summary className="cursor-pointer font-medium">Switch away from this tunnel</summary>
      <p className="mt-2 text-muted-foreground">Disable the existing tunnel on the host (<code>oma tunnel disable --apply</code>), then check status from the private Console.</p>
    </details> : readOnly && <p className="text-sm text-muted-foreground">The hosting provider manages this installation’s mode and Console address.</p>}
    <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm text-muted-foreground">
      <p>App hostnames: <Link href="/apps" className="underline underline-offset-2">Apps</Link> → select app → Domains</p>
      {status.mode !== "local" && <details>
        <summary className="cursor-pointer font-medium">What public hosting exposes</summary>
        <p className="mt-2">{sharedIngressHelp}</p>
      </details>}
    </div>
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

  return <section className="mt-6 grid max-w-2xl gap-4" aria-label="Console hosting">
    {load.status === "loading" && <p role="status" className="text-sm">Loading hosting settings…</p>}
    {load.status === "unavailable" && <div className="grid justify-items-start gap-3">
      <p className="text-sm text-destructive" role="alert">{load.error}</p>
      <Button type="button" variant="outline" onClick={() => setLoad({ status: "loading" })}>Retry</Button>
    </div>}
    {load.status === "ready" && <HostingEditor initial={load.hosting} />}
    <details className="rounded-lg border bg-card px-3 py-2 text-sm">
      <summary className="cursor-pointer font-medium">Private recovery</summary>
      <p className="mt-2 text-muted-foreground">Keep SSH or local host access open. If the public Console stops responding, open the configured loopback Console from the host or over SSH port forwarding (default <code>http://localhost:3000</code>). Run <code>oma doctor</code> from the installation directory.</p>
    </details>
  </section>;
}
