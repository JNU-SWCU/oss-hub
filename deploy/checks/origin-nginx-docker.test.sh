#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
image=$(docker compose --env-file /dev/null -f "$root/compose.yml" config --no-interpolate --format json | jq -er .services.nginx.image)
scratch=${TMPDIR:-/tmp}
listener=127.0.0.1
if [[ ${OSS_HUB_CONTAINER_CONTROLLER:-0} == 1 ]]; then
  scratch=${OSS_HUB_RUNTIME_DIR:-/var/lib/oss-hub/runtime}/tmp
  listener=$(getent ahostsv4 edge-host | awk 'NR == 1 { print $1 }')
  [[ -n "$listener" ]]
  mkdir -p -- "$scratch"
fi
fixture=$(mktemp -d "$scratch/origin-nginx.XXXXXX")
container=''
cleanup() {
  if [[ -n "$container" ]]; then docker rm -f "$container" >/dev/null; fi
  rm -rf -- "$fixture"
}
trap cleanup EXIT
domain=origin.jnu-oss-hub.com
mkdir -p "$fixture/conf" "$fixture/certs/live/$domain" "$fixture/www/.well-known/acme-challenge" "$fixture/locks"
cp -- "$root/deploy/nginx/"*.conf "$fixture/conf/"
cp -- "$root/deploy/edge/reload.sh" "$fixture/edge-reload"
printf 'fixture-challenge\n' > "$fixture/www/.well-known/acme-challenge/check"
printf 'fixture:%s\n' "$(openssl passwd -apr1 fixture-password)" > "$fixture/htpasswd"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=$domain" -addext "subjectAltName=DNS:$domain" \
  -keyout "$fixture/certs/live/$domain/privkey.pem" -out "$fixture/certs/live/$domain/fullchain.pem" >/dev/null 2>&1
cat > "$fixture/conf/fixture.conf" <<'NGINX'
server {
    listen 4000;
    access_log off;
    client_max_body_size 8m;
    location / { return 200 "backend $request_method $request_uri $http_authorization $http_x_real_ip $http_x_forwarded_for $http_x_forwarded_proto"; }
}
server {
    listen 18080;
    access_log off;
    location = /generic-webhook-trigger/invoke { return 202 "$request_uri"; }
}
NGINX
opts=(--add-host backend:127.0.0.1 --add-host jenkins-bridge:127.0.0.1
  --mount "type=bind,src=$fixture/conf,dst=/etc/nginx/conf.d,readonly"
  --mount "type=bind,src=$fixture/certs,dst=/etc/letsencrypt,readonly"
  --mount "type=bind,src=$fixture/htpasswd,dst=/etc/nginx/oss-hub-origin.htpasswd,readonly"
  --mount "type=bind,src=$fixture/www,dst=/var/www/certbot,readonly"
  --mount "type=bind,src=$fixture/edge-reload,dst=/edge-reload,readonly"
  --mount "type=bind,src=$fixture/locks,dst=/run/oss-hub-locks")
docker run --rm "${opts[@]}" "$image" nginx -t
docker run --rm --entrypoint sh "$image" -ec 'command -v flock; exec 9>/run/check.lock; flock -xn 9'
docker run --rm --entrypoint sh --mount "type=bind,src=$fixture/edge-reload,dst=/edge-reload,readonly" "$image" -ec '
  exec 8>/run/edge.lock; flock -xn 8
  if EDGE_LOCK_DIR=/run EDGE_LOCK_WAIT=1 sh /edge-reload > /run/reload.log 2>&1; then exit 1; fi
  grep -F "FAIL_CLOSED EDGE_PERIODIC_RELOAD_FAILED edge lock wait expired" /run/reload.log
  test ! -e /run/last-ok
