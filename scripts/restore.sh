#!/usr/bin/env bash
# Brings back an archive made by scripts/backup.sh, on a server where Lantern is deployed.
#
#   sudo ./scripts/restore.sh lantern-<date>.tar.gz --yes
#
# What is there now is moved aside (/var/lib/lantern.before-<date>), not deleted. The settings of this server stay,
# except LANTERN_AT_REST_KEY, which has to be the one the backup was made with.
set -euo pipefail
die() { echo "restore: $*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || die 'run it as root (sudo)'
archive=${1:-}
[ -f "$archive" ] || die 'usage: restore.sh <archive> --yes'
[ "${2:-}" = --yes ] || die "this replaces every account and Lantern on this server with those in $archive. Add --yes to do it."
[ -f /etc/lantern/lantern.env ] || die 'run scripts/setup-server.sh and scripts/deploy.sh first'

umask 077
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
tar -xzf "$archive" -C "$tmp" --no-same-owner
for part in lantern.db lantern.env files; do [ -e "$tmp/$part" ] || die 'not a Lantern backup'; done

stamp=$(date -u +%Y%m%d-%H%M%S)
# everything is put together beside the data folder first: a full disk stops here, with Lantern still running
new=/var/lib/lantern.new-$stamp
trap 'rm -rf "$tmp" "$new"' EXIT
install -d -m 700 "$new"
cp "$tmp/lantern.db" "$new/lantern.db"
cp -R "$tmp/files" "$new/files"
chown -R lantern:lantern "$new"

systemctl stop lantern
mv /var/lib/lantern "/var/lib/lantern.before-$stamp"
mv "$new" /var/lib/lantern

cp -p /etc/lantern/lantern.env "/etc/lantern/lantern.env.before-$stamp"
{ grep -v '^LANTERN_AT_REST_KEY=' "/etc/lantern/lantern.env.before-$stamp" || true; grep '^LANTERN_AT_REST_KEY=' "$tmp/lantern.env" || true; } >/etc/lantern/lantern.env
systemctl start lantern
echo "Restored. The earlier data is in /var/lib/lantern.before-$stamp"
