#!/usr/bin/env bash
# 외부와 차단된 Docker 네트워크에서 중계 서버부터 실제 앱, DB, 첨부 저장소, 메일 워커까지 확인한다.
# 릴리스 전에 직접 실행한다. 운영 자격이나 데이터는 쓰지 않는다.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
root="$(cd ../../.. && pwd)"
id="app-test-$$"
database=oss_hub_000001
certs="$(mktemp -d)"

cleanup() {
  docker rm -f "$id-edge" "$id-worker" "$id-api" "$id-external" "$id-s3" "$id-db" > /dev/null 2>&1 || true
  docker volume rm "$id-lock" > /dev/null 2>&1 || true
  docker network rm "$id" > /dev/null 2>&1 || true
  rm -f "$certs/key.pem" "$certs/cert.pem"
  rmdir "$certs"
}
trap cleanup EXIT

docker build --quiet --tag app-test-base --file "$root/apps/backend/Dockerfile" "$root" > /dev/null
docker build --quiet --tag app-test-api --target backend --build-arg BASE_IMAGE=app-test-base .. > /dev/null
docker build --quiet --tag app-test-worker --target worker --build-arg BASE_IMAGE=app-test-base .. > /dev/null
docker build --quiet --tag app-test-edge ../health-edge > /dev/null

openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=synthetic \
  -addext 'subjectAltName=DNS:github.com,DNS:api.github.com,DNS:accounts.google.com,DNS:smtp.gmail.com' \
  -keyout "$certs/key.pem" -out "$certs/cert.pem" 2> /dev/null
