# Console and catalog domains

In every public hosting mode, the Console and configured aliases of non-private catalog routes share Traefik ingress. Traefik matches exact hostnames: for example, `console.example.com` to the Console and `cms.example.com` to WordPress. Generated default app URLs, private APIs, and recovery are not exposed on public ingress. **Private only** has no public ingress. Saving an alias in OMA does not create DNS, configure an edge route, or verify a certificate.

See the [public IP vs. Agent37 network diagram](oma-ingress-public-ip-vs-agent37.excalidraw) for the request paths and TLS boundaries, or the [hosting and enrollment diagram](oma-console-hosting-network.excalidraw) for the planned Console-driven workflow and what is implemented on the host today.

For a side-by-side comparison of listener defaults, user-configurable fields, and what changes during cutover, see [Hosting modes and settings](hosting-modes.md).

## Configure self-hosted domains

1. Start OMA and create the first Console account over private access, such as an SSH local port forward to the loopback Console. Open **Settings → Hosting**, choose a mode, and then enter the Console address if that mode uses one. Preview before applying. Keep private access open because applying may restart the Console. For host-side setup, run `sudo oma hosting setup --help`. Hosting controller automation can [enroll, start the connector, and provision separately](managed-tunnel.md#enrolled-installations).
2. For a public app route, open **Apps** in the signed-in Console and manage its domains, or run `sudo oma apps domain add wordpress cms.example.com`. Run `oma apps domain list wordpress` to see saved domains and `oma apps domain remove wordpress cms.example.com` to unbind a name. Apps with multiple public routes accept `--route NAME` in the CLI. Native Agent APIs and private catalog routes cannot be assigned public hostnames.
3. Publish each intended hostname for your selected mode:
   - **Direct HTTPS:** Point each hostname’s DNS at the host. For an **external reverse proxy**, point DNS at the proxy, configure its TLS and routes, and preserve the original `Host` when forwarding to OMA.
   - **Your Cloudflare tunnel:** Add a **Published application** route for each hostname to the shared `http://oma-tunnel-origin:8093`. Leave the Host override unset. Cloudflare creates the route's DNS record; a same-zone wildcard route and DNS can cover multiple aliases without enabling wildcard matching in Traefik. The separate [management API workflow](managed-tunnel.md#existing-host-managed-prototype) supports `sudo oma tunnel sync --publish HOST --apply` for installations already using it.
   - **Controller-managed tunnel:** Provisioning requests Console and app hostname routes from the controller, preserving the original `Host` on the same origin. After adding app aliases, rerun `oma console provision`. The controller must support app publication.
   - **Public HTTP:** Point app aliases at the same IPv4 address and use the same HTTP port as the Console. Traffic is unencrypted; restrict who can reach the port.
4. Verify each published name reaches the expected Console or app, and check DNS and HTTPS where applicable. When moving a service, keep the old ingress available until the new URL works. Session cookies for the old hostname do not transfer to the new one.

For apps with managed public URLs (including WordPress, Ghost and Listmonk), the first domain on the route becomes canonical, including when installing with `--domain`. The other aliases still route to the app, which may redirect to its canonical URL. Removing the first alias selects the next one, or the original generated URL when no aliases remain. An existing Quick Tunnel still takes precedence. Start a stopped app explicitly before changing its canonical URL; the domain command does not start it.

Changing hosting leaves the generated private URLs unchanged and does not rewrite a URL already stored by an app. If an older installation saved an outdated URL or a canonical public alias needs to pick up a change in the applied ingress, start the app and run `oma apps domain refresh <app>` to refresh its saved URL without changing the aliases.

On a fresh installation Traefik binds to loopback. `ports.console` is the shared loopback port for private Console access and generated app URLs, not the port Next.js listens on. Reserve separate ports for this listener, any published HTTP origin, the private catalog listener, and the Next.js backend when running multiple stacks on one host. An existing reverse proxy that forwards to the private port must be moved to a separate `ingress.httpPort` (normally `8080`) before switching to this routing layout.

Before first signup, keep Console access private or restrict it at the public edge so someone else cannot register the installation's first account. Traefik is routing, not an authentication layer.

## Public host (EC2)

In **Settings → Hosting**, select **Direct HTTPS** and enter the Console hostname and an ACME contact email. Point an `A` record at the Elastic IP (or use a `CNAME` to a suitable ingress hostname). Only add an `AAAA` record if you have verified IPv6 reachability. Permit public TCP 80 for ACME HTTP-01 and TCP 443 for HTTPS. Do not publish the Console recovery or Agent ports. To preview the same change from the host:

```sh
sudo oma hosting setup --mode direct --console https://console.example.com \
  --acme-email ops@example.com --plan
```

After privately creating the owner, use `--apply` instead of `--plan`. The host closes public registration and applies the change. Use `sudo oma hosting status` to check the result, then verify the public URL and sign in. Traefik terminates HTTPS and obtains certificates from Let's Encrypt. OMA does not modify DNS or firewall rules for direct HTTPS.

For temporary access using only an IPv4 address and a restricted inbound rule, see [Public HTTP by IP](hosting-modes.md#6-public-http-by-ip-public-http). That mode is CLI-only and does not provide encryption.

## Private host (Agent37)

- **Enrolled Agent37 VM:** [Enrollment, connector start and Console provisioning](managed-tunnel.md#enrolled-installations) are separate host commands. Use Agent37's API for VM lifecycle and SSH for commands inside the VM. The connector forwards the original public `Host` to the peer-isolated Traefik origin; the Console and app aliases do not use Agent37's preview proxy or public VM ports. This repository provides the VM workflow, not the hosting controller or app edge publication.
- **Unenrolled private VM:** An operator can [connect their own Cloudflare tunnel](hosting-modes.md#4-tunnel--bring-your-own-cloudflare-tunnel) and publish the Console hostname and app aliases in their Cloudflare account. Cloudflare's tunnel CNAME is scoped to that account; arbitrary customer DNS zones require a compatible edge.
- **Agent37 signed preview:** use it for development. The built-in preview may replace the browser host with the VM's internal address. A dedicated development entrypoint can normalize one known preview host, but it is not a multi-domain hosting interface. Agent37's [custom domains](https://agent37.com/docs/agents-api/domains) mirror its own preview labels after nameserver delegation; arbitrary per-app aliases are a different feature. Do not assume requests through a third-party tunnel [wake a sleeping VM](https://agent37.com/docs/agents-api/instance-auto-sleep); for an always-available tunnel, keep the VM awake and arrange for the connector to start at boot.

## Advanced settings

For your own reverse proxy, choose **External reverse proxy** in Hosting. Supply the public Console URL and an HTTP listener the proxy can reach. Use the actual socket peers Traefik sees, which may differ from the proxy container's IP through Docker forwarding. Preserve the original HTTP `Host` and redirect HTTP to HTTPS at the edge. With an HTTPS Console origin, public app aliases expect HTTPS on port 443 and only accept origin traffic from those trusted peers.

**Settings → Hosting** changes the Console URL and the installation’s shared ingress mode, not the saved app aliases. Manage those in **Apps → Domains**. Before switching modes, review aliases and any existing DNS or edge routes that could make them reachable, including wildcard routes. Select **Private only** or run `sudo oma hosting setup --mode local --apply` to return a self-hosted public deployment to loopback. Disable a self-hosted connector first. On a controller-enrolled installation, the mode and Console address are read-only from enrollment onward; use private recovery or resume provisioning rather than changing modes.

Traefik replaces nginx in this topology; there is no nginx dependency. Keep a working preview or private admin route during a cutover. Check both hostnames, an unknown hostname, Console form submissions, and dev hot reload before removing an existing proxy.
