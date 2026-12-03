# OMA hosting modes: Console and CLI setup

**Settings → Hosting** is for the hosting mode and the **Console address only**. Configure individual app hostnames under **Apps → select the app → Domains**.

Both screens link to **Cloudflare DNS Records** in every mode. If Cloudflare manages the domain, select its zone and enter the record in Cloudflare; the link does not prefill or save it. Use your own DNS provider if the domain is hosted elsewhere. Private only needs no public DNS, and the hosting controller manages DNS for its assigned Console hostname. A saved app alias does not make the app reachable through a Console-only tunnel.

Use **Settings → Hosting** or `oma hosting setup --mode …` for the modes below. Public HTTP can only be enabled from the host CLI. These instructions require matching CLI and Console builds that support the chosen mode. Managed hosting requires a compatible controller.

All six modes also work in the full checkout stack (`make dev-install`, then `make dev` or `make dev-background`). Run the CLI examples with `./oma-cli/dist/oma` from the checkout and use the same **Settings → Hosting** controls in the dev Console. `make dev-console` runs only Next.js and does not provide a host stack to configure. Use a separate test hostname and controller reservation, and avoid port conflicts with any other OMA stack on the host.

## Choose a mode

| Mode | Where HTTPS ends | Default OMA listener | Who configures the public Console hostname? | Setup availability |
| --- | --- | --- | --- | --- |
| **Private only** (`local`) | Nowhere; private HTTP | Loopback, normally `localhost:3000` | No public hostname | Console and CLI |
| **Direct HTTPS** (`direct`) | OMA’s Traefik | Public TCP `80` and `443`; private recovery remains on loopback | You point DNS at the server; Traefik obtains the certificate | Console and CLI |
| **External reverse proxy** (`external`) | Your existing proxy or load balancer | HTTP origin, normally `127.0.0.1:8080`; private recovery is separate | You configure DNS, certificates, and forwarding at your edge | Console and CLI |
| **Tunnel — your Cloudflare** (`tunnel`) | Cloudflare | Private Traefik origin behind an outbound connector; no public inbound VM ports | You configure the hostname in Cloudflare | Private Console or CLI with a connector token |
| **Managed tunnel — hosting controller** (`managed-tunnel`) | Cloudflare | Private, peer-restricted Traefik origin behind an outbound connector; no public inbound VM ports | The controller reserves and publishes the hostname | Private Console or CLI with a controller reservation and enrollment token |
| **Public HTTP** (`public-http`) | Nowhere; unencrypted HTTP | Dedicated IPv4 Console listener on the port in the URL; recovery and the shared app listener stay on loopback | You supply the reachable IPv4 address; no DNS required | Host CLI only |

`managed-tunnel` is a Console and CLI mode. The host identifies it from protected enrollment state, even while the installation is still private. Do not set `ingress.mode: managed-tunnel` in YAML.

