"use client";

import Link from "next/link";
import { Check, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState, type ComponentProps, type FormEvent, type ReactNode } from "react";
import { z } from "zod";

import { Cushion, logos } from "@/components/design-system";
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
const connectorChangeSchema = changeSchema.extend({ mode: statusSchema.shape.mode.exclude(["tunnel", "managed-tunnel"]), managed: z.literal(false) });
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
  constructor() { super("An existing Docker tunnel resource belongs to a different connector. Hosting has not changed. Ask your host operator to review the old tunnel resources before retrying."); }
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

const setupCard = "ds-panel ds-section hosting-card";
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

/** One hosting mode as a choice card: its name and what it does. */
function ModeOption({ mode, checked, disabled, current, onPick }: {
  mode: HostingStatus["mode"]; checked: boolean; disabled?: boolean; current?: boolean; onPick?: () => void;
}) {
  const logo = mode === "tunnel" ? logos.cloudflare?.src : undefined;
  return <label className="ds-option" aria-disabled={disabled || undefined}>
    <input type="radio" name="mode" value={mode} checked={checked} disabled={disabled} onChange={onPick}
      aria-describedby={checked ? "hosting-mode-hint" : undefined} />
    {/* eslint-disable-next-line @next/next/no-img-element -- a small SVG from the design system */}
    <b>{logo && <img src={logo} alt="" />}{modeNames[mode]}{current && " (current)"}</b>
    <span id={checked ? "hosting-mode-hint" : undefined}>{modeHelp[mode]}</span>
  </label>;
}

function HostingSteps({ current }: { current: SetupStep }) {
  const active = setupSteps.findIndex(([step]) => step === current);
  return <ol aria-label="Hosting setup steps" className="ds-stepper">
    {setupSteps.map(([step, label], index) => <li key={step} aria-current={step === current ? "step" : undefined}
      data-state={index < active ? "done" : undefined}>
      <i aria-hidden="true">{index < active ? <Check size={13} strokeWidth={3} /> : index + 1}</i><span>{label}</span>
    </li>)}
  </ol>;
}

const sharedIngressHelp = "This public mode shares one Traefik listener for the Console hostname and exact aliases for public app routes. Private APIs and recovery are not exposed on that listener.";

function ManagedAppPublication() {
  return <p>Managed provisioning asks the hosting controller to publish the assigned Console URL and configured app hostnames using the same private origin, <code>http://oma-tunnel-origin:8093</code>. App publication requires a compatible controller. After adding app domains, rerun <code>oma console provision</code> on the host.</p>;
}

