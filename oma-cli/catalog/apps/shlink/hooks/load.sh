#!/bin/sh
set -eu
test -s /dump/shlink.dump
pg_restore -U shlink -d shlink --clean --if-exists --no-owner --exit-on-error /dump/shlink.dump
