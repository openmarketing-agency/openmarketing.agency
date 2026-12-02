# Console and catalog domains

OMA uses one Traefik instance for browser traffic to the Console and public catalog routes. Traefik routes exact hostnames: for example, `console.example.com` to the Console and `cms.example.com` to WordPress. Point the DNS records for both names at the same public ingress. Saving a route in OMA by itself does not create DNS or issue a certificate.

See the [public IP vs. Agent37 network diagram](oma-ingress-public-ip-vs-agent37.excalidraw) for the request paths and TLS boundaries, or the [hosting and enrollment diagram](oma-console-hosting-network.excalidraw) for the planned Console-driven workflow and what is implemented on the host today.

## Configure self-hosted domains

1. Start OMA and create the first Console account over private access, such as an SSH local port forward to the loopback Console. For direct HTTPS or an operator-managed tunnel, run `sudo oma ingress setup` from the installation directory. The command writes `.oma/config.yaml`; start with the read-only plan and apply only when ready. For an installation enrolled with a hosting controller, use the separate [enrollment workflow](managed-tunnel.md#enrolled-installations).
2. For a public app route, open **Apps** in the signed-in Console and manage its domains, or run `sudo oma apps domain add wordpress cms.example.com`. Run `oma apps domain list wordpress` to see saved domains and `oma apps domain remove wordpress cms.example.com` to unbind a name. Apps with multiple public routes accept `--route NAME` in the CLI. Native Agent APIs and private catalog routes cannot be assigned public hostnames.
3. For direct HTTPS, point each name's DNS at the host. For an operator-managed tunnel, explicitly publish each app alias with `sudo oma tunnel sync --publish HOST --apply`. Verify every public URL over HTTPS, including sign-in on the Console. When moving a service, keep the old ingress available until DNS and HTTPS work on the new name. Session cookies for the old hostname do not transfer to the new one.

For apps with managed public URLs (including WordPress, Ghost and Listmonk), the first domain on the route becomes canonical, including when installing with `--domain`. The other aliases still route to the app, which may redirect to its canonical URL. Removing the first alias selects the next one, or the original generated URL when no aliases remain. An existing Quick Tunnel still takes precedence. Start a stopped app explicitly before changing its canonical URL; the domain command does not start it.

Changing the ingress TLS mode updates routing, not URLs already stored inside apps. The same applies to aliases saved before canonical app URLs were managed. If an app still uses its old URL, remove and re-add its aliases in the desired order so the first alias is applied with the new scheme.

On a fresh installation Traefik binds to loopback. `ports.console` is the local Console/recovery port, not the port Next.js listens on. If the shared HTTP port differs, the recovery listener remains loopback-only. Reserve separate ports for both listeners, the private catalog listener, and the Next.js backend when running multiple stacks on one host.

Before first signup, keep Console access private or restrict it at the public edge so someone else cannot register the installation's first account. Traefik is routing, not an authentication layer.

## Public host (EC2)

Point an `A` record at the Elastic IP (or use a `CNAME` to a suitable ingress hostname). Only add an `AAAA` record if you have verified IPv6 reachability. Permit public TCP 80 for ACME HTTP-01 and TCP 443 for HTTPS. Do not publish the Console recovery or Agent ports. To script setup, preview:

```sh
sudo oma ingress setup direct --console https://console.example.com \
  --acme-email ops@example.com --close-registration --plan
```

After privately creating the owner, use `--apply` instead of `--plan`. `--close-registration` explicitly authorizes closing initial signup before public exposure. Direct setup stages the settings without stopping a running stack. When ready, activate them with `sudo oma stop && sudo oma setup && sudo oma start`. Traefik terminates HTTPS and obtains certificates from Let's Encrypt. OMA does not modify DNS or firewall rules for direct HTTPS.

## Private host (Agent37)

- **Enrolled Agent37 VM:** [enrollment, connector start and Console provisioning](managed-tunnel.md#enrolled-installations) are separate host commands. Use Agent37's API for VM lifecycle and SSH for commands inside the VM. The connector forwards the original public `Host` directly to Traefik; the Console does not use Agent37's preview proxy or public ports. This repository provides the VM workflow, not the hosting controller or enrolled app publication.
- **Unenrolled private VM:** an operator can use the separate [single-zone Cloudflare workflow](managed-tunnel.md#existing-host-managed-prototype) with their own Cloudflare account. Cloudflare's tunnel CNAME is scoped to that account; arbitrary customer DNS zones require a compatible edge.
- **Agent37 signed preview:** use it for development. The built-in preview may replace the browser host with the VM's internal address. A dedicated development entrypoint can normalize one known preview host, but it is not a multi-domain hosting interface. Agent37's [custom domains](https://agent37.com/docs/agents-api/domains) mirror its own preview labels after nameserver delegation; arbitrary per-app aliases are a different feature. Do not assume requests through a third-party tunnel [wake a sleeping VM](https://agent37.com/docs/agents-api/instance-auto-sleep); for an always-available tunnel, keep the VM awake and arrange for the connector to start at boot.

## Advanced settings

For your own reverse proxy, set `ingress.mode: external`, the HTTPS `console.url`, and a private listener the proxy can reach in `.oma/config.yaml` ([example](../config.example.yaml)). Set `ingress.trustedProxyIps` to the actual socket peers Traefik sees, which may differ from the proxy container's IP through Docker forwarding. Preserve the original HTTP `Host` and redirect HTTP to HTTPS at the edge. With an HTTPS Console origin, public app aliases expect HTTPS on port 443 and only accept origin traffic from those trusted peers.

**Settings → Console** and `sudo oma console domain set` stage a Console URL change without changing running ingress. `sudo oma console domain show` reports the configured URL. Apply manual settings on an installed stack with `sudo oma stop`, `sudo oma setup`, and `sudo oma start`; restart checkout dev as its owner. Manage a tunnel-owned Console URL through the tunnel rather than the standalone domain setting.

Traefik replaces nginx in this topology; there is no nginx dependency. Keep a working preview or private admin route during a cutover. Check both hostnames, an unknown hostname, Console form submissions, and dev hot reload before removing an existing proxy.
