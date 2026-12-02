#!/usr/bin/env bash
# Contract tests for edge-watch.sh against a local TLS server.
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
subject="$script_dir/edge-watch.sh"
failures=0
server_pid=''

setup() {
  work="$(mktemp -d)"
  date +%s > "$work/last-ok"
}

teardown() {
  if [ -n "$server_pid" ]; then
    kill "$server_pid" 2>/dev/null || true
    wait "$server_pid" 2>/dev/null || true
    server_pid=''
  fi
  rm -rf "$work"
}

# serve <days>: serves a self-signed certificate valid for <days> days on a free port.
serve() {
  openssl req -x509 -newkey rsa:2048 -nodes -days "$1" -subj '/CN=origin.jnu-oss-hub.com' \
    -keyout "$work/key.pem" -out "$work/cert.pem" >/dev/null 2>&1
  port=$((20000 + RANDOM % 20000))
  openssl s_server -quiet -accept "127.0.0.1:$port" -cert "$work/cert.pem" -key "$work/key.pem" \
    -www </dev/null >/dev/null 2>&1 &
  server_pid=$!
  for _ in $(seq 1 50); do
    openssl s_client -connect "127.0.0.1:$port" </dev/null >/dev/null 2>&1 && return 0
    sleep 0.1
  done
  return 1
}

watch() {
  EDGE_WATCH_CONNECT="127.0.0.1:${port:-1}" EDGE_WATCH_RENEW_FAILED="$work/renew.failed" \
    EDGE_WATCH_LAST_OK="$work/last-ok" bash "$subject"
}
refute() { if "$@"; then return 1; fi; }

check() {
  local name=$1
  shift
  setup
  local rc
  set +e
  ( set -e; "$@" ) > "$work/out" 2>&1
  rc=$?
  set -e
  if [ "$rc" -eq 0 ]; then
    printf 'ok - %s\n' "$name"
  else
    printf 'not ok - %s\n' "$name"
    sed 's/^/# /' "$work/out"
    failures=$((failures + 1))
  fi
  teardown
}

healthy_edge_passes() {
  serve 90
  out="$(watch)"
  printf '%s\n' "$out" | grep -q '^EDGE_CERT notAfter='
  printf '%s\n' "$out" | grep -qx EDGE_WATCH_OK
}

certificate_inside_threshold_alerts() {
  serve 20
  refute watch > "$work/watch" 2>&1
  grep -q 'EDGE_WATCH_ALERT served certificate expires within 21 days' "$work/watch"
}

unreachable_edge_alerts() {
  port=1
  refute watch > "$work/watch" 2>&1
  grep -q 'EDGE_WATCH_ALERT served certificate could not be read' "$work/watch"
}

renewal_failure_alerts() {
  serve 90
  printf 'webroot challenge failed\n' > "$work/renew.failed"
  refute watch > "$work/watch" 2>&1
  grep -q 'EDGE_WATCH_ALERT certbot renewal failed: webroot challenge failed' "$work/watch"
}

stale_reload_alerts() {
  serve 90
  printf '%s\n' "$(($(date +%s) - 37 * 3600))" > "$work/last-ok"
  refute watch > "$work/watch" 2>&1
  grep -q 'EDGE_WATCH_ALERT periodic nginx reload has not succeeded for over 36 hours' "$work/watch"
}

stalled_handshake_alerts() {
  port=$((20000 + RANDOM % 20000))
  python3 -c 'import socket,sys,time
s=socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("127.0.0.1", int(sys.argv[1]))); s.listen(1); c,_=s.accept(); time.sleep(60)' "$port" &
  server_pid=$!
  sleep 0.5
  started=$SECONDS
  export EDGE_WATCH_HANDSHAKE_TIMEOUT_SECONDS=2
  refute watch > "$work/watch" 2>&1
  [ $((SECONDS - started)) -lt 10 ]
  grep -q 'EDGE_WATCH_ALERT served certificate could not be read' "$work/watch"
}

missing_reload_record_alerts() {
  serve 90
  rm "$work/last-ok"
  refute watch > "$work/watch" 2>&1
  grep -q 'EDGE_WATCH_ALERT periodic nginx reload has no last-ok record' "$work/watch"
}

check 'a healthy edge passes and prints the served certificate' healthy_edge_passes
check 'a certificate inside 21 days alerts' certificate_inside_threshold_alerts
check 'an unreachable edge alerts' unreachable_edge_alerts
check 'a recorded renewal failure alerts' renewal_failure_alerts
check 'a reload older than 36 hours alerts' stale_reload_alerts
check 'a stalled TLS handshake alerts within the timeout' stalled_handshake_alerts
check 'a missing reload record alerts' missing_reload_record_alerts

[ "$failures" -eq 0 ]
