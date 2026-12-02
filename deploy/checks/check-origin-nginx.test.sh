#!/usr/bin/env bash
set -euo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
checker="$repo_root/deploy/checks/check-origin-nginx.sh"
source="$repo_root/deploy/nginx/nginx.conf"
fixture_dir=$(mktemp -d "${TMPDIR:-/tmp}/origin-nginx-contract.XXXXXX")
trap 'rm -rf "$fixture_dir"' EXIT
passed=0
failed=0

expect_pass() { if bash "$checker" "$2" >/dev/null; then printf 'ok - %s\n' "$1"; passed=$((passed + 1)); else printf 'not ok - %s\n' "$1" >&2; failed=$((failed + 1)); fi; }
expect_fail() { if bash "$checker" "$2" >/dev/null 2>&1; then printf 'not ok - %s (expected failure)\n' "$1" >&2; failed=$((failed + 1)); else printf 'ok - %s\n' "$1"; passed=$((passed + 1)); fi; }

mutate() {
  local description=$1 old=$2 new=$3 last=${4:-0}
  python3 - "$source" "$fixture_dir/mutated.conf" "$old" "$new" "$last" <<'PY'
from pathlib import Path
import sys
source, destination, old, new, last = sys.argv[1:]
text = Path(source).read_text()
index = text.rfind(old) if last == '1' else text.find(old)
if index < 0:
    raise SystemExit(f'mutation anchor missing: {old}')
Path(destination).write_text(text[:index] + new + text[index + len(old):])
PY
  expect_fail "$description" "$fixture_dir/mutated.conf"
}

expect_pass 'canonical boundary' "$source"
mutate 'rejects legacy IP certificate' 'origin.jnu-oss-hub.com/fullchain.pem' '54.116.116.174/fullchain.pem'
mutate 'rejects wrong public rate zone' 'limit_req zone=api burst=30' 'limit_req zone=oauth burst=30' 1
mutate 'rejects dropping Vercel identity before rate limiting' 'default $http_x_vercel_forwarded_for;' 'default "";'
mutate 'commented origin auth does not satisfy contract' 'auth_basic_user_file /etc/nginx/oss-hub-origin.htpasswd;' '# auth_basic_user_file /etc/nginx/oss-hub-origin.htpasswd;'
mutate 'quoted fake auth does not satisfy contract' 'auth_basic_user_file /etc/nginx/oss-hub-origin.htpasswd;' 'add_header X-Fake "first-line
auth_basic_user_file /etc/nginx/oss-hub-origin.htpasswd;
last-line" always;'
mutate 'rejects OAuth POST over TLS' 'limit_except GET { deny all; }' 'limit_except GET POST { deny all; }' 1
mutate 'rejects generic PUT over TLS' 'limit_except GET HEAD POST PATCH DELETE { deny all; }' 'limit_except GET HEAD POST PUT PATCH DELETE { deny all; }' 1
mutate 'rejects public Jenkins UI route' 'location / {' 'location = /job/oss-hub-release-cd/build {' 1
mutate 'requires exact TLS webhook' 'location = /hooks/jenkins {' 'location = /disabled-hook {'
mutate 'rejects webhook GET' 'limit_except POST { deny all; }' 'limit_except GET POST { deny all; }'
mutate 'requires webhook query passthrough' '/generic-webhook-trigger/invoke;' '/generic-webhook-trigger/invoke?;'
mutate 'rejects query strings in origin access logs' '$request_method $uri' '$request_method $request_uri'
mutate 'requires webhook error log suppression' 'error_log /dev/null;' 'error_log /var/log/nginx/error.log;'
mutate 'rejects auth bypass on other TLS paths' 'location /api/v1/ {' $'location /api/v1/ {\n        auth_basic off;' 1
mutate 'rejects proxy-peer rate key' '$vercel_client_key zone=api:10m' '$binary_remote_addr zone=api:10m'
mutate 'rejects missing client guard in internal server' 'if ($vercel_client_key = "") { return 403; }' 'if ($vercel_client_key = "blocked") { return 403; }'
mutate 'rejects missing client guard in TLS server' 'if ($vercel_client_key = "") { return 403; }' 'if ($vercel_client_key = "blocked") { return 403; }' 1
mutate 'internal proxy strips identity before backend' 'proxy_set_header X-Vercel-Forwarded-For "";' 'proxy_set_header X-Vercel-Forwarded-For $http_x_vercel_forwarded_for;'
mutate 'generic ingress is only API v1' 'location /api/v1/ {' 'location /api/ {'
mutate 'rejects generic OPTIONS' 'limit_except GET HEAD POST PATCH DELETE { deny all; }' 'limit_except GET HEAD POST PATCH DELETE OPTIONS { deny all; }'
mutate 'rejects internal wildcard host' 'server_name jnu-oss-hub.com localhost 127.0.0.1 [::1];' 'server_name _;'
retired='location = /api/v1/admin/collection/discover-external { limit_except POST { deny all; } proxy_pass http://oss_hub_backend; }'
mutate 'rejects retired admin discovery route over TLS' 'location /api/v1/ {' "$retired location /api/v1/ {" 1
mutate 'rejects retired admin discovery route internally' 'location /api/v1/ {' "$retired location /api/v1/ {"
mutate 'rejects retired admin discovery route nested under TLS' 'location /api/v1/ {' "location /api/v1/ { $retired" 1
mutate 'rejects retired admin discovery route nested internally' 'location /api/v1/ {' "location /api/v1/ { $retired"
mutate 'requires TLS default handshake rejection' 'ssl_reject_handshake on;' 'ssl_reject_handshake off;'
mutate 'requires ACME exception' 'location ^~ /.well-known/acme-challenge/' 'location ^~ /.well-known/disallowed/'
mutate 'rejects public HTTP API block' 'return 308 https://origin.jnu-oss-hub.com$request_uri;' $'return 308 https://origin.jnu-oss-hub.com$request_uri;\n    }\n    location /api/v1/ { proxy_pass http://oss_hub_backend;'
mutate 'requires the chunked upload limit in the API dispatch' $'location @origin_api_upload {\n        client_max_body_size 6m;' $'location @origin_api_upload {\n        client_max_body_size 1m;'
mutate 'keeps the default body limit on exact API routes' $'location @origin_api {\n' $'location @origin_api {\n        client_max_body_size 6m;\n'
mutate 'requires TLS boundary header stripping' 'proxy_set_header Authorization "";' 'proxy_set_header Authorization $http_authorization;' 1

printf '%s origin nginx contract tests passed; %s failed\n' "$passed" "$failed"
(( failed == 0 ))
