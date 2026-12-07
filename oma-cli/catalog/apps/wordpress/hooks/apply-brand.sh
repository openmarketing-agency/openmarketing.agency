#!/bin/sh
set -eu
# The host has just written a checked brand bundle to /oma/brand.
cd /var/www/html
wp core is-installed
wp eval-file /oma/theme/oma-theme.php brand