Run host commands from the OMA installation directory. The examples use a [user-owned stack](../oma-cli/README.md#install-and-manage): run them without `sudo` as the account that installed OMA. For an [administrator-managed stack](../oma-cli/README.md#administrator-managed-installs), use `sudo /usr/local/bin/oma` in place of `oma` and run from `/opt/oma` or your custom installation directory. When supplying a token on standard input, run `sudo -v` first and use `sudo -n /usr/local/bin/oma` so `sudo` cannot prompt for a password there.

`oma install` does not start OMA. Run `oma start` in Private only mode and create the first owner through the private Console or `oma register --email owner@example.com`. `hosting setup` previews by default; rerun with `--apply` to confirm. `oma hosting status` shows the settings and transition status. Keep SSH or other private access open during changes.

## 1. Private only (`local`)

**What changes:** Traefik listens on loopback HTTP. No public hostname, HTTPS certificate, or DNS record is required. Moving a self-hosted installation back to Private removes its public shared ingress, but doesn’t delete saved app aliases or separately managed DNS and public edges.

**From the Console:** Open **Settings → Hosting → Private only**, review what will go offline, and apply. There are no public-domain fields. Reach the Console from the host or through SSH port forwarding. `ports.console` is an advanced host setting, not a field on this screen.

**From the CLI:** This is the default on a fresh install. To switch back from Direct or External:

```bash
oma hosting setup --mode local --plan
oma hosting setup --mode local --apply
oma hosting status
```

## 2. Direct HTTPS (`direct`)

**What changes:** Traefik itself becomes the public HTTPS endpoint. It listens on `80` for ACME HTTP-01 and on `443` for HTTPS by default. On EC2, point an `A` record at the instance’s Elastic IP and allow inbound TCP `80` and `443` in the security group. Keep recovery and Agent ports private. Add an `AAAA` record only if IPv6 actually reaches the server.

The local rootful Docker daemon publishes Traefik's ports, including `80` and `443`; the OMA supervisor does not need `sudo` to bind them. On macOS, the Docker VM must also forward those ports to a Mac interface reachable by clients; a loopback-only forward is not public. See the [Docker and macOS requirements](../oma-cli/README.md#host-requirements-and-lifecycle) before deploying.

**From the Console:** In **Settings → Hosting**, select **Direct HTTPS**, enter the **Console URL** (for example `https://console.example.com`, with no path) and **ACME contact email**, then **Review → Apply**. The **Bind address** and **HTTP port** are advanced and default to `0.0.0.0` and `80` for a fresh Direct configuration. The standard HTTPS port is `443`; changing it is a host setting, not a form field. If you customize the HTTP listener, ACME must still be able to reach it on public TCP `80`.

**From the CLI:**

```bash
oma hosting setup --mode direct --console https://console.example.com \
  --acme-email ops@example.com --plan
oma hosting setup --mode direct --console https://console.example.com \
  --acme-email ops@example.com --apply
oma hosting status
```

## 3. External reverse proxy (`external`)

**What changes:** Your edge handles public TLS and forwards HTTP to Traefik. Unlike Private only, OMA has a public HTTPS URL, uses secure cookies, and trusts only the configured proxy peers for the public route. Keep the origin listener on loopback for a same-host proxy, or use a private interface and restrict the backend firewall to a remote proxy or load balancer. Preserve the original `Host` when forwarding.

**From the Console:** In **Settings → Hosting**, select **External reverse proxy**, enter the **public Console URL** and **Trusted proxy IPs or CIDRs**, then review and apply. Use the actual socket peers Traefik sees, not `X-Forwarded-For` values. The form accepts up to 32 exact IPs or specific CIDRs, never `/0`. Set the **Bind address** and **HTTP port** under Advanced if needed, and keep the HTTP port separate from private recovery. Configure public DNS, TLS, and the HTTP-to-HTTPS redirect at the edge.

**From the CLI:** The bind address and peer below are examples; substitute the local private interface and observed proxy source address. Repeat `--trusted-proxy` for additional peers.

```bash
oma hosting setup --mode external --console https://console.example.com \
  --trusted-proxy 192.0.2.10/32 --bind-address 10.0.1.5 --http-port 8080 --plan
oma hosting setup --mode external --console https://console.example.com \
  --trusted-proxy 192.0.2.10/32 --bind-address 10.0.1.5 --http-port 8080 --apply
oma hosting status
```

## 4. Tunnel — bring your own Cloudflare (`tunnel`)

**What changes:** Cloudflare terminates TLS and reaches the VM through an outbound `cloudflared` connector. You own the Cloudflare tunnel and decide which public hostnames it accepts. The VM does not need a public IP or public ports `80`/`443`.

**From the private Console:**

1. Use **Open Cloudflare Tunnels** to create a **remotely managed tunnel** in your Cloudflare account and obtain its **connector token**. A connector token authorizes connecting to this tunnel; it is not a Cloudflare management API token.
2. While **Private only** is applied, choose **Settings → Hosting → Tunnel — your Cloudflare** and enter the **Console URL**. Review, then supply the **connector token** when applying. OMA starts the connector and shows its **private origin URL**. Do not point Cloudflare directly at Next.js or a VM port.
3. Open **Cloudflare Tunnels** again and select your tunnel. Choose **Routes → Add route → Published application**. Use the hostname and private **Service URL** shown in OMA, leave the HTTP Host Header override unset, and save. Cloudflare creates the DNS record for that route. Verify that the public hostname resolves and reaches the expected Console over HTTPS. Connector readiness and public hostname readiness are separate checks.

**From the CLI:** `--apply` starts the connector; do not run `oma tunnel start` separately. In Cloudflare, set the public hostname and the private origin printed by OMA, as above. For `--apply`, redirect standard input from an already configured secure source for the connector token. On administrator-managed stacks, `sudo -n` requires existing sudo authorization or a policy that allows the command without prompting.

```bash
oma hosting setup --mode tunnel --console https://console.example.com --plan
oma hosting setup --mode tunnel \
  --console https://console.example.com --connector-token-stdin --apply
oma hosting status
```

This setup publishes the **Console only**. It does not use the older [Cloudflare management API workflow](managed-tunnel.md), which can publish selected app aliases. To switch away, run `oma tunnel disable --apply` on the host, then use private recovery to choose a new mode. Disabling stops the connector without deleting your Cloudflare tunnel or DNS.

## 5. Managed tunnel — connect a hosting controller (`managed-tunnel`)

**What changes:** The controller owns the tunnel, reserves the installation, and assigns a stable Console hostname. The VM receives separate installation and connector credentials, never the controller’s Cloudflare management credential. **OMA locks the mode and Console URL as soon as enrollment succeeds**, before the connector starts or the public URL exists. A failed setup or disconnected connector does not unlock them. Private recovery stays available. Moving out of managed hosting would require a separate controller-led disconnect or migration; there is no mode switch for it. The enrolled tunnel publishes the **Console only**.

**From the private Console:** The stack operator first pins the trusted controller using `hosting.trustedProvisioningUrl` in `.oma/config.yaml`. This file is owned by the installing user for a user-owned stack and by root for an administrator-managed stack. In **Settings → Hosting → Managed tunnel**, confirm that HTTPS **Provisioning URL** and enter the reserved **Installation ID**. Review, then supply the **one-time enrollment token** and apply. The provisioning URL is the controller origin, not the Console URL. OMA saves enrollment, starts the connector, and asks the controller to publish the assigned address. If **Resume provisioning** appears, continue without entering a new token. Automated Agent37 provisioning should use the [SSH flow](hosting-controller.md) instead.

**From the CLI:** Start with private OMA and an owner. Obtain the trusted controller origin, reserved ID, and short-lived token. Unlike the separate enrollment-only command, `hosting setup --apply` also queues connector startup and Console provisioning. Confirm the controller origin before supplying the token. For `--apply`, redirect standard input from an already configured secure source for the enrollment token. On administrator-managed stacks, `sudo -n` requires existing sudo authorization or a policy that allows the command without prompting.

```bash
oma hosting setup --mode managed-tunnel --provisioning-url https://hosting.example.com \
  --installation-id INSTALLATION_ID --plan
oma hosting setup --mode managed-tunnel \
  --provisioning-url https://hosting.example.com \
  --installation-id INSTALLATION_ID --enrollment-token-stdin --apply
oma hosting status
```

A `pending` provisioning response is not a live URL. Run `oma hosting setup --mode managed-tunnel --resume` to continue with the same reservation and saved credentials. Do not re-enroll because DNS or TLS is pending. The controller automation commands remain separate: `oma hosting enroll` saves enrollment only, `oma tunnel start` starts the enrolled connector only, and `oma console provision` prepares and activates the assigned address. See the [controller integration guide](hosting-controller.md) for the SSH sequence.

## 6. Public HTTP by IP (`public-http`)

Use this for temporary access from a restricted network when you only have an IPv4 address. **HTTP does not protect passwords or session cookies in transit.** Use HTTPS or SSH forwarding for regular access, and do not open the port to the entire internet.

Create the first owner privately. On the OMA host, replace `203.0.113.10` with the IPv4 address that clients use (on EC2, the instance’s public or Elastic IP):

```bash
oma hosting setup --mode public-http --console http://203.0.113.10:3000 --plan
oma hosting setup --mode public-http --console http://203.0.113.10:3000 --apply
oma hosting status
```

The first setup requires `--console`; subsequent `public-http` runs can reuse the saved URL. OMA closes registration and, if the public port overlaps the private Console port, moves private recovery to a separate loopback port (normally `3001`). Status prints the actual recovery URL. No catalog app routes are published by this listener, and OMA does not change firewall rules. On EC2, allow inbound TCP `3000` only from the client’s IP or trusted CIDR, then verify `http://<EC2_PUBLIC_IP>:3000` from that client.

To remove the listener, run `oma hosting setup --mode local --apply` and remove the inbound rule.

## Switching safely

- **Preview does not make changes.** It shows the proposed Console address, DNS work, and saved app aliases that could be affected.
- **Apply can restart the Console.** Public activation requires a private owner first and closes public signup. HTTPS modes use secure cookies. Sign in again if the hostname changes. Keep a private recovery path in case the cutover fails.
- **Applied does not mean publicly live.** Check DNS and the certificate where applicable, and that the URL reaches the intended Console from another network. Never infer this just from a healthy connector or local listener.
- **App domains stay separate.** Hosting doesn’t add or remove app hostnames. OMA can block a switch that would newly expose saved aliases; review those aliases in **Apps → Domains** before retrying.

See the [ingress guide](ingress.md) for routing examples and [the operator config example](../config.example.yaml) for host-only settings.
