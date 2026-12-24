#!/usr/bin/env bash
# Prepares an Ubuntu server for Lantern. Run it once, as root, and again whenever you want a newer Node.js:
#
#   sudo ./scripts/setup-server.sh --domain lantern.example.org     HTTPS with Caddy, installed and configured
#   sudo ./scripts/setup-server.sh --public-url https://...         you already have an HTTPS proxy
#
# Options: --port N (default 3000).
# It installs Node.js, creates the user `lantern`, the folders, the settings file (kept if it exists) and the service.
# Then run: sudo ./scripts/deploy.sh
set -euo pipefail
umask 022 # what is installed here must be readable by the lantern user, whatever root's own mask is

NODE_MAJOR=26
here=$(cd "$(dirname "$0")/.." && pwd)
domain=''
public_url=''
port=3000

usage() { sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; }
die() { echo "setup: $*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case $1 in
    --domain) domain=${2:?--domain needs a name}; shift 2 ;;
    --public-url) public_url=${2:?--public-url needs an address}; shift 2 ;;
    --port) port=${2:?--port needs a number}; shift 2 ;;
    -h | --help) usage; exit 0 ;;
    *) die "unknown option $1 (see --help)" ;;
  esac
done

[ "$(id -u)" = 0 ] || die 'run it as root (sudo)'
for tool in apt-get systemctl; do command -v "$tool" >/dev/null || die 'this script is for Ubuntu (apt and systemd)'; done
[[ $port =~ ^[0-9]+$ ]] || die '--port must be a number'
if [ -n "$domain" ]; then
  [[ $domain =~ ^[A-Za-z0-9.-]+$ ]] || die '--domain must be a host name, such as lantern.example.org'
  public_url=${public_url:-https://$domain}
fi
[ -n "$public_url" ] || [ -f /etc/lantern/lantern.env ] || die 'give --domain or --public-url'
[[ -z $public_url || $public_url =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?/?$ || $public_url =~ ^http://localhost(:[0-9]+)?/?$ ]] ||
  die 'the public address must be https://host, without a path'

export DEBIAN_FRONTEND=noninteractive
apt-get update -q
# libatomic1: Node.js needs it, and a minimal Ubuntu does not have it
apt-get install -y -q ca-certificates curl xz-utils openssl libatomic1

# Node.js from nodejs.org, checked against its published SHA-256.
case $(uname -m) in
  x86_64) arch=x64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) die "no Node.js build for $(uname -m)" ;;
esac
dist=https://nodejs.org/dist/latest-v$NODE_MAJOR.x
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
curl -fsSL "$dist/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
archive=$(awk -v s="-linux-$arch.tar.xz" 'index($2, s) && length($2) - index($2, s) + 1 == length(s) { print $2; exit }' "$tmp/SHASUMS256.txt")
[ -n "$archive" ] || die "no Node.js $NODE_MAJOR archive for linux-$arch"
version=${archive%-linux-"$arch".tar.xz}
if [ "$(/opt/nodejs/bin/node --version 2>/dev/null || true)" = "${version#node-}" ]; then
  echo "Node.js ${version#node-} is installed"
else
  echo "Installing Node.js ${version#node-}"
  curl -fsSL "$dist/$archive" -o "$tmp/$archive"
  (cd "$tmp" && grep -F "  $archive" SHASUMS256.txt | sha256sum -c - >/dev/null) || die 'the download does not match its checksum'
  mkdir -p /opt/nodejs-new
  tar -xJf "$tmp/$archive" -C /opt/nodejs-new --strip-components=1 --no-same-owner
  rm -rf /opt/nodejs
  mv /opt/nodejs-new /opt/nodejs
fi
/opt/nodejs/bin/node --version >/dev/null || die 'Node.js does not start on this server'

id lantern >/dev/null 2>&1 || useradd --system --home-dir /var/lib/lantern --shell /usr/sbin/nologin lantern
install -d -m 755 /opt/lantern /opt/lantern/releases
install -d -m 700 -o lantern -g lantern /var/lib/lantern
install -d -m 750 -o root -g lantern /etc/lantern

env_file=/etc/lantern/lantern.env
if [ -f "$env_file" ]; then
  echo "Keeping $env_file (edit it to change the settings)"
  port=$(sed -n 's/^PORT=//p' "$env_file" | tail -n 1)
  port=${port:-3000}
else
  (
    umask 027
    key=$(openssl rand -base64 32)
    # the key goes in through printf, a part of the shell, so that it never appears in the list of processes
    sed -e "s|^PUBLIC_URL=.*|PUBLIC_URL=${public_url%/}|" \
      -e "s|^PORT=.*|PORT=$port|" \
      -f <(printf 's|^LANTERN_AT_REST_KEY=.*|LANTERN_AT_REST_KEY=%s|\n' "$key") \
      "$here/.env.example" >"$env_file"
  )
  chown root:lantern "$env_file"
  chmod 640 "$env_file"
  echo "Wrote $env_file"
fi

install -m 644 "$here/deploy/lantern.service" /etc/systemd/system/lantern.service
install -m 755 "$here/deploy/lantern-cli" /usr/local/bin/lantern-cli
systemctl daemon-reload
systemctl enable lantern >/dev/null

if [ -n "$domain" ]; then
  if ! command -v caddy >/dev/null; then
    # Caddy's own apt repository: https://caddyserver.com/docs/install#debian-ubuntu-raspbian
    apt-get install -y -q debian-keyring debian-archive-keyring apt-transport-https gnupg
    curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
    curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt -o /etc/apt/sources.list.d/caddy-stable.list
    chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
    apt-get update -q
    apt-get install -y -q caddy
  fi
  new=$(sed -e "s|^DOMAIN |$domain |" -e "s|127.0.0.1:PORT|127.0.0.1:$port|" "$here/deploy/Caddyfile")
  caddyfile=/etc/caddy/Caddyfile
  written=/etc/lantern/caddyfile.sha256
  # Replaced only when nobody has written in it: empty, as this script left it, or as the Caddy package installed it.
  untouched() {
    [ -s "$caddyfile" ] || return 0
    if [ -f "$written" ] && sha256sum --status -c "$written"; then return 0; fi
    local want
    want=$(dpkg-query --show --showformat='${Conffiles}\n' caddy 2>/dev/null | awk -v f="$caddyfile" '$1 == f { print $2 }')
    [ -n "$want" ] && [ "$(md5sum <"$caddyfile" | cut -d ' ' -f 1)" = "$want" ]
  }
  if untouched; then
    printf '%s\n' "$new" >"$caddyfile"
    sha256sum "$caddyfile" >"$written"
  else
    printf '\n%s has your own settings, so it was not changed. Make sure it holds:\n\n%s\n\n' "$caddyfile" "$new"
  fi
  systemctl enable --now caddy >/dev/null
  systemctl reload caddy
  if command -v ufw >/dev/null && [[ $(ufw status) == *'Status: active'* ]]; then
    ufw allow 80/tcp >/dev/null
    ufw allow 443/tcp >/dev/null
  fi
fi

cat <<DONE

The server is ready.
Next:
  1. Add your mail server (SMTP_HOST, MAIL_FROM, ...) to $env_file.
     Without it Lantern sends no reminders, so a Lantern never opens by itself.
  2. sudo ./scripts/deploy.sh
  3. Keep a copy of LANTERN_AT_REST_KEY (in $env_file) somewhere safe.
DONE
