#!/usr/bin/env bash
# Puts this copy of Lantern live on a server prepared with scripts/setup-server.sh.
#
#   sudo ./scripts/deploy.sh                    on the server
#   ./scripts/deploy.sh --host you@server       from your computer: sends the last commit, then runs it there
#   sudo ./scripts/deploy.sh --rollback         back to the release before this one
#
# Each deploy is a new folder in /opt/lantern/releases. If the new one does not answer, the previous one is put back.
set -euo pipefail

releases=/opt/lantern/releases
current=/opt/lantern/current
here=$(cd "$(dirname "$0")/.." && pwd)

die() { echo "deploy: $*" >&2; exit 1; }

host=''
rollback=''
while [ $# -gt 0 ]; do
  case $1 in
    --host) host=${2:?--host needs user@server}; shift 2 ;;
    --rollback) rollback=1; shift ;;
    -h | --help) sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown option $1 (see --help)" ;;
  esac
done

if [ -n "$host" ]; then
  [[ $host != -* ]] || die 'the host cannot start with -'
  git -C "$here" rev-parse --verify -q HEAD >/dev/null || die 'commit your copy first: the last commit is what is sent'
  [ -z "$(git -C "$here" status --porcelain)" ] || echo 'deploy: note: uncommitted changes are not sent' >&2
  dir=$(ssh "$host" mktemp -d /tmp/lantern-deploy.XXXXXX)
  [[ $dir == /tmp/lantern-deploy.* ]] || die "could not make a folder on $host"
  # the folder name is meant to be filled in here
  # shellcheck disable=SC2029
  git -C "$here" archive HEAD | ssh "$host" "tar -x -C '$dir'"
  flag=${rollback:+--rollback}
  # -t: sudo may ask for a password
  ssh -t "$host" "sudo '$dir/scripts/deploy.sh' $flag; code=\$?; rm -rf '$dir'; exit \$code"
  exit
fi

[ "$(id -u)" = 0 ] || die 'run it as root (sudo)'
if [ ! -x /opt/nodejs/bin/node ] || [ ! -f /etc/lantern/lantern.env ]; then die 'run scripts/setup-server.sh first'; fi
export PATH=/opt/nodejs/bin:$PATH
port=$(sed -n 's/^PORT=//p' /etc/lantern/lantern.env | tail -n 1)
port=${port:-3000}

healthy() {
  for _ in $(seq 1 30); do
    if systemctl is-active --quiet lantern && curl -fsS -m 3 "http://127.0.0.1:$port/healthz" >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  return 1
}
switch_to() {
  ln -sfn "$1" "$current.new"
  mv -T "$current.new" "$current"
  systemctl restart lantern
}
previous=$(readlink -f "$current" 2>/dev/null || true)

if [ -n "$rollback" ]; then
  # release folders are named by date, so sorting by name is sorting by age
  target=$(find "$releases" -mindepth 1 -maxdepth 1 -type d | sort | awk -v now="$previous" '$0 < now' | tail -n 1)
  [ -n "$target" ] || die 'there is no earlier release'
  switch_to "$target"
  healthy || die "the earlier release does not answer either: journalctl -u lantern"
  echo "Back on $(basename "$target")"
  exit
fi

release=$releases/$(date -u +%Y%m%d-%H%M%S)
[ ! -e "$release" ] || die 'deployed less than a second ago; try again'
umask 022
mkdir -p "$release"
trap '[ "$(readlink -f "$current" 2>/dev/null)" = "$release" ] || rm -rf "$release"' EXIT
# only what the server needs: anything else lying in the folder (a backup, a key) stays where it is
tar -C "$here" -cf - package.json package-lock.json server public locales guide scripts LICENSE | tar -C "$release" -xf - --no-same-owner
echo 'Installing and building'
(cd "$release" && npm ci --ignore-scripts --omit=dev --no-audit --no-fund --no-update-notifier && npm run build)
chmod -R a+rX,go-w "$release"

switch_to "$release"
if ! healthy; then
  echo 'deploy: the new release does not answer. Its last lines:' >&2
  journalctl -u lantern -n 20 --no-pager >&2 || true
  if [ -n "$previous" ] && [ -d "$previous" ]; then
    switch_to "$previous"
    die "put $(basename "$previous") back"
  fi
  die 'there is no earlier release to go back to'
fi
echo "Lantern is running ($(basename "$release"))"

# keep the five newest releases
find "$releases" -mindepth 1 -maxdepth 1 -type d | sort | head -n -5 | while read -r old; do rm -rf "$old"; done

# a code has no spaces; once there is an account the answer is a sentence
code=$(lantern-cli setup-code)
if [[ $code != *' '* ]]; then
  url=$(sed -n 's/^PUBLIC_URL=//p' /etc/lantern/lantern.env | tail -n 1)
  echo "No account yet. Open $url/signup and use this setup code: $code"
fi