function CloudflareRoute({ consoleUrl, origin, phase, focus }: { consoleUrl: string; origin?: string; phase: "waiting" | "ready"; focus: boolean }) {
  const hostname = URL.parse(consoleUrl)?.hostname;
  return <section className={setupCard} aria-labelledby="hosting-publish-title">
    <div className="hosting-fields">
      <h3 id="hosting-publish-title" tabIndex={-1} ref={focus ? focusHeading : undefined}>Publish the Console hostname</h3>
      {phase === "waiting" && <p>Wait for the connector and hostname to be ready. Use <strong>Check status</strong> to continue.</p>}
      {phase === "ready" && <p>The connector is ready. If you haven’t published this hostname yet, add the Cloudflare route below.</p>}
    </div>
    {phase !== "waiting" && <>
      <ol>
        <li>In Cloudflare, choose <strong>Routes → Add route → Published application</strong>.</li>
        <li>Enter the route details:
          <dl className="hosting-route">
            {hostname && <><dt>Full hostname</dt><dd><code>{hostname}</code></dd></>}
            <dt>Service URL</dt><dd>{origin ? <code>{origin}</code> : "Shown after applying"}</dd>
            <dt>Path &amp; HTTP Host Header</dt><dd>Leave both blank.</dd>
          </dl>
        </li>
        <li>Save the route. Cloudflare creates the DNS record automatically.</li>
        {phase === "ready" && <li><strong>Verify public access.</strong> From another network, open the Console address. Check the expected Console and a valid HTTPS certificate before signing in.</li>}
      </ol>
      <div><CloudflareDashboardLink page="tunnels" /></div>
      <details className="ds-details hosting-details">
        <summary>Hostname, origin, and app alias details</summary>
        <div className="hosting-fields">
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
  return <div className="hosting-fields">
    <h3>Set up public DNS</h3>
    <ol>
      <li>Add an <strong>A record</strong> for the Console hostname: <code>{hostname}</code></li>
      <li>Point it to {direct ? "your server’s public IPv4 address" : "your proxy’s public IPv4 address, not OMA’s private listener"}.</li>
      <li>Add DNS for each app alias you want to publish.</li>
    </ol>
    <details className="ds-details hosting-details">
      <summary>DNS and listener details</summary>
      <div className="hosting-fields">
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

/** Connect-first progress while an untunneled mode is still applied. */
function privateConnectorStage(status: HostingStatus) {
  if (status.mode === "tunnel" || status.mode === "managed-tunnel" || status.managed) return;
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
  // Public modes keep their own status headline; the connector shows in its own row.
  const connector = mode === "local" ? privateConnectorStage(status) : undefined;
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

  const tone = caution || controllerState === "failed" ? "warn" : publicAccess === "verified" || publicAccess === "confirmed" ||
    label === "Private access verified" || label === "Applied" && mode === "local" ? "good" : waiting ? "busy" : undefined;
  const logo = mode === "tunnel" || connector ? logos.cloudflare?.src : undefined;
  const notes = [
    connector === "connected" && "The Console is still private. Set its public hostname next.",
    connector === "retry" && "The connector is not ready on the OMA host. No public hostname has been configured.",
    mode === "public-http" && "Public HTTP is unencrypted and can only be enabled from the OMA CLI. The Console and exact app aliases use the same port.",
    privateManaged && "The assigned Console URL is not published yet. Continue using private recovery.",
    checksPublicAccessAutomatically(status) && "Checking automatically for public access.",
    !connector && transition?.message,
    waiting && "Check status again after the host is ready.",
  ].filter((note): note is string => Boolean(note));

  return <div className="ds-facts" role="status">
    <h3>Current hosting</h3>
    <div className="ds-kv"><span>Mode</span><b>
      {/* eslint-disable-next-line @next/next/no-img-element -- a small SVG from the design system */}
      {logo && <img src={logo} alt="" />}{modeNames[mode]}
      <span className="ds-status" data-tone={tone} title={publicAccess === "verified" ? status.publicVerifiedAt : undefined}><i aria-hidden="true" />{label}</span>
    </b></div>
    <div className="ds-kv"><span>{privateManaged ? "Private recovery address" : "Console address"}</span><b>{consoleUrl}</b></div>
    {!connector && status.connectorState && <div className="ds-kv"><span>Connector</span><b>{status.connectorState[0].toUpperCase() + status.connectorState.slice(1)}</b></div>}
    {publicAccess === "verified" && <div className="ds-kv"><span>Last check</span><b>Verified automatically{verifiedOn(status.publicVerifiedAt)}</b></div>}
    {publicAccess === "confirmed" && <div className="ds-kv"><span>Last check</span><b>Confirmed by an operator from another network</b></div>}
    {controllerState && <div className="ds-kv"><span>Controller</span><b>Hosting controller: {controllerState}</b></div>}
    {notes.map((note) => <p key={note} className="ds-note">{note}</p>)}
  </div>;
}

function verifiedOn(at?: string) {
  const date = at ? new Date(at) : undefined;
  return date && !Number.isNaN(date.valueOf())
    ? ` on ${date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })}` : "";
}

function HostingInput({ label, name, hint, ...props }: ComponentProps<"input"> & { label: string; name: string; hint?: string }) {
  const id = `hosting-${name}`;
  return <div className="ds-field">
    <label htmlFor={id}>{label}</label>
    <input className="ds-input" name={name} id={id} aria-describedby={hint ? `${id}-hint` : undefined} autoComplete="off" spellCheck={false} {...props} />
    {hint && <small id={`${id}-hint`}>{hint}</small>}
  </div>;
}

function httpsOrigin(value?: string) {
  if (!value || !/^https:\/\/[^\s/@?#\\]+\/?$/i.test(value)) return;
  const url = URL.parse(value);
  if (url?.protocol === "https:") return url.origin;
}

const trustedControllerHelp = "Ask your host administrator to set hosting.trustedProvisioningUrl to the trusted controller origin (HTTPS), then check status again.";

export function HostingModeFields({ mode, status }: { mode: HostingInputMode; status: HostingStatus }) {
  if (mode === "local") return <p>Keep the Console on its private loopback address. Access it from the host or through SSH port forwarding.</p>;
  if (mode === "managed-tunnel") {
    const trustedOrigin = httpsOrigin(status.provisioningUrl);
    if (!trustedOrigin) return <p>{trustedControllerHelp}</p>;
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
      <h4>Set the Console URL</h4>
      <p>Choose an unused hostname in a Cloudflare DNS zone you control.</p>
      {consoleUrl}
      <div><CloudflareDashboardLink page="tunnels" /></div>
    </>;
    return <>
      <div className="hosting-fields">
        <h4>Connect the Cloudflare tunnel</h4>
        <p>Open your tunnel, choose <strong>Docker</strong>, and copy the install command. Don’t run it: OMA starts the connector.</p>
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
    <details className="ds-details hosting-details">
      <summary>Advanced listener settings</summary>
      <div className="ds-two">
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
  const edit = <button type="button" className="ds-quiet" onClick={onEdit}>Edit settings</button>;
  const managed = result.mode === "managed-tunnel";
  const credential = tunnelCredential["managed-tunnel"];
  return <section className={setupCard} aria-labelledby="hosting-preview-title">
    <div>
      <h3 id="hosting-preview-title" tabIndex={-1} ref={focusHeading}>Review hosting change</h3>
      <p className="ds-note">{result.mode === "tunnel" ? "No hostname changes have been made." : "No changes have been made."}</p>
    </div>
    <div className="ds-box">
      <strong>{modeNames[result.mode]}</strong>
      {(!managed || httpsOrigin(result.consoleUrl)) && <code>{result.consoleUrl}</code>}
    </div>
    {managed && managedSetup && <dl className="hosting-route">
      <dt>Provisioning URL: </dt><dd>{managedSetup.provisioningUrl}</dd>
      <dt>Installation ID: </dt><dd>{managedSetup.installationId}</dd>
    </dl>}
    <ul>
      <li>Keep private access open. Applying can briefly disconnect you and require signing in again.</li>
      {result.stopsOwnConnector && <li>OMA will stop its local Cloudflare connector after the replacement is ready on this host. The Cloudflare tunnel and its DNS records are not changed.</li>}
      {result.mode === "local" ? <li>Public access to the Console and app aliases will stop. Saved aliases stay configured.</li> :
        <li>Public hosting turns off public sign-up. Existing app domains may change reachability or have downtime.</li>}
      {managed && <li>The controller assigns the Console URL. Enrollment locks the hosting mode and Console address.</li>}
    </ul>
    {result.appDomains.length > 0 && <details className="ds-details hosting-details">
      <summary>Existing app domains ({result.appDomains.length})</summary>
      <ul aria-label="Existing app domains">
        {result.appDomains.map((domain) => <li key={domain}>{domain}</li>)}
      </ul>
      {result.mode !== "local" && <p>Review existing DNS and edge routes, including wildcards, that could expose these aliases.</p>}
    </details>}
    {result.mode === "tunnel" && <p>After applying, publish the hostname in Cloudflare. No separate DNS setup is needed.</p>}
    {result.dnsRequired && (result.mode === "direct" || result.mode === "external") && <p>After applying, configure DNS and verify the address.</p>}
    {managed ? <form className="hosting-fields" method="post" onSubmit={(event) => {
      event.preventDefault();
      const field = event.currentTarget.elements.namedItem(credential.name);
      if (field instanceof HTMLInputElement) onApply(field);
    }}>
      <HostingInput label={credential.label} name={credential.name} type="password" required autoCapitalize="none"
        maxLength={credential.maxLength} pattern="\S+" hint={credential.hint} />
      <div className="ds-row"><Cushion type="submit" tone="navy" size="control">Apply hosting changes</Cushion>{edit}</div>
    </form> : <div className="ds-row"><Cushion type="button" tone="navy" size="control" onClick={() => onApply()}>Apply hosting changes</Cushion>{edit}</div>}
  </section>;
}

function focusHeading(node: HTMLHeadingElement | null) { node?.focus(); }

function editableMode(next: HostingStatus, keepTunnel = false): HostingStatus["mode"] {
  if (next.mode !== "tunnel" && next.mode !== "managed-tunnel" && next.applied && !next.managed &&
    (keepTunnel || privateConnectorStage(next))) return "tunnel";
  return next.mode === "tunnel" ? "local" : next.mode;
}

const readHostingStatus = (signal: AbortSignal) => requestHosting(undefined, signal);

function HostingNextSteps({ status, expanded }: { status: HostingStatus; expanded: boolean }) {
  const { mode, consoleUrl, applied, transition, connectorState } = status;
  if (mode === "local") return expanded ? <p className={setupCard}>
    {applied ? "Private access is configured. No DNS or public route is needed." : "Check status again once the host applies private access."}
  </p> : null;
  if (mode === "tunnel") return !isPublicAccessRecorded(status) && connectorState !== "disabled" && status.origin ?
    <CloudflareRoute consoleUrl={consoleUrl} origin={status.origin} phase={applied && connectorState === "ready" ? "ready" : "waiting"} focus={expanded} /> : null;
  if (mode === "managed-tunnel") return <details className="ds-details hosting-details">
    <summary>How the controller publishes domains</summary>
    <div><ManagedAppPublication /></div>
  </details>;
  if (mode === "public-http") return <details className="ds-details hosting-details">
    <summary>DNS for app aliases</summary>
    <p>The Console’s IPv4 address does not need DNS. For an app alias, point DNS at that IPv4 address and use the Console’s public port.</p>
  </details>;
  if (!applied || isPublicAccessRecorded(status)) return null;
  const steps = <div className="hosting-fields">
    <PublicDnsGuide mode={mode} consoleUrl={consoleUrl} />
    <CloudflareDashboardLink page="dns" />
    {transition?.state !== "live" && <p>From another network, verify DNS, a valid HTTPS certificate, and the expected Console before signing in.</p>}
  </div>;
  return expanded ? <section className={setupCard} aria-label="Finish public setup">{steps}</section> :
    <details className="ds-details hosting-details">
      <summary>DNS and verification</summary>
      <div>{steps}</div>
    </details>;
}

/** Private recovery: how to get back in if the public Console stops answering. */
function PrivateRecovery() {
  return <details className="ds-details">
    <summary>Private recovery</summary>
    <p>Keep SSH or local host access open. If the public Console stops responding, open the configured loopback Console from the host or over SSH port forwarding (default <code>http://localhost:3000</code>). Run <code>oma doctor</code> from the installation directory.</p>
  </details>;
}

export function HostingEditor({ initial, children }: { initial: HostingStatus; children?: ReactNode }) {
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
  // A tunnel can replace any applied untunneled mode; a hosting controller only enrolls a private installation.
  const tunnelBlocked = status.mode === "tunnel" ? "current" : !status.applied ? "pending" : undefined;
  const managedBlocked = status.mode === "managed-tunnel" ? "current" : status.mode !== "local" ? "private" : !status.applied ? "pending" : undefined;
  if (!tunnelBlocked) editableModes.push("tunnel");
  if (!managedBlocked) editableModes.push("managed-tunnel");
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

  // The choose step carries these in its card; other steps show them in a card of their own.
  const help = <>
    <details className="ds-details">
      <summary>App addresses</summary>
      <p>Each app has its own domains. Go to <Link href="/apps">Apps</Link>, pick an app and open Domains.</p>
    </details>
    {status.mode !== "local" && <details className="ds-details">
      <summary>What public hosting exposes</summary>
      <p>{sharedIngressHelp}</p>
    </details>}
    {children}
  </>;

  return <div className="hosting">
    <section aria-label="Current hosting" className="ds-panel ds-section">
      <div className="hosting-current">
        <HostingStatusView status={status} />
        <div className="ds-row">
          <Cushion type="button" size="xs" disabled={!!busy || !!plan} onClick={checkStatus}>
            <RefreshCw size={14} strokeWidth={2.4} aria-hidden="true" />{busy === "check" ? "Checking…" : "Check status"}
          </Cushion>
          {canResume && <Cushion type="button" tone="navy" size="xs" disabled={!!busy || uncertain || applying} onClick={resume}>Resume provisioning</Cushion>}
        </div>
      </div>
      {status.mode !== "local" && <p className="ds-note">OMA doesn’t watch whether the address stays reachable from outside. Check it from another network after any change.</p>}
    </section>
    {busy === "apply" && <p className="ds-saved" role="status">Applying hosting changes…</p>}
    {error && <p className="ds-warn" data-tone="bad" role="alert">{error}</p>}
    {uncertain && <p className="ds-note">Check status before retrying. If the Console is unreachable, use private recovery below.</p>}
    {(showWizard && step !== "choose" || step === "finish" || busy === "apply" && !!plan) && <HostingSteps current={plan ? "review" : step} />}
    {showWizard && step === "choose" && <section className={setupCard} aria-labelledby="hosting-choose-title">
      <h3 id="hosting-choose-title">Change how the Console is reached</h3>
      <HostingSteps current="choose" />
      <div id="hosting-mode" role="radiogroup" aria-label="Hosting mode" className="ds-options">
        {status.mode === "public-http" && <ModeOption mode="public-http" checked disabled current />}
        {(["local", "direct", "external", "tunnel", "managed-tunnel"] as const).map((value) => editableModes.includes(value)
          ? <ModeOption key={value} mode={value} checked={mode === value} disabled={!!busy}
            onPick={() => { setMode(value); setError(undefined); }} />
          : <ModeOption key={value} mode={value} checked={false} disabled current={status.mode === value} />)}
      </div>
      {tunnelBlocked === "pending" ? <p className="ds-note">Wait for the current hosting to be applied before setting up a tunnel.</p> :
        managedBlocked === "private" ? <p className="ds-note">Managed tunnel enrolls only a Private only installation. Switch to Private only first to use a hosting controller.</p> :
        managedBlocked === "pending" && <p className="ds-note">Wait for private hosting to be applied before setting up a managed tunnel.</p>}
      <div><Cushion type="button" tone="navy" size="control" disabled={!!busy || mode === "public-http"}
        onClick={() => setStep("configure")}>Continue</Cushion></div>
      {help}
    </section>}
    {showWizard && step === "configure" && mode !== "public-http" && <form method="post" onSubmit={submit} hidden={!!plan}>
      <fieldset className={setupCard} disabled={!!busy || !!plan}>
        <h3 tabIndex={-1} ref={plan ? undefined : focusHeading}>{modeNames[mode]}</h3>
        <div className="hosting-fields">
          <HostingModeFields key={`${mode}-${formVersion}`} mode={mode} status={status} />
          {mode === "tunnel" && connector === "starting" && <p className="ds-note">Use <strong>Check status</strong> before setting the Console URL.</p>}
        </div>
        <div className="ds-row">
          {needsConnect ? connector !== "starting" &&
            <Cushion type="submit" tone="navy" size="control">{busy === "connect" ? "Connecting…" : connector === "retry" || error ? "Try connecting again" : "Connect tunnel"}</Cushion> :
            <Cushion type="submit" tone="navy" size="control" disabled={!canPreview}>{busy === "plan" ? "Preparing review…" : "Review change"}</Cushion>}
          <button type="button" className="ds-quiet" onClick={() => { setStep("choose"); setError(undefined); }}>Back</button>
        </div>
      </fieldset>
    </form>}
    {!editingDisabled && plan && busy !== "apply" && <HostingPlanReview result={plan.result} managedSetup={plan.inputs.mode === "managed-tunnel" ? plan.inputs : undefined}
      onApply={confirm} onEdit={() => setPlan(undefined)} />}
    {!editingDisabled && (readOnly || !plan && step !== "configure") && <HostingNextSteps status={status} expanded={step === "finish"} />}
    {!editingDisabled && canConfirmPublicAccess(status) && !plan && !applying && <section className={setupCard} aria-labelledby="hosting-confirm-public">
      <h3 id="hosting-confirm-public">Verify the Console address</h3>
      <p>{status.mode === "public-http"
        ? "From an allowed client outside this host, open the address and check that it reaches the expected Console. The connection is unencrypted."
        : "From another network, open the address and check that it reaches the expected Console with a valid HTTPS certificate before signing in."}</p>
      <div><Cushion type="button" tone="navy" size="xs" disabled={!!busy || uncertain} onClick={confirmPublicAccess}>
        {busy === "confirm" ? "Recording…" : "Confirm public access"}
      </Cushion></div>
    </section>}
    {showWizard && step === "finish" && <div><Cushion type="button" size="xs" onClick={() => setStep("choose")}>Change hosting again</Cushion></div>}
    {editingDisabled ? <p className="ds-note">The host operator has disabled Hosting changes in the Console.</p>
      : status.mode === "tunnel" && readOnly ? <details className="ds-details hosting-details">
      <summary>Switch away from this tunnel</summary>
      <p>Disable the existing tunnel on the host (<code>oma tunnel disable --apply</code>), then check status from the private Console.</p>
    </details> : readOnly && <p className="ds-note">The hosting provider manages this installation’s mode and Console address.</p>}
    {!(showWizard && step === "choose") && <section className="ds-panel ds-section hosting-card" aria-label="Hosting help">{help}</section>}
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

  return <section className="hosting" aria-label="Console hosting">
    {load.status === "loading" && <p role="status" className="ds-note">Loading hosting settings…</p>}
    {load.status === "unavailable" && <div className="ds-row">
      <p className="ds-problem" role="alert">{load.error}</p>
      <Cushion type="button" size="xs" onClick={() => setLoad({ status: "loading" })}>Retry</Cushion>
    </div>}
    {load.status === "ready" ? <HostingEditor initial={load.hosting}><PrivateRecovery /></HostingEditor> : <PrivateRecovery />}
  </section>;
}
