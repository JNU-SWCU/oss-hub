#!/usr/bin/env bash
# Runs inside the controller with the real, but isolated, VM daemon.
set -euo pipefail
root=${1:?fixture host root}
repo=$root/repo
work=$root/cd
export OSS_HUB_RUNTIME_DIR=$work/runtime OSS_HUB_EDGE_DIR=$work/edge SECRETS_DIR=$work/secrets
export OSS_HUB_NGINX_CONF_DIR=$OSS_HUB_RUNTIME_DIR/nginx OSS_HUB_ENV_FILE=$work/compose.env RELEASE_SOURCE=$work/source
export R2_STORAGE_ACCESS_KEY_ID=fixture R2_STORAGE_SECRET_ACCESS_KEY=fixture
export SUBMISSION_FILE_S3_ACCESS_KEY_ID=$R2_STORAGE_ACCESS_KEY_ID SUBMISSION_FILE_S3_SECRET_ACCESS_KEY=$R2_STORAGE_SECRET_ACCESS_KEY
export GITHUB_COLLECTION_APP_PRIVATE_KEY_SOURCE=$SECRETS_DIR/current/collection.pem
export GITHUB_OPERATIONS_APP_PRIVATE_KEY_SOURCE=$SECRETS_DIR/current/operations.pem
export OSS_HUB_EDGE_CONNECT=nginx:443
origin=origin.jnu-oss-hub.com
cert=$OSS_HUB_EDGE_DIR/letsencrypt/live/$origin
export SSL_CERT_FILE=$cert/fullchain.pem
compose=(docker compose -p oss-hub --env-file "$OSS_HUB_ENV_FILE" -f "$work/v0.0.201/compose.yml")
export IMAGE_TAG=v0.0.201
cleanup() {
  local status=$?
  if [[ -n ${frontend:-} ]]; then kill "$frontend" 2>/dev/null || :; wait "$frontend" 2>/dev/null || :; fi
  if (( status )); then
    "${compose[@]}" ps -a >&2 || :
    "${compose[@]}" logs --tail 10 backend nginx >&2 || :
  fi
  docker network disconnect -f oss-hub_default "$HOSTNAME" >/dev/null 2>&1 || :
  if [[ -e $work/v0.0.201/compose.yml ]]; then "${compose[@]}" down --volumes --remove-orphans >/dev/null || :; fi
  for i in 201 202 203; do docker image rm "oss-hub-backend:v0.0.$i" >/dev/null 2>&1 || :; done
}
[[ "$root" == /var/lib/oss-hub-ci && ${OSS_HUB_CONTAINER_CONTROLLER:-} == 1 ]]
[[ -z $(docker ps -aq --filter label=com.docker.compose.project=oss-hub) ]]
[[ -z $(docker network ls --filter label=com.docker.compose.project=oss-hub -q) ]]
[[ -z $(docker volume ls --filter label=com.docker.compose.project=oss-hub -q) ]]
for i in 201 202 203; do ! docker image inspect "oss-hub-backend:v0.0.$i" >/dev/null 2>&1 || exit 1; done
mkdir -m 755 "$work" "$root/boundary-workspace"
trap cleanup EXIT
mkdir -p "$cert" "$OSS_HUB_EDGE_DIR"/{bin,www} "$OSS_HUB_NGINX_CONF_DIR" "$OSS_HUB_RUNTIME_DIR/locks"
install -d -m 2750 -g 1000 "$SECRETS_DIR"
openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj "/CN=$origin" \
  -addext "subjectAltName=DNS:$origin" -keyout "$cert/privkey.pem" -out "$cert/fullchain.pem" >/dev/null 2>&1
chmod 600 "$cert/privkey.pem"
openssl passwd -apr1 fixture | { read -r hash; printf 'fixture:%s\n' "$hash"; } > "$OSS_HUB_EDGE_DIR/oss-hub-origin.htpasswd"
chmod 644 "$OSS_HUB_EDGE_DIR/oss-hub-origin.htpasswd"
printf 'user = "fixture:fixture"\n' > "$OSS_HUB_EDGE_DIR/origin-health.curl"
chmod 600 "$OSS_HUB_EDGE_DIR/origin-health.curl"
install -m 755 "$repo/deploy/edge/reload.sh" "$OSS_HUB_EDGE_DIR/bin/edge-reload"
cat > "$OSS_HUB_ENV_FILE" <<'ENV'
POSTGRES_USER=fixture
POSTGRES_PASSWORD=fixture
POSTGRES_DB=fixture
DATABASE_URL=postgresql://fixture:fixture@postgres:5432/fixture
SESSION_SECRET=fixture
FRONTEND_URL=http://127.0.0.1:18443
GITHUB_OAUTH_CLIENT_ID=fixture
GITHUB_OAUTH_CLIENT_SECRET=fixture
GITHUB_COLLECTION_APP_ID=1
GITHUB_OPERATIONS_APP_ID=2
GITHUB_APP_ORG=fixture
SUBMISSION_FILE_STORAGE_MODE=s3
SUBMISSION_FILE_S3_ENDPOINT=https://fixture.invalid
SUBMISSION_FILE_S3_REGION=auto
SUBMISSION_FILE_S3_BUCKET=fixture
SUBMISSION_FILE_S3_FORCE_PATH_STYLE=true
MAIL_MODE=dry-run
ENV

