#!/usr/bin/env bash
# Verify that the edge serves the certificate stored under the edge directory.
# Source it for check_serving_certificate, or run it to check once and exit non-zero on mismatch.
serving_certificate() {
  timeout 4 openssl s_client -connect "${OSS_HUB_EDGE_CONNECT:-127.0.0.1:443}" -servername "$domain" -verify_hostname "$domain" -verify_return_error </dev/null 2>/dev/null \
    | openssl x509 "$@"
}

check_serving_certificate() {
  local served expected
  local edge=${OSS_HUB_EDGE_DIR:-/var/lib/oss-hub/edge}
  local domain=origin.jnu-oss-hub.com
  local certificate=${OSS_HUB_EDGE_CERTIFICATE:-$edge/letsencrypt/live/$domain/fullchain.pem}
  expected=$(openssl x509 -in "$certificate" -noout -fingerprint -sha256) || return 1
  served=$(serving_certificate -noout -fingerprint -sha256) || return 1
  [[ "$expected" == "$served" ]] || return 1
  if ! openssl x509 -in "$certificate" -checkend 1209600 -noout >/dev/null; then
    printf 'CERT_EXPIRY_WARNING origin certificate expires within 14 days\n' >&2
  fi
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  set -euo pipefail
  check_serving_certificate || { echo 'FAIL_CLOSED invalid or mismatched serving certificate' >&2; exit 1; }
fi
