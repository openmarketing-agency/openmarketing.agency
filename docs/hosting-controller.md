# OMA Cloud integration: VM enrollment and Console provisioning

This guide is for the Cloud backend team. It describes the controller API and worker needed to drive the VM-side commands in [PR #86](https://github.com/openmarketing-agency/openmarketing.agency/pull/86). The OSS repository implements the VM client, not the Cloud services described here. Pin a CLI artifact with these commands and a compatible Console image with the private owner-bootstrap helper. Test both artifacts together; a merge into `main` is not a release.

**Scope:** one private Agent37 VM, one OMA installation, one Cloudflare named tunnel, and one stable OMA-owned Console hostname. Enrolled app domains, Cloudflare for SaaS, and customer DNS are out of scope for this version. No public VM bootstrap endpoint, Agent37 public port, or Agent37 exec fallback is needed.

## 1. Separate the two flows

```text
Browser → Next.js Cloud API → durable provisioning job
                                ├─ Agent37 API: create/start/manage the VM
                                └─ SSH worker: run OMA commands inside the VM

OMA CLI on VM → outbound HTTPS → Cloud controller → Cloudflare API
Browser → Cloudflare HTTPS → that VM's tunnel → Traefik :8093 → Console
```

Use a long-running Node.js worker for SSH, not a browser call or a request that waits for the VM to boot. The Next.js API authenticates the user, derives the tenant, authorizes the action, and queues a job; it never accepts an arbitrary SSH hostname, remote command, or provider account from the browser. The worker looks up the exact Agent37 workspace and instance ID from the Cloud installation record. The VM-facing HTTPS API is separate from the signed-in Cloud UI API and does not use browser cookies.

## 2. Reserve the installation and credentials

Reserve tenant capacity **before** creating the VM. Create the immutable installation ID and reserve a globally unique hostname in an OMA-operated zone, for example `c-example.console.example.com`. Bind the actual Agent37 workspace and instance ID returned by Cloud's own provisioning call before issuing the enrollment token. The VM supplies neither a tenant ID nor proof of VM identity in its enrollment request. The installation ID is a lookup key, not an authenticator.

Persist at least the following (table names and state names are suggestions, not wire fields):

| Record | Required information and constraints |
| --- | --- |
| Installation | `installationId`, authenticated `tenantId`, quota reservation, Agent37 workspace and instance IDs, pinned CLI/Console versions, fixed `consoleUrl`, state. Unique VM binding and normalized hostname; never replace these silently. |
| Bootstrap grant | Installation, token digest, expiry, revocation/consumption state, and the accepted enrollment attempt. Use a short-lived random bearer; at most one outstanding grant per installation. If the worker needs the raw token across a retry, use a short-lived protected secret reference, not plaintext job data. |
| Enrollment attempt | Installation, accepted token digest, `Idempotency-Key`, request fingerprint, attempt state, and bounded encrypted replay response. Persist the selected outcome before replying. |
| Installation credential | Revocable, high-entropy bearer; store a digest for lookup and bind it to exactly one installation, with a separate credential type from the bootstrap grant. |
| Provider resources | Cloudflare account, zone, tunnel ID, DNS record ID, normalized route intent and last verified state. Persist operation intent before provider writes. |
| Provisioning job | Installation, current step, retry state, and sanitized diagnostics. Serialize work per installation with a durable claim/lease; do not keep a database transaction open during SSH or provider calls. |

The **Agent37 API key**, **SSH private key**, and **Cloudflare management credential** stay with Cloud services. The **enrollment token** is only for the initial claim. The **installation token** authorizes later controller calls; the distinct **connector token** authorizes `cloudflared` for the named tunnel only. OMA writes the latter two to protected files: `.oma/cloud/installation-token` and `.oma/managed-tunnel/connector-token`. The VM does not store the one-time enrollment token. Never expose these values in browser state, command arguments, URLs, job records, logs, tracing, or support bundles. Possession of the bootstrap bearer is not hardware attestation; trusted dispatch to the reserved VM is part of the security model.

## 3. Implement the SSH worker

Use the Agent37 API to create or power on the recorded VM. For in-VM commands, use OpenSSH with the Agent37 CLI's WebSocket proxy. The proxy requires the workspace API key and the SSH server requires the registered keypair; Agent37 registers SSH keys per workspace, not per VM. The documented setup relies on the authenticated proxy for target routing and disables host-key pinning because host keys can change on relocation. Review that trust assumption before production, and isolate automation credentials and workspace access accordingly.[1]

Use a dedicated worker identity, a fixed command set, and a pinned install directory and executable. Run OpenSSH non-interactively (`-T`, `BatchMode=yes`) without a local shell. OpenSSH still passes remote command text to a remote shell: use a fixed wrapper or correctly quote validated arguments; do not concatenate a browser-supplied command. Pipe only the one-line secret to the child process's stdin and close it. Do not use a TTY, `sudo -S`, environment variables, or `echo TOKEN` in the remote command. Capture exit status, bounded output and timeouts; make SSH connection deadlines distinct from job deadlines. Do not keep an idle connection open between jobs.

Execute each step from the installation directory. Initial native installation must use `sudo` from the intended **non-root** OS account, not a direct root login: OMA pins that account to run the Agent. Later commands require administrator privileges in that same directory. On a non-root automation session, use `sudo -n` only if the image's sudo policy permits these exact commands without prompting. See the [CLI installation prerequisites](../oma-cli/README.md#host-requirements-and-lifecycle).

| Order | Command on VM | Worker behavior |
| --- | --- | --- |
| 1 | `sudo oma install <stack-version>` then `sudo oma start` | Pin the compatible artifacts, verify local readiness, and keep the Console private. On a retry, inspect the installed pin and stack status instead of blindly reinstalling. |
| 2 | `sudo oma hosting enroll --provisioning-url <controller-origin> --installation-id <id> --enrollment-token-stdin --output json` | Send the enrollment token only on stdin. Success returns `installationId` and `provisioningUrl`, not credentials. Match both to the job record. Enrollment does not start the connector or publish a route. |
| 3 | `sudo oma tunnel start --output json` | No stdin or extra identity flags. Require `{"state":"ready"}`. This enables the local connector and verifies its origin peer; it publishes nothing. Ordinary `oma start` restores an enabled connector. |
| 4 | `sudo oma register --email <owner-email> --password-stdin --output json` | Send the user-authorized password via the protected stdin stream; or pause the job for the owner to use the private Console over SSH. Registration success is `{"registered":true}`. Do not reset an existing owner on retry or treat an existing account as proof it belongs to the expected customer. |
| 4b (optional) | `sudo oma configure-agents --settings-stdin --output json` | For a hosting service that supplies the model: send one line of JSON on stdin with `provider`, `modelId`, an HTTPS `baseUrl`, `modelKey` and optionally `reasoningEffort`, `composioUrl`, `composioKey` and `composioHeader` (`x-api-key` or `x-consumer-api-key`, for keys without an `ak_`/`ck_` prefix). Both agents get the model and the default agent gets Composio, the same as saving the Console's agent setup, and the owner skips that screen. Success is `{"configured":true,"kept":false}`; `{"configured":false,"kept":true}` means the owner already finished setup and their settings were left alone. Requires a registered owner. Use keys scoped to this installation: the owner can read them in the agents' settings. |
| 5 | `sudo oma console provision --output json` | Requires a running Console with an owner and a ready connector. The command prepares the hostname, applies secure cookies and a managed URL, closes registration, may restart the stack, and verifies the local route before asking Cloud to activate it. Record the returned `consoleUrl` and `status`; `pending` is not a completed installation. |

Enrollment locks the hosting mode and Console URL in the interactive Console and CLI even if connector start or publication fails. Keep following the same reservation on retry; do not change modes. The [interactive setup flow](hosting-modes.md#5-managed-tunnel--connect-a-hosting-controller-managed-tunnel) does not replace these separate automation steps.

For local development, run the same worker and SSH command contract against a disposable Linux `sshd` with a controller fixture over TLS. Only the SSH target/transport configuration changes; do not replace production SSH command handling with a different HTTP workflow.

## 4. Implement the VM-facing HTTPS API

The CLI pins `--provisioning-url` to the configured HTTPS **origin** (scheme, host, optional port; no path prefix). Use a valid TLS certificate and serve routes directly without redirects. The CLI sends `Accept: application/json` and `Content-Type: application/json`, allows **15 seconds per request**, rejects non-2xx replies and redirected responses, and bounds the response body to **64 KiB**. Return small JSON responses with `Cache-Control: no-store`; exclude authentication headers and enrollment response bodies from proxies' and application logs. Report detailed sanitized failure reasons in the controller's job state, since the CLI does not surface error bodies. `installationId` matches `[A-Za-z0-9_-]{1,128}` and is case-sensitive. The bootstrap token should be short enough for the CLI's **4,096-byte** stdin limit, including a trailing newline if used. An opaque base64url token without padding is suitable for the bootstrap and installation bearers.

### `POST /v1/installations/{installationId}/enroll`

- Header: `Authorization: Bearer <enrollment-token>`; `Idempotency-Key: <CLI-generated UUIDv4>`. The JSON body is `{"installationId":"inst_example"}`. Bind the path ID, body ID, and token's reserved installation before allocating any provider resource. Require a pre-existing reservation and recorded VM; never create an installation or consume new quota from this endpoint.
- Ensure there is exactly one owned, remotely managed named tunnel for this installation. Create or reconcile it with deny-only ingress (`{"service":"http_status:404"}`) and no public hostname or DNS record. This can be prepared before token delivery once the VM is reserved so the request fits the client deadline. Fetch that tunnel's connector token and issue one distinct installation token.
- Return `200` with **exactly** the three fields below. Do not return a generic job response, `202` with a pending shape, or a response envelope. Both credential strings are bounded to 16,384 characters by the client. The connector credential must be the provider's opaque token, not a tunnel ID or management credential.

```json
{"installationId":"inst_example","installationToken":"INSTALLATION_TOKEN_PLACEHOLDER","connectorToken":"CONNECTOR_TOKEN_PLACEHOLDER"}
```

**Retry requirement:** treat the grant as single-use for creating an enrollment, not as single-delivery for its response. Atomically bind the first accepted request to the installation, grant digest and exact key. Preserve the same encrypted response for a bounded retry window so a lost reply can be replayed only for the same authenticated token, installation, key and request—even if the grant has already been consumed. Reject different keys or installations, revoked grants, and attempts outside the allowed window. The CLI persists its generated key before sending and reuses it after a timeout; the worker should resend the same grant for that attempt and must not clear VM state to try again. If a grant expired before any claim, issue a replacement for the same reservation after checking that no enrollment was accepted. If acceptance is uncertain or the replay window has closed, reconcile and use an explicit recovery procedure; do not allocate a second tunnel or silently rotate tokens. A queued/incomplete enrollment can return a retryable failure rather than returning a success shape without credentials.

### `POST /v1/installations/{installationId}/console/prepare`

- Header: `Authorization: Bearer <installation-token>`. Body: `{}`. Resolve identity from the bearer and require the URL ID to match it. Do not accept a hostname from the request.
- Return `200` with the stable reservation below. No Cloudflare route or DNS mutation here. `consoleUrl` is a bare standard-port `https://` origin with a public DNS hostname and no path, query or fragment; keep it in the controller's owned zone and at most 512 characters. Every retry returns the same URL.

```json
{"consoleUrl":"https://c-example.console.example.com"}
```

### `POST /v1/installations/{installationId}/console/activate`

- Header: `Authorization: Bearer <installation-token>`. The VM sends the applied `consoleUrl` and its verified internal origin after local checks succeed.

```json
{"consoleUrl":"https://c-example.console.example.com","origin":"http://oma-tunnel-origin:8093"}
```

- Require the URL to equal the stored reservation and the origin to equal `http://oma-tunnel-origin:8093` for this client version. Use the server-owned constant in the provider configuration; do not fetch the supplied origin, accept arbitrary URLs, or route using caller-supplied provider IDs. Authenticate against the enrolled installation and require the previous prepare step. The CLI's request indicates it passed its local checks; it is not independent attestation.
- Persist activation intent and enqueue reconciliation keyed by installation and reserved hostname. The CLI sends **no `Idempotency-Key`** on either Console call; deduplicate by durable installation/reservation state. Return `200` or `202` with `{ "consoleUrl": "<the same URL>", "status": "pending" }` while applying or verifying. Return `200` with `status: "live"` only after readback and public verification. A provider conflict or terminal failure is not `live`; keep the reason in Cloud job state. After an uncertain result, retry the same `oma console provision`; do not change the hostname or build a second tunnel.

### `POST /v1/installations/{installationId}/apps/activate`

- VM-side `oma console provision` calls this after Console activation is accepted, if there are any configured public aliases on enabled apps. It uses the same installation bearer and the same private Traefik origin. It does not request generated default names, private app routes, or a second tunnel.
- Body: `{"consoleUrl":"https://c-example.console.example.com","origin":"http://oma-tunnel-origin:8093","hostnames":["blog.example.com"]}`. Require the installation and Console reservation to match, require an accepted Console activation, and preflight every exact hostname (one to 128) against the installation's allowed zones or separately verified domain ownership and quotas. The installation bearer alone does not authorize claiming a hostname. Reject wildcard, foreign, reserved, or conflicting names; do not overwrite other routes or DNS. Use the controller-owned Service URL constant, not a destination provided by the VM.
- Reconcile only the requested names as exact Published application routes and DNS records on the same tunnel, preserving the incoming `Host`, the Console route, other authorized app routes, and the final 404 fallback. Journal and read back the writes. Retries are additive and idempotent by installation and hostname; removing provider routes/DNS is a separate authorized operation, not inferred from omitted names.
- Return `200` or `202` with the exact requested `hostnames` and `status: "pending"` while any are unverified. Return `200` and `status: "live"` only after every requested hostname resolves, presents a valid certificate, and reaches its expected app. An older controller can keep provisioning the Console; the VM will report unconfirmed app publication if this endpoint is unavailable.

## 5. Reconcile Cloudflare and verify handoff

1. Load the installation's recorded tunnel and zone. Confirm provider ownership and preflight the exact hostname. Journal the intended mutation before writing. Adopt an existing record only if it matches a previously recorded owned resource or a verifiable, journaled operation; stop for foreign, missing, or changed ownership. A matching name or target is not enough.
2. Ensure the assigned Console hostname has an exact tunnel route to the VM's Traefik service URL, with `http_status:404` as the final fallback. Leave `httpHostHeader` unset so Traefik sees the original `Host`. Read the tunnel config back. Traefik accepts the assigned Console hostname and explicitly configured public app hostnames from the verified connector socket peer. The Console activation endpoint authorizes publication of the assigned Console hostname only; app hostname routing and DNS at Cloudflare are separate controller responsibilities. Do not remove separately authorized app routes when reconciling the Console route. The internal listener is not an internet-facing endpoint.

```json
{"config":{"ingress":[{"hostname":"c-example.console.example.com","service":"http://oma-tunnel-origin:8093"},{"service":"http_status:404"}]}}
```

3. Create the proxied CNAME in the owned Console zone to `<tunnel-id>.cfargotunnel.com`; store its returned ID and read back the exact record. This target routes only from DNS in the same Cloudflare account.[2] Configure/verify HTTPS redirection for that hostname without changing unrelated zone settings. Verify certificate coverage for the actual OMA hostname, not just for the parent zone.
4. Probe the assigned public URL from outside the VM and verify DNS, valid HTTPS for the reserved hostname, and Console readiness. `X-OMA-Core: console` is a useful service marker but **not** an installation identifier. Cross-check the exact DNS record, tunnel ID, route, and connector ownership. For the pilot, verify the expected installation with a controlled sign-in or another installation-specific check after the binding checks; do not hand off a URL that serves an unverified tenant. Keep the result `pending` if the binding or HTTPS proof is inconclusive. Do not follow redirects to another origin to claim readiness.
5. Record `live` and the verification evidence only after those gates pass. Keep SSH/private Console recovery available. If the connector fails later, report the installation as degraded; do not reopen public signup, change its canonical URL, or create a replacement tunnel automatically. Roll back only provider resources whose ownership and current state you can still verify. Keep deliberate credential rotation, revocation, and teardown separate from ordinary retries; the current CLI does not offer a general re-enroll/rotate command.

## Acceptance checks

| Test | Expected outcome |
| --- | --- |
| Local worker against disposable SSH + TLS fixtures | Uses the fixed command set, correct working directory, no TTY, and secrets only on stdin. Exits/timeouts are bounded; no secret enters stdout, stderr, argv, jobs, or traces. |
| Failed enrollment cases | Unknown installation, wrong tenant/grant, expired unclaimed grant, malformed responses and wrong token type are denied without creating new installations, tunnels, or routes. |
| Lost response, concurrent retry, worker crash | Same authorized attempt returns the same credentials and one tunnel. Lost activation response reconciles one DNS record and one route. Conflicting provider drift stops writes. |
| Publication gates | Enrollment and connector startup publish nothing. Missing owner or unready connector prevents activation. Prepare alone changes no provider resources. Wrong URL/origin is refused. DNS or cert pending is never reported `live`. |
| Authorized Agent37/Cloudflare pilot | Two VMs under separate test installation records, with distinct Console hosts in an owned test zone. Both URLs reach the expected VM, cross-installation credentials/unknown hosts fail closed, and stopping one connector leaves the other and private recovery available. |

## Source references

- OMA client: [enrollment and HTTP contract](../oma-cli/src/hosting-enrollment.ts), [host command orchestration](../oma-cli/src/hosting-command.ts), [Console activation checks](../oma-cli/src/hosting-console.ts), and [protocol fixtures](../oma-cli/tests/hosting-console.test.ts).
- The [operator-managed Cloudflare adapter](../oma-cli/src/managed-tunnel-cloudflare.ts) illustrates provider readback and ownership checks. It is **not** the Cloud controller and targets the legacy `:80` origin; do not reuse that port or send its management token to the enrolled VM.

## Sources

[1] https://www.agent37.com/docs/agents-api/ssh.md — Agent37: SSH

[2] https://developers.cloudflare.com/tunnel/routing — Cloudflare: Tunnel routing and DNS
