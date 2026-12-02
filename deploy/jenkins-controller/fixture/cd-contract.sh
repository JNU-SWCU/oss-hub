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
gateway=$(getent ahostsv4 edge-host | awk 'NR == 1 {print $1}')
export OSS_HUB_EDGE_CONNECT=edge-host:28443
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
  # Rebase the real service definitions and publish TLS only on the disposable gateway.
  sed -e "s|/var/lib/oss-hub/|$work/|g" \
    -e "/'80:80'/d" -e "/'127.0.0.1:8081:8081'/d" \
    -e "s/'443:443'/'$gateway:28443:443'/" "$repo/compose.yml" > "$snapshot/compose.yml"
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
docker inspect "$HOSTNAME" | jq -e '.[0].NetworkSettings.Networks | has("oss-hub_default") or has("oss-hub-edge") | not' >/dev/null
bash "$repo/deploy/edge/check-serving-certificate.sh"
edge_curl=(curl -q --noproxy '*' --max-time 3 --silent --show-error --connect-to "origin.jnu-oss-hub.com:443:${OSS_HUB_EDGE_CONNECT:-127.0.0.1:443}" -o /dev/null -w '%{http_code}')
[[ $("${edge_curl[@]}" https://origin.jnu-oss-hub.com/api/v1/health) == 401 ]]
[[ $("${edge_curl[@]}" --config "${OSS_HUB_EDGE_DIR:-/var/lib/oss-hub/edge}/origin-health.curl" -H 'X-Vercel-Forwarded-For: 192.0.2.1' https://origin.jnu-oss-hub.com/api/v1/health) == 200 ]]
printf '8 GATEWAY_TLS=ok (certificate identity and authenticated health from outside the app networks)\n'
node "$repo/deploy/jenkins-controller/fixture/frontend.cjs" "$SSL_CERT_FILE" "$work/fail-once" "$OSS_HUB_EDGE_CONNECT" &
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
state() {
  (cd "$work" && find runtime -type f -print0 | sort -z | xargs -0r sha256sum)
  readlink "$SECRETS_DIR/current"
  "${compose[@]}" ps -q nginx backend postgres certbot | sort
}
before=$(state)
deny() {
  local expected=$1 output; shift
  if output=$(bash "$@" 2>&1); then echo 'Container admitted a host-only action' >&2; exit 1; fi
  [[ "$output" == "$expected" ]] || { printf 'Wrong rejection for %s %s\n' "${1##*/}" "${2:-}" >&2; return 1; }
  [[ $(state) == "$before" ]] || { printf 'State changed after denied %s %s\n' "${1##*/}" "${2:-}" >&2; return 1; }
}
for mode in --verify-prebuilt --start --rehearsal --execute --recover --hold; do
  deny 'FAIL_CLOSED USER_CONSOLIDATION_REQUIRES_HOST_EDGE' "$repo/deploy/jenkins/user-consolidation-migrate.sh" "$mode" "$work"
done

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
bad=$work/v0.0.203
printf 'fixture_unknown_directive;\n' > "$bad/deploy/nginx/fixture-invalid.conf"
# Run the actual Jenkinsfile shell body, with a tripwire in place of Prisma.
# The real stack just started from these pinned images, so reuse cached pulls.
awk '/sh \x27\x27\x27#!\/usr\/bin\/env bash/ {body=""; capture=1; next}
  capture && /^\x27\x27\x27$/ {if (body ~ /prisma-migrate-deploy.sh/) print body; capture=0; next}
  capture {sub(/ pull --quiet postgres nginx certbot$/, " pull --policy missing --quiet postgres nginx certbot"); body=body $0 "\n"}' \
  "$repo/Jenkinsfile" > "$work/preflight-stage.sh"
test -s "$work/preflight-stage.sh"
migration=$repo/deploy/jenkins/prisma-migrate-deploy.sh
mv "$migration" "$work/original-migration"
printf 'touch -- "${MIGRATION_TRIPWIRE:?}"\n' > "$migration"
result=0
RELEASE_TAG=v0.0.203 RELEASE_SHA="$(<"$bad/sha")" CANDIDATE_COMPOSE="$bad/compose.yml" \
  STAGED_KEY_GENERATION="$(<"$bad/generation")" PREVIOUS_STATE="$old/state.json" \
  PREVIOUS_KEY_IDENTITY="$old/keys.json" CONTROLLER_DIR="$repo" MIGRATION_TRIPWIRE="$work/migration-called" \
  bash "$work/preflight-stage.sh" > "$work/invalid-preflight.log" 2>&1 || result=$?
mv "$work/original-migration" "$migration"
rm -- "$bad/deploy/nginx/fixture-invalid.conf"
if ((result == 0)) || ! grep -Fq 'unknown directive "fixture_unknown_directive"' "$work/invalid-preflight.log" \
  || ! grep -Fxq 'FAIL_CLOSED EDGE_NGINX_PRECHECK_FAILED' "$work/invalid-preflight.log"; then
  cat "$work/invalid-preflight.log" >&2
  echo 'Invalid candidate did not fail in the nginx parser' >&2; exit 1
fi
[[ ! -e "$work/migration-called" && $(state) == "$before" ]] || { echo 'Failed preflight reached migration or changed live state' >&2; exit 1; }
[[ -z $(find "$OSS_HUB_RUNTIME_DIR/tmp" -mindepth 1 -print -quit) ]]
printf '8 INVALID_CANDIDATE=blocked (nginx parser rejected config before migration; live config, lock and containers unchanged)\n'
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
