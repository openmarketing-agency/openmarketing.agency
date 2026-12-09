# OMA-managed Cloudflare Tunnel

On a private host, a named Cloudflare Tunnel does not require a public IP or inbound port. Both [your own tunnel](hosting-modes.md#4-tunnel--bring-your-own-cloudflare-tunnel) and a controller-managed tunnel forward to the same peer-isolated HTTP Traefik origin, `http://oma-tunnel-origin:8093`. Traefik matches the Console hostname and exact configured aliases for non-private app routes. It does not expose generated app URLs, private APIs or recovery on that listener. `oma apps tunnel` is the separate, temporary Quick Tunnel command.

Each public hostname needs Cloudflare edge routing and DNS in addition to its matching Traefik route. In your own Cloudflare account, add a **Published application** route to that origin for each alias, preserving the original `Host`. Cloudflare creates the corresponding DNS record. Where supported, a same-zone wildcard route and DNS record can cover several aliases; unmatched hostnames still do not route to an OMA app. On enrolled installations, provisioning asks a compatible controller to publish the Console and configured app hostnames on the same tunnel.

## Enrolled installations

If you are building the Cloud backend, see the [hosting controller integration guide](hosting-controller.md) for the API contract, SSH worker, and publication checks.

For interactive setup use [Hosting Settings or `oma hosting setup`](hosting-modes.md). The managed mode and assigned Console URL become read-only at enrollment, not first publication. Private recovery and retries remain available; the steps below are for controller automation.

Use the Agent37 API for VM lifecycle and non-interactive SSH for commands inside the VM. No Agent37 exec fallback or bootstrap HTTP endpoint is needed. From the installed VM, the provisioner runs these as the installation administrator:

1. `sudo oma hosting enroll --provisioning-url HTTPS_URL --installation-id ID --enrollment-token-stdin`. Supply the one-time token through an authenticated SSH stdin stream, not the command text. The command enrolls the VM without starting the connector or publishing a hostname.
2. `sudo oma tunnel start`. Start and verify the connector using the saved credential. This does not publish hostnames. The connector starts again with the installed stack once enabled.
3. `sudo oma register --email EMAIL` (or `--password-stdin`). Alternatively, register through the private loopback Console. CLI registration and the owner readiness check require a Console image that includes the private bootstrap helper.
4. `sudo oma console provision`. After an owner exists and the connector is ready, fetch the reserved HTTPS URL, apply it locally, and ask the controller to publish it. Then request Published application routes for configured public aliases of enabled apps, using the same private Traefik origin. Settings shows the Console URL as **Managed by OMA**. Provisioning can briefly restart the local stack; keep SSH recovery available. Rerun after adding app aliases or if DNS/TLS is pending. Removing an alias stops local routing; removing the provider's route and DNS is a separate controller operation.

The provisioning URL is an administrator-selected HTTPS origin, not the Console URL. The VM stores the nonsecret enrollment record in `.oma/cloud/enrollment.json`, and owner-only installation and connector tokens in `.oma/cloud/installation-token` and `.oma/managed-tunnel/connector-token`. The connector container runs as root without capabilities. If Docker runs as root but OMA runs as another user, root without capabilities cannot read that user's owner-only token file. In that case only, OMA runs the connector as the token file's owner. The Cloudflare management token stays with the hosting controller. The Console host runner does not expose a privileged public management endpoint.

The compatible controller must implement `POST /v1/installations/{installationId}/enroll`, `.../console/prepare`, and `.../console/activate`, plus `.../apps/activate` for app publication. Enrollment uses the one-time enrollment bearer; later requests use the installation bearer. See the [controller contract](hosting-controller.md) for the payloads, authorization, and DNS/TLS readback. This repository implements the VM-side requests, not the Cloud controller or Cloudflare for SaaS publication UI.

## Existing host-managed prototype

The following single-zone workflow remains available for operator-managed DNS and selected app publication on installations that are **not** enrolled. It calls the Cloudflare management API and is distinct from the connector-token-only setup in [Hosting Settings](hosting-modes.md).

### Before publishing

- Start OMA and use private access to create and verify the first Console account. Pass `--close-registration` to explicitly authorize closing first-account signup in `.oma/config.yaml`. If `console.registrationEnabled` is already `false`, the flag is unnecessary. OMA refuses to publish with open signup.
- Add the public hostname of each installed, running app in **Console → Apps**, or with `sudo oma apps domain add APP HOST`. Saving an OMA alias does not publish it. Include the first, canonical alias of a route when publishing any of its aliases. If the app already uses a Quick Tunnel, clear that temporary configuration before selecting it.
- Use an active Cloudflare DNS zone. Connect the zone to Cloudflare before running OMA's command; it will not change registrar nameservers. Configure the Cloudflare edge to redirect HTTP to HTTPS for your chosen hostnames. OMA does not edit zone-wide TLS controls.
- In Cloudflare, create an API token limited to **Account → Cloudflare Tunnel → Edit** on the selected account and **Zone → DNS → Edit** on the selected zone. Include **Zone → Zone → Read** on that zone for API preflight. Note the account and zone IDs. Use no Global API Key.

### Create and publish

From the OMA installation directory, preview the changes:

```sh
sudo oma ingress setup tunnel \
  --account-id ACCOUNT_ID --zone-id ZONE_ID \
  --console https://console.example.com \
  --publish cms.example.com --close-registration \
  --plan
```

`sudo oma tunnel setup` accepts the same options. Omit `--publish` to have this command create only the Console's Cloudflare route and DNS record. Repeat the flag for additional app aliases you want the command to publish. This flag controls edge publication, not which configured hostnames Traefik can match. Rerun with `--apply` in place of `--plan` to make the changes. Setup can stop and restart the local stack. It asks for the Cloudflare API token in a hidden prompt; for automation use `--api-token-stdin` or `--api-token-file PATH` with a private file. Never put the token in `.oma/config.yaml` or command arguments.

OMA checks Cloudflare ownership and DNS conflicts before writes. It runs the connector, confirms that the source IP of a probe from its network namespace matches the peer Traefik saw, then publishes the selected hostnames. The CLI does not trust every proxy if verification fails. It keeps the local recovery listener available and never publishes the private Agent APIs. OMA saves only the tunnel-specific connector token, in a separate private file. Neither OMA lifecycle commands nor status need the management API token.

Run `sudo oma tunnel status` (or `--output json`) to check the connector and each hostname's DNS, TLS, HTTP redirect, and route. Cloudflare DNS and certificates may still be pending after setup returns. Once ready, sign in to the Console on the public URL and open each published app to verify that it works under its hostname. Leave any separately managed edge access policy in place; a successful generic route probe does not prove an authenticated browser session.

### Day-to-day changes

- **Publish an app:** add its hostname in OMA, then use `sudo oma tunnel sync --publish HOST --plan`, followed by `--apply` when ready. Cloudflare DNS changes request the API token again.
- **Unpublish an app:** `sudo oma tunnel sync --unpublish HOST --apply` removes that hostname's OMA-owned Cloudflare route and DNS record. It does not remove the catalog alias or app. A managed hostname cannot be reassigned to another app until it is unpublished.
- **Pause public access:** `sudo oma tunnel disable --apply` stops the local connector and prevents it from starting with OMA. Cloudflare tunnel and DNS objects remain. Repeat setup with the original account, zone, and Console URL to re-enable. To permanently retire the setup, remove the owned Cloudflare objects after disabling; do not remove unrelated DNS entries.
- **Keep it available:** `oma start` and `oma stop` manage the connector. Neither command modifies Cloudflare. OMA does not start at boot by default; run `oma service enable` on the VM to start it at boot. Keep the Agent37 VM awake for continuously available tunnel traffic.

The managed setup is intended for a local/private installation, not a silent migration from direct ACME or an existing manually configured external HTTPS edge. Keep a private Console access route while applying or repairing ingress changes.
