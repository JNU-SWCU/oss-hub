#!/bin/sh
set -eu

lock_dir=${EDGE_LOCK_DIR:-/run/oss-hub-locks}
lock_wait=${EDGE_LOCK_WAIT:-600}

fail() {
  printf 'FAIL_CLOSED EDGE_PERIODIC_RELOAD_FAILED %s\n' "$*" >&2
  exit 1
}

workers() {
  ps -o pid,args | while read -r pid command; do
    case "$command" in 'nginx: worker process'*) printf '%s\n' "$pid" ;; esac
  done
}

# BusyBox flock has no -w option. Acquire the inode shared with activation;
# keep the descriptor open through the request check and worker drain.
exec 9>>"$lock_dir/edge.lock"
deadline=$(( $(date +%s) + lock_wait ))
until flock -xn 9; do
  [ "$(date +%s)" -lt "$deadline" ] || fail 'edge lock wait expired'
  sleep 1
done

nginx -t || fail 'configuration test failed'
old=$(workers)
[ -n "$old" ] || fail 'no nginx workers before reload'
nginx -s reload || fail 'reload signal failed'
deadline=$(( $(date +%s) + 120 ))
while [ "$(date +%s)" -lt "$deadline" ]; do
  current=$(workers)
  drained=true
  for pid in $old; do
    if kill -0 "$pid" 2>/dev/null; then drained=false; break; fi
  done
  if "$drained" && [ -n "$current" ] && wget -q -T 2 -O /dev/null \
      --header 'Host: localhost' --header 'X-Vercel-Forwarded-For: 192.0.2.1' \
      http://127.0.0.1:8081/api/v1/health; then
    next=$(mktemp "$lock_dir/.last-ok.XXXXXX") || fail 'could not create last-ok'
    trap 'rm -f -- "$next"' EXIT
    date +%s >"$next" || fail 'could not write last-ok'
    chmod 644 "$next" || fail 'could not write last-ok'
    mv -f "$next" "$lock_dir/last-ok" || fail 'could not write last-ok'
    exit 0
  fi
  sleep 1
done
fail 'new worker serving or old worker drain not confirmed'