git init -q "$RELEASE_SOURCE"
for i in 201 202 203; do
  tag=v0.0.$i
  snapshot=$work/$tag
  mkdir -p "$snapshot/deploy/nginx"
  # Keep the actual service definitions, with paths rebased and public host
  # publications omitted. Tests reach the real TLS listener on the app network.
  sed -e "s|/var/lib/oss-hub/|$work/|g" \
    -e "/^    ports:/,+3d" "$repo/compose.yml" > "$snapshot/compose.yml"
  cp "$repo/deploy/nginx/"*.conf "$snapshot/deploy/nginx/"
  cp -R "$snapshot/compose.yml" "$snapshot/deploy" "$RELEASE_SOURCE/"
  printf '%s\n' "$tag" > "$RELEASE_SOURCE/version"
  git -C "$RELEASE_SOURCE" add --all
  git -C "$RELEASE_SOURCE" write-tree > "$snapshot/sha"
  git -C "$RELEASE_SOURCE" tag "$tag" "$(<"$snapshot/sha")"
  docker build --quiet --label "org.opencontainers.image.version=$tag" \
    --label "org.opencontainers.image.revision=$(<"$snapshot/sha")" -t "oss-hub-backend:$tag" "$repo/deploy/jenkins-controller/fixture"
  generation=$(mktemp -d "$SECRETS_DIR/gen.XXXXXX")
  [[ $(stat -c %g "$generation") == 1000 ]]
  for role in collection operations; do
    install -g 1000 -m 640 "$root/raw/$role" "$generation/$role.pem"
  done
  chmod 750 "$generation"
  printf '%s\n' "$generation" > "$snapshot/generation"
done
old=$work/v0.0.201
ln -s "$(<"$old/generation")" "$SECRETS_DIR/current"
cp "$old/deploy/nginx/"*.conf "$OSS_HUB_NGINX_CONF_DIR/"
printf 'upstream oss_hub_backend { server oss-hub-backend-1:4000; }\n' > "$OSS_HUB_NGINX_CONF_DIR/upstream.conf"
"${compose[@]}" up -d certbot
"${compose[@]}" up -d --wait postgres backend nginx
nginx_id=$("${compose[@]}" ps -q nginx)
docker network connect oss-hub_default "$HOSTNAME"
node "$repo/deploy/jenkins-controller/fixture/frontend.cjs" "$SSL_CERT_FILE" "$work/fail-once" &
frontend=$!
for ((attempt=0; attempt<10; attempt++)); do
  if curl -fs http://127.0.0.1:18443/ >/dev/null; then break; fi
  sleep 1
done
curl -fs http://127.0.0.1:18443/ >/dev/null
# Run the actual embedded Jenkinsfile boundary checker before checkout.
awk '/^node --input-type=module <<.NODE./ {copy=1} copy {print} /^NODE$/ && copy {exit}' "$repo/Jenkinsfile" > "$work/mount-check.sh"
test -s "$work/mount-check.sh"
CONTROLLER_DIR="$root/boundary-workspace" bash -e "$work/mount-check.sh"
if CONTROLLER_DIR="$OSS_HUB_NGINX_CONF_DIR" bash -e "$work/mount-check.sh"; then
  echo 'Mount checker accepted an overlapping workspace' >&2; exit 1
fi
printf '7 MOUNT_BOUNDARY=ok (real bind sources accepted, overlap rejected)\n'
if legacy_error=$(bash "$repo/deploy/jenkins/user-consolidation-migrate.sh" --verify-prebuilt 2>&1); then
  echo 'Container admitted the legacy user-consolidation migration' >&2; exit 1
fi
[[ "$legacy_error" == 'FAIL_CLOSED USER_CONSOLIDATION_REQUIRES_HOST_EDGE' ]]

probe=$repo/deploy/jenkins/probe-release-state.mjs
activate=$repo/deploy/jenkins/activate-release.sh
capture() {
  node "$probe" "$1" "$(<"$work/$1/sha")" --capture "$RELEASE_SOURCE" "$SECRETS_DIR" "$work/$1/keys.json" > "$work/$1/state.json"
}
run_activation() {
  local tag=$1 back=$2 result=0
  RELEASE_TAG=$tag RELEASE_SHA="$(<"$work/$tag/sha")" CANDIDATE_COMPOSE="$work/$tag/compose.yml" \
    STAGED_KEY_GENERATION="$(<"$work/$tag/generation")" PREVIOUS_STATE="$work/$back/state.json" \
    PREVIOUS_KEY_IDENTITY="$work/$back/keys.json" bash "$activate" > "$work/$tag/activation.log" 2>&1 || result=$?
  cat "$work/$tag/activation.log"
  return "$result"
}
capture v0.0.201
run_activation v0.0.202 v0.0.201
grep -qx 'ACTIVATION=ok' "$work/v0.0.202/activation.log"
capture v0.0.202
: > "$work/fail-once"
if run_activation v0.0.203 v0.0.202; then echo 'Injected smoke failure was not detected' >&2; exit 1; fi
grep -Fxq 'FAIL_CLOSED smoke: method=GET expected=200 actual=418' "$work/v0.0.203/activation.log"
grep -Fxq 'RECOVERY=ok; deployment remains failed' "$work/v0.0.203/activation.log"
node "$probe" v0.0.202 "$(<"$work/v0.0.202/sha")" --verify "$work/v0.0.202/state.json" "$SECRETS_DIR" >/dev/null
[[ $("${compose[@]}" ps -q nginx) == "$nginx_id" ]]
status=$(docker run --rm --network "container:$nginx_id" --entrypoint curl oss-hub-backend:v0.0.202 -sS -w '%{http_code}' -o /dev/null -H 'Host: localhost' -H 'X-Vercel-Forwarded-For: fixture' http://127.0.0.1:8081/api/v1/health)
[[ "$status" == 200 ]]
printf '8 CD_CONTRACT=ok (activation, injected 418, recovery, unchanged nginx, netns=%s, UID/GID 1000 key reads)\n' "$status"
