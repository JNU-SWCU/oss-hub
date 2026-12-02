#!/usr/bin/env bash
# Daily edge certificate watch, run by the oss-hub-edge-watch job.
# It alerts (exit 1) when the served certificate expires within the threshold, the last
# certbot renewal failed, or the periodic nginx reload has not succeeded recently.
# It never changes the edge; deployment and recovery do not depend on it.
set -euo pipefail

server_name="${EDGE_WATCH_SERVER_NAME:-origin.jnu-oss-hub.com}"
connect="${EDGE_WATCH_CONNECT:-127.0.0.1:443}"
min_days="${EDGE_WATCH_MIN_DAYS:-21}"
max_reload_age="${EDGE_WATCH_MAX_RELOAD_AGE_SECONDS:-129600}"
handshake_timeout="${EDGE_WATCH_HANDSHAKE_TIMEOUT_SECONDS:-15}"
renew_failed="${EDGE_WATCH_RENEW_FAILED:-/var/lib/oss-hub/edge/letsencrypt/renew.failed}"
last_ok="${EDGE_WATCH_LAST_OK:-/var/lib/oss-hub/runtime/locks/last-ok}"

alerts=()
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

if timeout "$handshake_timeout" openssl s_client -connect "$connect" -servername "$server_name" </dev/null >"$work/handshake" 2>&1 \
  && openssl x509 -noout -enddate -fingerprint -sha256 <"$work/handshake" >"$work/cert" 2>/dev/null; then
  printf 'EDGE_CERT %s\n' "$(tr '\n' ' ' <"$work/cert")"
  if ! openssl x509 -noout -checkend "$((min_days * 86400))" <"$work/handshake" >/dev/null; then
    alerts+=("served certificate expires within ${min_days} days")
  fi
else
  alerts+=("served certificate could not be read from ${connect} (${server_name})")
fi

if [ -e "$renew_failed" ]; then
  alerts+=("certbot renewal failed: $(head -c 300 "$renew_failed" | tr '\n' ' ')")
fi

if [ ! -s "$last_ok" ]; then
  alerts+=("periodic nginx reload has no last-ok record")
else
  last="$(cat "$last_ok")"
  if ! [[ "$last" =~ ^[0-9]+$ ]]; then
    alerts+=("periodic nginx reload last-ok is not epoch seconds")
  elif [ "$(($(date +%s) - last))" -gt "$max_reload_age" ]; then
    alerts+=("periodic nginx reload has not succeeded for over $((max_reload_age / 3600)) hours")
  fi
fi

if [ "${#alerts[@]}" -gt 0 ]; then
  for alert in "${alerts[@]}"; do
    printf 'EDGE_WATCH_ALERT %s\n' "$alert"
  done
  exit 1
fi
printf 'EDGE_WATCH_OK\n'
