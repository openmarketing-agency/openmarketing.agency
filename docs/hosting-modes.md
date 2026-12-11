# OMA hosting modes: Console and CLI setup

**Settings → Hosting** sets the ingress mode for the installation and the Console address. Configure individual app aliases under **Apps → select the app → Domains**.

Every public mode uses shared Traefik ingress for the configured Console address and exact aliases of non-private app routes. It does not expose generated app hostnames, private APIs, or recovery. Saving a hostname configures routing in OMA; it does not by itself publish the hostname at your edge or set up DNS. **Private only** has no public ingress.

The private Console and generated app URLs share the same loopback port in every mode (normally `http://localhost:3000` and addresses such as `http://wordpress.localhost:3000`). Switching hosting changes the public listeners, not those URLs. A deliberately configured canonical alias is separate; an app such as WordPress may redirect to it even when opened by its private address.

If a previous release saved a different generated URL, stop OMA, run `oma reconfigure`, then start OMA. For a checkout, stop dev and run `make reconfigure` followed by `make dev`. Reconfigure stages recognizable generated URL changes without starting services. Startup checks the app's settings and new route, and rolls back the migration if verification fails. Apps explicitly stopped stay stopped and finish migrating on their next explicit start. For a single running app outside this workflow, `oma apps domain refresh <app>` refreshes its URL configuration from current routing without changing aliases.

For **Direct HTTPS** and an **External reverse proxy**, configure each hostname's record at your DNS provider. For **Tunnel — your Cloudflare**, use **Open Cloudflare Tunnels** from either screen and add a **Published application** route for the hostname. Cloudflare creates the DNS record in the selected zone; there is no separate DNS step. For **Managed tunnel**, the controller handles publication and DNS. Private only and IPv4-only Public HTTP do not need a public hostname record for the Console.

