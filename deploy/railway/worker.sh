#!/bin/sh
set -eu
umask 077
fail() { echo "$1" >&2; exit 1; }
mount=/var/lock/oss-hub-mail
mountpoint -q "$mount" || fail 'missing lock volume'
for id in "${RAILWAY_SERVICE_ID:-}" "${RAILWAY_ENVIRONMENT_ID:-}"; do
  case "$id" in *[!0-9a-f-]*) fail 'invalid Railway identity';; esac
  printf '%s\n' "$id" | grep -Eq '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' || fail 'invalid Railway identity'
done
# One Railway service in one environment owns this dedicated volume.
owner="$RAILWAY_ENVIRONMENT_ID:$RAILWAY_SERVICE_ID"
if [ "$(id -u)" = 0 ]; then
  chown node:node "$mount"
  mkdir -p /run/oss-hub-mail
  chown node:node /run/oss-hub-mail
  printf '%s' "$owner" | sha256sum | cut -c1-32 > /run/oss-hub-machine-id
  chmod 444 /run/oss-hub-machine-id
  exec setpriv --reuid=node --regid=node --clear-groups --no-new-privs "$0"
fi
exec 9<>"$mount/sender.lock"
flock -xn 9 || fail 'sender already locked'
if [ ! -e "$mount/owner" ]; then
  printf '%s\n' "$owner" > "$mount/owner"
fi
[ "$(cat "$mount/owner")" = "$owner" ] || fail 'volume identity mismatch'
rm -f /run/oss-hub-mail/ready
if [ "${OSS_HUB_MAINTENANCE:-}" = 1 ]; then
  echo 'worker fenced'
  exit 0
fi
exec node --require ./runtime.cjs dist/src/cli.js mail-worker