'
container=$(docker run -d --rm "${opts[@]}" -p "$listener::443" -p "$listener::80" "$image")
tls_port=$(docker port "$container" 443/tcp); tls_port=${tls_port##*:}
http_port=$(docker port "$container" 80/tcp); http_port=${http_port##*:}
https="https://$domain:$tls_port"
http="http://$domain:$http_port"
curl_base=(curl --noproxy '*' --silent --show-error --max-time 3 --resolve "$domain:$tls_port:$listener" --resolve "$domain:$http_port:$listener"
  --cacert "$fixture/certs/live/$domain/fullchain.pem")

for _ in {1..20}; do
  if "${curl_base[@]}" "$http/.well-known/acme-challenge/check" >/dev/null 2>&1; then break; fi
  sleep 0.2
done

assert_status() {
  local expected=$1 actual
  shift
  actual=$("${curl_base[@]}" -o "$fixture/response" -w '%{http_code}' "$@")
  [[ "$actual" == "$expected" ]] || { printf 'expected %s, received %s\n' "$expected" "$actual" >&2; return 1; }
}
auth=(-u fixture:fixture-password)
client=(-H 'X-Vercel-Forwarded-For: 192.0.2.1')
assert_status 401 "$https/api/v1/health"
assert_status 403 "${auth[@]}" "$https/api/v1/health"
assert_status 200 "${auth[@]}" "${client[@]}" -H 'X-Real-IP: 192.0.2.4' -H 'X-Forwarded-For: 192.0.2.4' "$https/api/v1/health"
[[ $(<"$fixture/response") == 'backend GET /api/v1/health    https' ]]
# Upload bodies up to 6 MiB reach the backend whether or not the client sends
# Content-Length. HTTP/1.1 chunked bodies are read in the named location.
head -c 3145728 /dev/zero > "$fixture/body-3m"
head -c 7340032 /dev/zero > "$fixture/body-7m"
upload=(--http1.1 -X POST "${auth[@]}" "${client[@]}" -H 'Content-Type: application/octet-stream')
assert_status 200 "${upload[@]}" --data-binary @"$fixture/body-3m" "$https/api/v1/milestone-document-files"
assert_status 200 "${upload[@]}" -H 'Transfer-Encoding: chunked' --data-binary @"$fixture/body-3m" "$https/api/v1/milestone-document-files"
assert_status 413 "${upload[@]}" --data-binary @"$fixture/body-7m" "$https/api/v1/milestone-document-files"
assert_status 413 "${upload[@]}" -H 'Transfer-Encoding: chunked' --data-binary @"$fixture/body-7m" "$https/api/v1/milestone-document-files"
# nginx rejects a mismatched Host as a misdirected request after valid SNI.
assert_status 421 -H 'Host: invalid.example' "$https/api/v1/health"
assert_status 404 -H 'Host: invalid.example' "$http/api/v1/health"
assert_status 308 "$http/api/v1/health"
assert_status 200 "$http/.well-known/acme-challenge/check"
[[ $(<"$fixture/response") == 'fixture-challenge' ]]
assert_status 403 "$https/hooks/jenkins"
assert_status 202 -X POST "$https/hooks/jenkins?token=fixture-token"
[[ $(<"$fixture/response") == '/generic-webhook-trigger/invoke?token=fixture-token' ]]
logs=$(docker logs "$container" 2>&1)
[[ "$logs" != *fixture-token* ]]
if curl --noproxy '*' --silent --insecure --max-time 3 --resolve "invalid.example:$tls_port:127.0.0.1" "https://invalid.example:$tls_port"; then
  printf 'wrong SNI must reject the handshake\n' >&2
  exit 1
fi

# Replace the mounted pair without recreating the listener. TLS must still serve
# the old certificate before reload, and trust only the new certificate after it.
live="$fixture/certs/live/$domain"
cp -- "$live/fullchain.pem" "$fixture/original.pem"
openssl req -x509 -newkey rsa:2048 -nodes -days 3 -subj "/CN=$domain" -addext "subjectAltName=DNS:$domain" \
  -keyout "$fixture/new.key" -out "$fixture/new.pem" >/dev/null 2>&1
mv -- "$fixture/new.pem" "$live/fullchain.pem"
mv -- "$fixture/new.key" "$live/privkey.pem"
assert_status 401 --cacert "$fixture/original.pem" "$https/api/v1/health"
docker exec "$container" sh /edge-reload
test -s "$fixture/locks/last-ok"
assert_status 401 "$https/api/v1/health"
if "${curl_base[@]}" --cacert "$fixture/original.pem" "$https/api/v1/health" >/dev/null 2>&1; then
  printf 'origin still serves the old certificate\n' >&2
  exit 1
fi

cat > "$fixture/compose.env" <<EOF
OSS_HUB_NGINX_CONF_DIR=$fixture/conf
IMAGE_TAG=fixture
POSTGRES_USER=fixture
POSTGRES_PASSWORD=fixture
POSTGRES_DB=fixture
DATABASE_URL=fixture
SESSION_SECRET=fixture
FRONTEND_URL=fixture
GITHUB_OAUTH_CLIENT_ID=fixture
GITHUB_OAUTH_CLIENT_SECRET=fixture
GITHUB_COLLECTION_APP_ID=fixture
GITHUB_OPERATIONS_APP_ID=fixture
GITHUB_APP_ORG=fixture
GITHUB_COLLECTION_APP_PRIVATE_KEY_SOURCE=$fixture/collection.pem
GITHUB_OPERATIONS_APP_PRIVATE_KEY_SOURCE=$fixture/operations.pem
SUBMISSION_FILE_STORAGE_MODE=fixture
SUBMISSION_FILE_S3_ENDPOINT=fixture
SUBMISSION_FILE_S3_REGION=fixture
SUBMISSION_FILE_S3_BUCKET=fixture
SUBMISSION_FILE_S3_ACCESS_KEY_ID=fixture
SUBMISSION_FILE_S3_SECRET_ACCESS_KEY=fixture
SUBMISSION_FILE_S3_FORCE_PATH_STYLE=fixture
MAIL_MODE=fixture
EOF
for snapshot in release-A release-B; do
  mkdir "$fixture/$snapshot"
  cp -- "$root/compose.yml" "$fixture/$snapshot/compose.yml"
  for service in nginx certbot; do
    OSS_HUB_NGINX_CONF_DIR="$fixture/conf" docker compose --env-file "$fixture/compose.env" -f "$fixture/$snapshot/compose.yml" config --hash "$service"
  done > "$fixture/$snapshot/hash"
done
cmp -s "$fixture/release-A/hash" "$fixture/release-B/hash"
printf 'origin nginx: 10 listener/route checks passed; syntax, bounded lock, certificate reload and stable snapshot hashes passed\n'
