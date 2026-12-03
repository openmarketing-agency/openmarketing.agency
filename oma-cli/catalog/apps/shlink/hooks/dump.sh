#!/bin/sh
set -eu
umask 077
pg_dump -U shlink -d shlink -Fc -f /dump/shlink.dump.tmp
mv /dump/shlink.dump.tmp /dump/shlink.dump
