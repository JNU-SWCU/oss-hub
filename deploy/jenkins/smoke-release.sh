#!/usr/bin/env bash
set -euo pipefail
set +x
: "${PUBLIC_ORIGIN:?}"
controller_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
curl_limits=(--connect-timeout 5 --max-time 15 --retry-max-time 30)
serving_certificate() {
  timeout 4 openssl s_client -connect 127.0.0.1:443 -servername "$domain" -verify_hostname "$domain" -verify_return_error </dev/null 2>/dev/null \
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

if [[ ${CHECK_EDGE_CERTIFICATE:-0} == 1 ]]; then
  check_serving_certificate || { echo 'FAIL_CLOSED invalid or mismatched serving certificate' >&2; exit 1; }
fi
require_status() {
  local expected=$1 method=$2 url=$3 actual
  shift 3
  actual="$(curl "${curl_limits[@]}" -o /dev/null -w '%{http_code}' --silent --show-error --retry 5 --retry-connrefused --request "$method" "$@" "$url")"
  if [[ "$actual" != "$expected" ]]; then
    printf 'FAIL_CLOSED smoke: method=%s expected=%s actual=%s\n' "$method" "$expected" "$actual" >&2
    return 1
  fi
}
require_status 404 GET http://127.0.0.1:8081/
require_status 200 GET "$PUBLIC_ORIGIN/"
for origin in http://127.0.0.1:8081 "$PUBLIC_ORIGIN"; do
  headers=()
  if [[ "$origin" == http:* ]]; then
    headers=(-H 'Host: jnu-oss-hub.com' -H 'X-Vercel-Forwarded-For: 192.0.2.1')
  fi
  require_status 200 GET "$origin/api/v1/health" "${headers[@]}"
  for route in submission-files Submission-Files; do
    require_status 404 GET "$origin/api/v1/$route" "${headers[@]}"
    require_status 401 POST "$origin/api/v1/$route/checks" "${headers[@]}"
  done
  require_status 401 GET "$origin/api/v1/submission-files/1" "${headers[@]}"
  if [[ "$origin" == http:* ]]; then
    bash "$controller_dir/deploy/jenkins/check-upload-body-runtime.sh" "$origin/api/v1/milestone-document-files" "${curl_limits[@]}" --retry 5 --retry-connrefused "${headers[@]}"
  else
    UPLOAD_BODY_PROBE_BYTES=4718592 bash "$controller_dir/deploy/jenkins/check-upload-body-runtime.sh" "$origin/api/v1/milestone-document-files" "${curl_limits[@]}" --retry 5 --retry-connrefused
  fi
done
printf 'RELEASE_SMOKE=ok\n'
