#!/usr/bin/env bash
# Saves the database, the attached files and the settings in one archive, while Lantern runs.
#
#   sudo ./scripts/backup.sh [folder]      (default /var/backups/lantern)
#
# The archive holds LANTERN_AT_REST_KEY and your mail password: keep it private, and copy it off the server.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo 'backup: run it as root (sudo)' >&2; exit 1; }
out=$(mkdir -p "${1:-/var/backups/lantern}" && cd "${1:-/var/backups/lantern}" && pwd)
umask 077
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
(cd / && runuser -u lantern -- env DATA_DIR=/var/lib/lantern /opt/nodejs/bin/node /opt/lantern/current/server/backup.js) >"$tmp/lantern.db"
[ -s "$tmp/lantern.db" ] || { echo 'backup: the database copy is empty' >&2; exit 1; }
cp /etc/lantern/lantern.env "$tmp/lantern.env"
mkdir -p /var/lib/lantern/files
archive=$out/lantern-$(date -u +%Y%m%d-%H%M%S).tar.gz
# 1 means a file came or went while tar read the folder, which a running server does; the name appears when it is whole
code=0
tar -czf "$archive.part" -C "$tmp" lantern.db lantern.env -C /var/lib/lantern --exclude='*.part' files || code=$?
if [ "$code" -gt 1 ]; then
  rm -f "$archive.part"
  echo 'backup: could not write the archive' >&2
  exit 1
fi
mv "$archive.part" "$archive"
echo "$archive"