After publishing, OMA can verify the Console address and each app alias automatically using an [off-host verifier](#automatic-public-access-verification). With no verifier configured, or if the verifier cannot reach the address, open the exact URL from another network. Check that it serves the expected Console or app and, for HTTPS, has a valid certificate. For Public HTTP, check from an allowed client; traffic is unencrypted. Select **Confirm public access** in **Settings → Hosting** for the Console, or alongside the exact alias in **Apps → Domains**. Neither kind of check publishes the address, monitors ongoing availability, or replaces controller status. Private hosting and private app routes do not require confirmation.

Use **Settings → Hosting** or `oma hosting setup --mode …` for the modes below. Public HTTP can only be enabled from the host CLI. These instructions require matching CLI and Console builds that support the chosen mode. Managed hosting requires a compatible controller.

All six modes also work in the full checkout stack (`make dev-install`, then `make dev` or `make dev-background`). Run the CLI examples with `./oma-cli/dist/oma` from the checkout and use the same **Settings → Hosting** controls in the dev Console. `make dev-console` runs only Next.js and does not provide a host stack to configure. Use a separate test hostname and controller reservation, and avoid port conflicts with any other OMA stack on the host.

## Choose a mode

| Mode | Where HTTPS ends | Default OMA listener | Who configures the public Console hostname? | Setup availability |
| --- | --- | --- | --- | --- |
| **Private only** (`local`) | Nowhere; private HTTP | Loopback, normally `localhost:3000` | No public hostname | Console and CLI |
| **Direct HTTPS** (`direct`) | OMA’s Traefik | Public TCP `80` and `443`; private recovery remains on loopback | You point DNS at the server; Traefik obtains the certificate | Console and CLI |
| **External reverse proxy** (`external`) | Your existing proxy or load balancer | HTTP origin, normally `127.0.0.1:8080`; private recovery is separate | You configure DNS, certificates, and forwarding at your edge | Console and CLI |
| **Tunnel — your Cloudflare** (`tunnel`) | Cloudflare | Shared, peer-isolated `http://oma-tunnel-origin:8093` behind an outbound connector; no public inbound VM ports | You configure the hostname in Cloudflare | Private Console or CLI with a connector token |
| **Managed tunnel — hosting controller** (`managed-tunnel`) | Cloudflare | Same shared, peer-isolated HTTP origin; no public inbound VM ports | The controller reserves and publishes the assigned Console hostname | Private Console or CLI with a controller reservation and enrollment token |
| **Public HTTP** (`public-http`) | Nowhere; unencrypted HTTP | Shared IPv4 HTTP listener on the port in the Console URL; private recovery stays on loopback | You supply the reachable IPv4 address; no DNS required for the Console | Host CLI only |

`managed-tunnel` is a Console and CLI mode. The host identifies it from protected enrollment state, even while the installation is still private. Do not set `ingress.mode: managed-tunnel` in YAML.

Run host commands from the OMA installation directory. The examples use a [user-owned stack](../oma-cli/README.md#install-and-manage): run them without `sudo` as the account that installed OMA. For an [administrator-managed stack](../oma-cli/README.md#administrator-managed-installs), use `sudo /usr/local/bin/oma` in place of `oma` and run from `/opt/oma` or your custom installation directory. When supplying a token on standard input, run `sudo -v` first and use `sudo -n /usr/local/bin/oma` so `sudo` cannot prompt for a password there.

`oma install` does not start OMA. Run `oma start` in Private only mode and create the first owner through the private Console or `oma register --email owner@example.com`. `hosting setup` previews by default; rerun with `--apply` to confirm. The CLI shows progress and waits for local activation (up to five minutes after queueing), not for public reachability or pending controller publication. `--output json` emits only the final result on success. Interrupting or timing out while waiting does not cancel the queued worker; use `oma hosting status` to check it later. Keep SSH or other private access open during changes.

## Restrict editing in the Console

Run these commands on the OMA host to make either section read-only independently:

```bash
oma console set settings.hosting false
oma console set apps.domains false
```

`settings.hosting` controls **Settings → Hosting**, including the older Console URL editor. `apps.domains` controls **Apps → Domains**. Both are enabled when unset; use `true` to re-enable editing, subject to the current mode and controller rules. Refresh the relevant Console view to see the change. Existing URLs, routes, connectors, and automatic verification are unchanged. Host commands such as `oma hosting setup` and `oma apps domain` remain available.

## 1. Private only (`local`)

**What changes:** Traefik listens on loopback HTTP. No public hostname, HTTPS certificate, or DNS record is required. Moving a self-hosted installation back to Private removes its public shared ingress, but doesn’t delete saved app aliases or separately managed DNS and public edges.

**From the Console:** Open **Settings → Hosting → Private only**, review what will go offline, and apply. There are no public-domain fields. Reach the Console from the host or through SSH port forwarding. `ports.console` is an advanced host setting, not a field on this screen.

**From the CLI:** This is the default on a fresh install. To switch back from Direct or External:

```bash
oma hosting setup --mode local --plan
oma hosting setup --mode local --apply
```

## 2. Direct HTTPS (`direct`)

**What changes:** Traefik itself becomes the public HTTPS endpoint for the Console and configured app aliases. It listens on `80` for ACME HTTP-01 and on `443` for HTTPS by default. On EC2, point an `A` record for each hostname you intend to publish at the instance’s Elastic IP and allow inbound TCP `80` and `443` in the security group. Keep recovery and Agent ports private. Add an `AAAA` record only if IPv6 actually reaches the server.

The local rootful Docker daemon publishes Traefik's ports, including `80` and `443`; the OMA supervisor does not need `sudo` to bind them. On macOS, the Docker VM must also forward those ports to a Mac interface reachable by clients; a loopback-only forward is not public. See the [Docker and macOS requirements](../oma-cli/README.md#host-requirements-and-lifecycle) before deploying.

**From the Console:** In **Settings → Hosting**, select **Direct HTTPS**, enter the **Console URL** (for example `https://console.example.com`, with no path) and **ACME contact email**, then **Review → Apply**. The **Bind address** and **HTTP port** are advanced and default to `0.0.0.0` and `80` for a fresh Direct configuration. The standard HTTPS port is `443`; changing it is a host setting, not a form field. If you customize the HTTP listener, ACME must still be able to reach it on public TCP `80`.

**From the CLI:**

```bash
oma hosting setup --mode direct --console https://console.example.com \
  --acme-email ops@example.com --plan
oma hosting setup --mode direct --console https://console.example.com \
  --acme-email ops@example.com --apply
```

## 3. External reverse proxy (`external`)

**What changes:** Your edge handles public TLS and forwards HTTP for the Console and configured app aliases to the same Traefik listener. Unlike Private only, OMA has a public HTTPS URL, uses secure cookies, and trusts only the configured proxy peers for the public routes. Keep the origin listener on loopback for a same-host proxy, or use a private interface and restrict the backend firewall to a remote proxy or load balancer. Configure DNS and TLS for every name you publish and preserve the original `Host` when forwarding.

**From the Console:** In **Settings → Hosting**, select **External reverse proxy**, enter the **public Console URL** and **Trusted proxy IPs or CIDRs**, then review and apply. Use the actual socket peers Traefik sees, not `X-Forwarded-For` values. The form accepts up to 32 exact IPs or specific CIDRs, never `/0`. Set the **Bind address** and **HTTP port** under Advanced if needed, and keep the HTTP port separate from private recovery. Configure public DNS, TLS, and the HTTP-to-HTTPS redirect at the edge.

**From the CLI:** The bind address and peer below are examples; substitute the local private interface and observed proxy source address. Repeat `--trusted-proxy` for additional peers.

```bash
oma hosting setup --mode external --console https://console.example.com \
  --trusted-proxy 192.0.2.10/32 --bind-address 10.0.1.5 --http-port 8080 --plan
oma hosting setup --mode external --console https://console.example.com \
  --trusted-proxy 192.0.2.10/32 --bind-address 10.0.1.5 --http-port 8080 --apply
```

## 4. Tunnel — bring your own Cloudflare (`tunnel`)

**What changes:** Cloudflare terminates TLS and reaches the VM through an outbound `cloudflared` connector. The connector forwards to the peer-isolated Traefik listener at `http://oma-tunnel-origin:8093`. You own the Cloudflare tunnel and decide which configured hostnames to publish at the edge. The VM does not need a public IP or public ports `80`/`443`.

**From the private Console:**

1. From any applied mode except a tunnel (**Private only**, **Direct HTTPS**, **External reverse proxy**, or **Public HTTP**), choose **Settings → Hosting → Tunnel — your Cloudflare**; you don't need to switch to Private only first. Use **Open Cloudflare Tunnels** to create or open your remotely managed tunnel. Choose **Docker** and copy the command Cloudflare shows; do not run it separately.
2. Paste the Docker command or its connector token into OMA and connect. OMA extracts the token without executing the command and starts its own connector. No Console URL is needed yet. While the connector is connected but no hostname is applied, the current hosting mode stays in place and the connector publishes nothing. The connector token is not a Cloudflare management API token.
3. Pick an unused hostname in an active Cloudflare zone, for example `console.example.com`. Enter `https://console.example.com` in OMA, preview the hosting change, and apply it. You do not need to enter the connector token again.
4. In [Cloudflare Tunnels](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel/#2a-publish-an-application), select the tunnel and choose **Routes → Add route → Published application**. For `console.example.com`, pick `example.com` and enter `console` as the subdomain. Confirm **Full hostname** matches OMA. Leave **Path** blank and **HTTP Host Header** unset; use HTTP with the private service `http://oma-tunnel-origin:8093`, not localhost or the public HTTPS URL. Cloudflare creates the DNS record when you save. If a conflicting record exists, check what it serves or use another hostname; don't add a duplicate A or CNAME record.
5. Wait for automatic verification if configured, or open the public HTTPS URL from another network and check that it reaches the expected Console with a valid certificate before selecting **Confirm public access** in **Settings → Hosting**. A connected tunnel does not by itself prove that the public hostname works.

**From the CLI:** `--apply` starts the connector; do not run `oma tunnel start` separately. In Cloudflare, set the public hostname and the private origin printed by OMA, as above. For `--apply`, redirect standard input from an already configured secure source for the connector token. On administrator-managed stacks, `sudo -n` requires existing sudo authorization or a policy that allows the command without prompting.

```bash
oma hosting setup --mode tunnel --console https://console.example.com --plan
oma hosting setup --mode tunnel \
  --console https://console.example.com --connector-token-stdin --apply
```

**Publish an app through the same tunnel:** Save its exact alias in **Apps → select the app → Domains**. Add a Cloudflare **Published application** route for that alias to the same Service URL (`http://oma-tunnel-origin:8093`), with **Path** blank and no HTTP Host Header override. Cloudflare creates the corresponding DNS record. A same-zone wildcard route and DNS record can cover several aliases where supported; Traefik still accepts only exact configured hostnames. Check DNS, HTTPS and the expected app from another network. The connector token does not manage Cloudflare routes or DNS; the [single-zone management API workflow](managed-tunnel.md#existing-host-managed-prototype) is a separate option for unenrolled hosts.

To switch away from your Cloudflare tunnel, choose **Private only**, **Direct HTTPS**, or **External reverse proxy** in **Settings → Hosting** and select **Review → Apply**. On the host, use `oma hosting setup --mode … --plan`, then rerun with `--apply` (also supports **Public HTTP**). There is no separate `oma tunnel disable` step. OMA stops its local connector after the replacement becomes locally ready; it leaves your Cloudflare tunnel, published routes, and DNS records intact. Keep private recovery or SSH open: restarting ingress can briefly interrupt access, and a new public mode still needs its own DNS and reachability checks. The older Cloudflare management workflow still requires a separate disable; controller-managed enrollment remains locked.

## 5. Managed tunnel — connect a hosting controller (`managed-tunnel`)

**What changes:** The controller owns the tunnel, reserves the installation, and assigns a stable Console hostname. The VM receives separate installation and connector credentials, never the controller’s Cloudflare management credential. **OMA locks the mode and Console URL as soon as enrollment succeeds**, before the connector starts or the public URL exists. A failed setup or disconnected connector does not unlock them. Private recovery stays available. Moving out of managed hosting would require a separate controller-led disconnect or migration; there is no mode switch for it.

Managed provisioning asks the controller to publish both the assigned Console URL and configured public app hostnames. The routes share the peer-isolated `http://oma-tunnel-origin:8093` listener, preserving the original `Host`. After adding an alias to an enabled app in OMA, rerun `oma console provision` on the host. App publication requires a controller implementing [the app activation endpoint](hosting-controller.md#post-v1installationsinstallationidappsactivate). Older controllers still support Console provisioning on installations without app aliases to publish.

**From the private Console:** The stack operator first pins the trusted controller using `hosting.trustedProvisioningUrl` in `.oma/config.yaml`. This file is owned by the installing user for a user-owned stack and by root for an administrator-managed stack. In **Settings → Hosting → Managed tunnel**, confirm that HTTPS **Provisioning URL** and enter the reserved **Installation ID**. Review, then supply the **one-time enrollment token** and apply. The provisioning URL is the controller origin, not the Console URL. OMA saves enrollment, starts the connector, and asks the controller to publish the assigned address. If **Resume provisioning** appears, continue without entering a new token. Automated Agent37 provisioning should use the [SSH flow](hosting-controller.md) instead.

**From the CLI:** Start with private OMA and an owner. Obtain the trusted controller origin, reserved ID, and short-lived token. Unlike the separate enrollment-only command, `hosting setup --apply` also queues connector startup and Console provisioning. Confirm the controller origin before supplying the token. For `--apply`, redirect standard input from an already configured secure source for the enrollment token. On administrator-managed stacks, `sudo -n` requires existing sudo authorization or a policy that allows the command without prompting.

```bash
oma hosting setup --mode managed-tunnel --provisioning-url https://hosting.example.com \
  --installation-id INSTALLATION_ID --plan
oma hosting setup --mode managed-tunnel \
  --provisioning-url https://hosting.example.com \
  --installation-id INSTALLATION_ID --enrollment-token-stdin --apply
```

A `pending` provisioning response is not a live URL. Run `oma hosting setup --mode managed-tunnel --resume` to continue with the same reservation and saved credentials. Do not re-enroll because DNS or TLS is pending. The controller automation commands remain separate: `oma hosting enroll` saves enrollment only, `oma tunnel start` starts the enrolled connector only, and `oma console provision` prepares and activates the assigned address. See the [controller integration guide](hosting-controller.md) for the SSH sequence.

## 6. Public HTTP by IP (`public-http`)

Use this for temporary access from a restricted network when you only have an IPv4 address. **HTTP does not protect passwords or session cookies in transit.** Use HTTPS or SSH forwarding for regular access, and do not open the port to the entire internet.

Create the first owner privately. On the OMA host, replace `203.0.113.10` with the IPv4 address that clients use (on EC2, the instance’s public or Elastic IP):

```bash
oma hosting setup --mode public-http --console http://203.0.113.10:8080 --plan
oma hosting setup --mode public-http --console http://203.0.113.10:8080 --apply
```

The first setup requires `--console`; subsequent `public-http` runs can reuse the saved URL. OMA closes registration and rejects a public port that conflicts with the private Console and app port. If an older setup already moved recovery to a fallback port, OMA preserves that private port when changing modes. Status prints the actual recovery URL. The same public port also accepts exact app aliases, not generated URLs, recovery or private APIs. Point each app alias you intend to use at the reachable IPv4 address and include the port in the URL if it is not `80` (for example, `http://cms.example.com:8080`). OMA does not change firewall rules. On EC2, allow inbound TCP `8080` only from the client’s IP or trusted CIDR, then verify the Console and any app alias from that client.

To remove the listener, run `oma hosting setup --mode local --apply` and remove the inbound rule.

## Automatic public access verification

Run the [OMA verifier](../oma-cli/src/public-access-verifier.ts) on a separate Internet-connected host whose DNS and network view you want to test. OMA does not use an OMA-hosted or third-party endpoint by default.

1. On the verifier host, generate a shared token (`openssl rand -hex 32`) into an owner-only file. Under an unprivileged service account, run `OMA_PUBLIC_VERIFIER_TOKEN_FILE=/path/to/token bun run oma-cli/src/public-access-verifier.ts` from a matching checkout. The service listens on `127.0.0.1:8787` by default. Publish only `POST /v1/check` behind an HTTPS reverse proxy with a publicly trusted certificate. Use a separate host without access to private services, and keep the token out of proxy logs.
2. In the OMA installation's `.oma/` directory, create `public-access-verifier.json` with mode `0600`, owned by the account that runs OMA. Its content is `{"origin":"https://verifier.example.com","token":"<the same 64 lowercase hex characters>"}`. Use an HTTPS origin without a path or trailing slash. Do not share the token with the Console, apps, or DNS provider.
3. Once a public Console origin or an app alias is applied and published, the running supervisor tries unsettled targets in the background, with another pass about 30 seconds after the previous pass finishes. Check **Settings → Hosting**, **Apps → Domains**, or `oma hosting status` for the Console. Removing the configuration file stops future attempts without erasing past receipts.

For HTTPS, the verifier checks the certificate for the configured name. It requests the Console readiness endpoint or app root without credentials and checks that the response identifies the intended OMA route. It does not follow redirects; for apps, a same-origin redirect with the expected route identity can prove the route is reachable. Keep `X-OMA-Public-Identity` intact at the edge and do not cache verification requests (the `_oma_verify` query parameter identifies them). Public HTTP can be checked without TLS if the verifier is an allowed client. If the route is access-restricted or the check stays pending, use manual confirmation from an authorized client. A successful check is evidence from that verifier at that time, not a promise of ongoing reachability from every network.

## Sign-in protection and recovery

Every public mode exposes the Console sign-in page. OMA limits it in three ways:

- Each client address gets 10 failed sign-ins per 15 minutes. After that, sign-in returns `429` until the window passes, even with the right password. Attempts still in progress count toward the limit, so a burst of parallel requests can't get past it.
- Failed sign-ins from all non-loopback addresses together are capped at 100 per 15 minutes.
- At most two password checks run at once. Each bcrypt check deliberately costs CPU time, so excess requests get `429` instead of piling up.

The client address is the socket peer that Traefik saw. Behind **External reverse proxy** or a **Tunnel**, that is the proxy or connector, so all public sign-ins share one budget. Loopback sign-ins, such as the private recovery URL through SSH forwarding, keep their own failure budget, and their password checks go ahead of queued public checks and are never refused as busy, so a public attack can't lock you out of private recovery. Counters live in the Console process and reset when it restarts.

If you lose the owner password, run `oma reset-password` from the installation directory while the Console is running (`sudo /usr/local/bin/oma reset-password` from `/opt/oma` or your custom directory for an administrator-managed stack). It finds that installation's Console container, sets the new password, and signs out every existing session.

## Switching safely

- **Preview does not make changes.** It shows the proposed Console address, DNS work, and saved app aliases that could be affected.
- **Apply can restart the Console.** Public activation requires a private owner first and closes public signup. HTTPS modes use secure cookies. Sign in again if the hostname changes. Keep a private recovery path in case the cutover fails.
- **Applied does not mean publicly live.** Check DNS and the certificate where applicable, and verify each published hostname serves the expected Console or app from another network. Never infer this just from a healthy connector or local listener.
- **App aliases and edge publication are separate.** Hosting doesn’t add or remove aliases. A saved alias that already has DNS and an edge route, including a wildcard, can become reachable after a mode change. Review saved aliases and existing public routes before switching.

See the [ingress guide](ingress.md) for routing examples and [the operator config example](../config.example.yaml) for host-only settings.
