# WordPress

WordPress 7.1.4 on Apache/PHP 8.3 with MariaDB 11.4 and an on-demand WP-CLI service. All three images use multi-architecture index digests for Linux amd64 and arm64. Only the main `wordpress` service joins `oma_edge`; MariaDB stays private. Traefik publishes the site.

## Install

For a new instance, run from the omactl repository:

```sh
omactl init --catalog "$PWD/catalog" --http-port 18080
omactl install wordpress --plan
omactl install wordpress \
  --set WORDPRESS_ADMIN_EMAIL=you@example.com \
  --set 'WORDPRESS_SITE_TITLE=My WordPress Site'
omactl verify wordpress
omactl credentials wordpress
```

On an already initialized instance, first apply a catalog release containing this entry. `init --catalog` is a no-op for existing instances and does not refresh their catalog. No CLI rebuild is required to load this app definition.

The default site is `http://wordpress.localhost:18080` for the example above; sign in at `/wp-admin/`. Replace `localhost` with your instance's base domain for a server deployment and arrange DNS. Choose a public URL and TLS configuration before installation. Extra domains do not change WordPress's canonical site URL automatically.

## Credentials and settings

| Variable | Default / purpose |
| --- | --- |
| `WORDPRESS_ADMIN_USER` | `oma-admin` |
| `WORDPRESS_ADMIN_EMAIL` | `admin@wordpress.<base_domain>`; set a real email during installation |
| `WORDPRESS_SITE_TITLE` | `OMA WordPress` |
| `PUBLIC_URL` | Rendered web route URL, including nonstandard ingress port |
| `WORDPRESS_ADMIN_PASSWORD` | Generated once; retrieve through `credentials` |
| `WORDPRESS_DB_PASSWORD` | Generated once for the WordPress database user |
| `MARIADB_ROOT_PASSWORD` | Separate generated database root password |
| `WORDPRESS_*_KEY`, `WORDPRESS_*_SALT` | Eight independently generated authentication secrets |

Setup installs WordPress only when it is not installed, then applies database upgrades. Repeated setup does not reset administrator passwords, change site URLs, or overwrite content. Changing a password in WordPress does not update the original bootstrap password recorded in `.env`.

WordPress's normal web login is available after setup. Installing the app does not connect it to a campaign: in **Campaign → Tools → WordPress → OMA-managed**, select the deployment. The host app manager then creates a dedicated **OMA Publisher** account that can only write and publish posts, and issues its application password to the agent workspace. The bootstrap administrator password is never shared with agents.

For a new app-manager installation with base domain `localhost` and TLS off, Traefik publishes its HTTP port on host loopback only. WordPress enables application passwords for this local mode only when the app manager verifies the live ingress is loopback-only. Existing installations are not restarted when their identity is backfilled, so older WordPress deployments may still require a verified HTTPS URL. Use HTTPS for sites with a non-loopback hostname; OMA does not send the application password over remote plain HTTP.

## Landing page and brand design

A new site starts with the **OMA Site** theme, a child of the bundled Twenty Twenty-Five theme. The home page is a landing page: a hero with the site's tagline and summary, the six latest posts as cards, and a call to action for the brand's newsletter or website. The full post list moves to a **Blog** page, and WordPress's sample post and page are removed. Setup only does this on a fresh install; it never switches the theme or home page of an existing site.

The theme files come from this catalog entry's `theme/` folder. The app manager copies them into the `oma_wordpress_theme` volume, which only the WP-CLI service mounts, read-only. Setup then rebuilds `wp-content/themes/oma-site` from them on every install and update. Edit the theme here, not in WordPress.

When WordPress is installed from the Console and the workspace has a saved brand, the Console applies that brand as soon as the install succeeds, and the install progress shows the result. To apply it later, for example after the brand changes, open **Apps → WordPress → Brand design**. The dialog previews the colors, fonts, logo and text it will use, then applies them:

1. oma-agent derives the tokens from the saved brand. It maps the palette onto eight color roles, darkening the accent if needed so button text stays readable. It chooses heading and body fonts from the brand's font files, and converts a raster logo and icon to PNG.
2. The Workspace sends the tokens and files to the host's `POST /apps/wordpress/brand` route with its provisioning key. The host checks every value, file type and size, then writes the bundle to the `oma_wordpress_brand` volume.
3. The `apply_brand` hook rebuilds the theme with the brand's palette and fonts, activates it, and sets the site title, tagline, logo and site icon. A wide wordmark logo replaces the site title in the header and footer, and is never used as the site icon. It keeps any static home page the site already has; otherwise it creates the landing page.

Only data crosses this path; the theme's code always comes from the catalog. If the hook fails, the host restores the previous brand bundle, so the next update rebuilds the design the site last accepted. An existing site on another theme switches to OMA Site when the brand is applied. Style changes made in the Site Editor take precedence over the brand's `theme.json`. WordPress cannot use SVG logos, so give the brand a PNG, JPEG or WebP logo. Only add fonts that are licensed for web use.

## Verify

The verify hook checks that WordPress is installed and the configured administrator exists, creates a draft through the WordPress REST controller, reads back its contents, writes and reads an upload, and checks that Apache serves a real REST index. The temporary post and file are removed in a `finally` block. This exercises WordPress authorization, database persistence, filesystem writes, and HTTP serving. When the site uses the OMA Site theme, verify also checks that the landing page renders.

WP-CLI runs as UID/GID `33:33` to match the Debian Apache image's `www-data` user. It is an ephemeral `tools` profile service rather than an additional daemon.

## Back up and restore

```sh
omactl backup init --repository "$HOME/oma-backups"
omactl backup run --app wordpress
omactl backup list --app wordpress
omactl restore wordpress --latest --plan
omactl restore wordpress --latest --confirm wordpress
omactl verify wordpress
```

| Volume | Backup mode | Contents |
| --- | --- | --- |
| `oma_wordpress_html` | files | WordPress files, configuration, plugins, themes, uploads |
| `oma_wordpress_dbdata` | skip | MariaDB data, covered through a logical dump |
| `oma_wordpress_dump` | files | `wordpress.sql`, created by `mariadb-dump` |
| `oma_wordpress_brand` | files | The last applied brand bundle, so updates rebuild the same design |
| `oma_wordpress_theme` | skip | OMA Site theme source, copied from the catalog on install and update |

The dump uses the database user's password through an environment variable, never a process argument. Site containers are stopped while restic copies file volumes and brought back up afterward. For a fully quiescent backup under active traffic, stop the app first; omactl starts the database needed for the dump and leaves the desired state stopped afterward. Restore loads the SQL dump before starting WordPress, including when the database volume has been lost.

## Updates

WordPress automatic core updates are disabled so omactl can back up and roll back catalog-driven core upgrades. The migration hook copies core files from the pinned Apache image while preserving `wp-content` and `wp-config.php`; setup then runs the database upgrade. Plugins and themes remain site-owned persistent content. Dashboard plugin/theme changes require their own backup discipline.

The local `WORDPRESS_CONFIG_EXTRA` defaults also disable the dashboard file editor. Review any plugins you add, and take a backup before modifying the site.