chmod 755 "$certs"
chmod 644 "$certs"/*.pem

docker network create --internal "$id" > /dev/null
docker volume create "$id-lock" > /dev/null
docker run -d --name "$id-db" --network "$id" --network-alias database.test \
  -e POSTGRES_PASSWORD=synthetic -e POSTGRES_DB="$database" postgres:17 > /dev/null
docker run -d --name "$id-s3" --network "$id" --network-alias object-storage \
  -e COM_ADOBE_TESTING_S3MOCK_STORE_INITIAL_BUCKETS=synthetic \
  adobe/s3mock:5.2.3@sha256:ab01a6946750f451ca215a47e91030695b260e4003b8a5a6201d25029b8fca92 > /dev/null
docker run -d --name "$id-external" --network "$id" --network-alias external \
  --network-alias github.com --network-alias api.github.com \
  --network-alias accounts.google.com --network-alias smtp.gmail.com \
  -v "$certs:/certs:ro" -v "$PWD/external.cjs:/external.cjs:ro" \
  node:24-alpine node /external.cjs > /dev/null

query() { docker exec -i "$id-db" psql -qAt -v ON_ERROR_STOP=1 -h 127.0.0.1 -U postgres -d "$database" "$@"; }
for _ in $(seq 60); do
  if query -c 'select 1' > /dev/null 2>&1; then break; fi
  sleep 1
done
docker run --rm --network "$id" -e DATABASE_URL="postgresql://postgres:synthetic@database.test/$database" \
  app-test-base ./node_modules/.bin/prisma migrate deploy > /dev/null

service=11111111-1111-4111-8111-111111111111
environment=22222222-2222-4222-8222-222222222222
sha() { shasum -a 256 | cut -c1-"$1"; }
sender=$(printf '%s' "$(printf '%s' "$environment:$service" | sha 32)" | sha 64)
query << SQL
CREATE ROLE sg_runtime LOGIN PASSWORD 'synthetic';
GRANT USAGE ON SCHEMA public TO sg_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO sg_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO sg_runtime;
UPDATE "MailControl" SET mode = 'PAUSED' WHERE id = 1;
UPDATE "MailControl" SET mode = 'JOBS', "senderHost" = '$sender' WHERE id = 1;
SQL

config() {
  ROLE=$1 DATABASE_URL="postgresql://sg_runtime:synthetic@database.test/$database" node -e '
    const { ROLE, DATABASE_URL } = process.env;
    const fill = (names) => Object.fromEntries(names.map((name) => [name, "synthetic"]));
    const mail = {
      ...fill(["GMAIL_OAUTH_CLIENT_ID", "GMAIL_OAUTH_CLIENT_SECRET", "GMAIL_OAUTH_REFRESH_TOKEN"]),
      GMAIL_SENDER: "sender@example.test",
    };
    const { privateKey } = require("node:crypto").generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const api = {
      ...fill([
        "GITHUB_OAUTH_CLIENT_ID", "GITHUB_OAUTH_CLIENT_SECRET", "GITHUB_APP_ORG",
        "SUBMISSION_FILE_S3_BUCKET", "SUBMISSION_FILE_S3_ACCESS_KEY_ID", "SUBMISSION_FILE_S3_SECRET_ACCESS_KEY",
      ]),
      SESSION_SECRET: "synthetic".repeat(8),
      GITHUB_COLLECTION_APP_ID: "1",
      GITHUB_COLLECTION_APP_PRIVATE_KEY_FILE: privateKey,
      GITHUB_OPERATIONS_APP_ID: "2",
      GITHUB_OPERATIONS_APP_PRIVATE_KEY_FILE: privateKey,
      SUBMISSION_FILE_STORAGE_MODE: "local",
      SUBMISSION_FILE_S3_ENDPOINT: "http://object-storage:9090",
      SUBMISSION_FILE_S3_REGION: "us-east-1",
      SUBMISSION_FILE_S3_FORCE_PATH_STYLE: "true",
    };
    console.log(JSON.stringify({ DATABASE_URL, ...(ROLE === "worker" ? mail : api) }));
  '
}
common=(--network "$id" -e RAILWAY_REPLICA_REGION=asia-southeast1-eqsg3a -e OSS_HUB_MAINTENANCE=0
  -e DATABASE_HOST=database.test -e FRONTEND_URL=https://jnu-oss-hub.com
  -e NODE_EXTRA_CA_CERTS=/certs/cert.pem -v "$certs:/certs:ro")
docker run -d --name "$id-api" --network-alias api.test "${common[@]}" \
  -e RAILWAY_SERVICE_NAME=origin-sg -e MAIL_MODE=dry-run -e PORT=4000 \
  -e SG_CONFIG="$(config api)" app-test-api > /dev/null
docker run -d --name "$id-worker" "${common[@]}" \
  -e RAILWAY_SERVICE_NAME=mail-worker -e MAIL_MODE=send \
  -e RAILWAY_SERVICE_ID="$service" -e RAILWAY_ENVIRONMENT_ID="$environment" \
  -v "$id-lock:/var/lock/oss-hub-mail" \
  -e SG_CONFIG="$(config worker)" app-test-worker > /dev/null
docker run -d --name "$id-edge" --network "$id" --network-alias edge \
  -e UPSTREAM_HOST=api.test -e TRAFFIC_MODE=live \
  -e ORIGIN_AUTH_B64="$(printf 'edge:{PLAIN}synthetic-password\n' | base64)" app-test-edge > /dev/null

fail() {
  docker logs --tail 20 "$id-api" >&2
  docker logs --tail 20 "$id-worker" >&2
  exit 1
}
for _ in $(seq 60); do
  if docker exec "$id-edge" curl -sf http://127.0.0.1:8080/api/v1/health > /dev/null; then break; fi
  sleep 1
done
client() {
  docker run --rm --network "$id" -v "$PWD/client.cjs:/client.cjs:ro" node:24-alpine node /client.cjs "$1" || fail
}
client staff
# 운영팀 승인 화면은 이 시험의 대상이 아니라 합성 DB에서 바로 승인한다.
query -c "UPDATE \"User\" SET \"approvalStatus\" = 'APPROVED', \"approvalDecidedAt\" = now() WHERE type = 'STAFF'"
client flow
client limits
[[ "$(docker inspect -f '{{.State.Status}}' "$id-worker")" == running ]] || fail
echo 'APP_TEST=ok'
