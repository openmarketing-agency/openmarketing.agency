#!/bin/sh
set -eu
cd /var/www/html
fresh=
if ! wp core is-installed; then
  printf '%s\n' "$WORDPRESS_ADMIN_PASSWORD" | wp core install \
    --url="$PUBLIC_URL" --title="$WORDPRESS_SITE_TITLE" \
    --admin_user="$WORDPRESS_ADMIN_USER" --admin_email="$WORDPRESS_ADMIN_EMAIL" \
    --skip-email --prompt=admin_password
  fresh=fresh
fi
wp core update-db
# Refresh the OMA Site theme from this catalog release and the last applied brand. Only a site
# installed just now switches to it; an existing site keeps its theme until the operator applies a brand.
wp eval-file /oma/theme/oma-theme.php setup $fresh
# Do not reset users, passwords, content, or site URLs on subsequent setup runs.
