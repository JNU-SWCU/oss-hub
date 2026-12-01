#!/usr/bin/env bash
set -euo pipefail
set +x

script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
runtime=${OSS_HUB_RUNTIME_DIR:-/var/lib/oss-hub/runtime}
edge=${OSS_HUB_EDGE_DIR:-/var/lib/oss-hub/edge}
domain=origin.jnu-oss-hub.com
certificate=${OSS_HUB_EDGE_CERTIFICATE:-$edge/letsencrypt/live/$domain/fullchain.pem}
auth="$edge/origin-health.curl"

fail() { printf 'FAIL_CLOSED %s\n' "$*" >&2; exit 1; }

service_ids() {
  docker ps --quiet --no-trunc "$@" --filter label=com.docker.compose.project=oss-hub \
    --filter label="com.docker.compose.service=$service" --filter label=com.docker.compose.oneoff=False
}

compose_args() {
  compose=(docker compose -p oss-hub -f "${CANDIDATE_COMPOSE:?}" --env-file "${OSS_HUB_ENV_FILE:?}")
}

ports_free() {
  local listeners
  listeners=$(ss -H -ltn '( sport = :80 or sport = :443 )') || return 2
  [[ -z "$listeners" ]]
}

check_assets() {
  local file
  for file in "$auth" "$edge/oss-hub-origin.htpasswd" "$certificate" \
    "$edge/letsencrypt/live/$domain/privkey.pem" "$edge/bin/edge-reload"; do
    [[ -s "$file" && $(stat -Lc %u "$file") == 0 ]] || fail "missing or non-root edge asset: $file"
    (( (8#$(stat -Lc %a "$file") & 8#022) == 0 )) || fail "edge asset is writable by others: $file"
  done
  [[ $(stat -Lc %a "$auth") == 600 && -x "$edge/bin/edge-reload" && -d "$edge/www" ]] || fail 'invalid edge asset permissions'
  (( (8#$(stat -Lc %a "$edge/oss-hub-origin.htpasswd") & 8#004) != 0 )) || fail 'htpasswd must be readable by nginx workers'
  (( (8#$(stat -Lc %a "$edge/letsencrypt/live/$domain/privkey.pem") & 8#077) == 0 )) || fail 'publicly readable private key'
}

migration_guard() {
  local previous=$1 changed approval=${2:-}
  changed=$(git -C "$RELEASE_SOURCE" diff --name-only "$previous..$RELEASE_SHA" -- apps/backend/prisma/migrations) || fail 'cannot inspect edge migration diff'
  [[ -z "$changed" ]] && return 0
  [[ -f "$approval" && ! -L "$approval" && $(stat -c '%u:%a' "$approval") == 0:600 ]] || fail 'EDGE_MIGRATION_REVIEW_REQUIRED'
  jq -e --arg previous "$previous" --arg candidate "$RELEASE_SHA" \
    '.previousSha == $previous and .candidateSha == $candidate and .additiveMigrationsReviewed == true' "$approval" >/dev/null || fail 'EDGE_MIGRATION_REVIEW_REQUIRED'
}

preflight() {
  local previous=$1 token="$runtime/edge-handoff.approved" match=true id actual expected output mode=normal run
  local service legacy_nginx=false
  compose_args
  for service in nginx certbot; do
    output=$("${compose[@]}" config --hash "$service") || fail 'unable to compute edge definition hash'
    expected=${output#"$service "}
    [[ "$expected" =~ ^[a-f0-9]{64}$ ]] || fail "invalid $service definition hash"
    id=$(service_ids --all) || fail "cannot inspect $service inventory"
    if [[ -z "$id" && "$service" == certbot ]]; then match=false; continue; fi
    [[ -n "$id" && "$id" != *$'\n'* ]] || fail "invalid $service inventory"
    if [[ "$service" == nginx ]]; then
      actual=$(docker inspect -f '{{if .State.Running}}{{index .Config.Labels "com.docker.compose.config-hash"}}{{end}}' "$id")
    else
      actual=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.config-hash"}}' "$id")
    fi
    if [[ "$actual" != "$expected" ]]; then
      match=false
      [[ "$service" == nginx ]] || fail 'EDGE_DEFINITION_CHANGE_UNAPPROVED certbot already exists'
      if [[ $(docker inspect -f '{{json .HostConfig.PortBindings}}' "$id") == '{"80/tcp":[{"HostIp":"127.0.0.1","HostPort":"8081"}]}' && -n "$actual" ]]; then
        legacy_nginx=true
      fi
    elif [[ "$service" == certbot && "$match" == false ]]; then
      fail 'EDGE_DEFINITION_CHANGE_UNAPPROVED existing edge'
    fi
  done
  if ! "$match"; then
    "$legacy_nginx" || fail 'EDGE_DEFINITION_CHANGE_UNAPPROVED not a legacy edge'
    [[ -f "$token" && ! -L "$token" && $(stat -c '%u:%a' "$token") == 0:600 ]] || fail 'EDGE_DEFINITION_CHANGE_UNAPPROVED'
    jq -e --arg previous "$previous" --arg candidate "$RELEASE_SHA" \
      '.previousSha == $previous and .candidateSha == $candidate' "$token" >/dev/null || fail 'EDGE_DEFINITION_CHANGE_UNAPPROVED'
    mode=handoff
    systemctl is-active --quiet oss-hub-jenkins-bridge.socket || fail 'Jenkins bridge socket is not active'
    [[ "$(bash "$script_dir/../jenkins/user-consolidation-migrate.sh" --detect)" == ordinary ]] || fail 'USER_CONSOLIDATION_REQUIRES_HOST_EDGE'
    bash "$script_dir/../jenkins/user-consolidation-migrate.sh" --guard
    local unit=oss-hub-user-consolidation-watchdog.service key
    if systemctl is-active --quiet oss-hub-user-consolidation-driver.service; then fail 'D5 driver active'; fi
    systemctl is-enabled "$unit" >&2 || :
    systemctl is-active "$unit" >&2 || :
    for key in User Type KillMode; do systemctl show "$unit" -p "$key" >&2; done
    migration_guard "$previous" "$token"
    node "$script_dir/check-edge-subnet.mjs" >&2
  else
    for run in "$runtime"/protect.d/edge-handoff-*.json; do
      [[ -f "$run" ]] || continue
      migration_guard "$(jq -er '.previous.sha' "$run")" "$runtime/edge-additive-migrations.approved"
    done
  fi
  check_assets
  printf 'EDGE_NGINX_BIND=%s mode=%s\n' "${OSS_HUB_NGINX_CONF_DIR:?}" "$mode" >&2
  local image status=0
  preflight_scratch=$(mktemp -d)
  trap 'rm -rf -- "$preflight_scratch"' EXIT
  cp -- "${CANDIDATE_COMPOSE%/*}/deploy/nginx/"*.conf "$preflight_scratch/"
  image=$("${compose[@]}" config --format json | jq -er .services.nginx.image)
  docker run --rm --network none --add-host backend:127.0.0.1 --add-host host.docker.internal:127.0.0.1 \
    -v "$preflight_scratch:/etc/nginx/conf.d:ro" -v "$edge/letsencrypt:/etc/letsencrypt:ro" \
    -v "$edge/oss-hub-origin.htpasswd:/etc/nginx/oss-hub-origin.htpasswd:ro" "$image" nginx -t >&2 || status=$?
  if ((status != 0)); then
    printf 'FAIL_CLOSED EDGE_NGINX_PRECHECK_FAILED\n' >&2
    return "$status"
  fi
  rm -rf -- "$preflight_scratch"
  trap - EXIT
  printf '%s\n' "$mode"
}

protect() {
  local snapshot=$1 worker=$2 directory record previous_image worker_image='' worker_tag='' network next legacy
  local service=nginx
  legacy=$(service_ids)
  [[ -n "$legacy" && "$legacy" != *$'\n'* ]] || fail 'invalid legacy nginx inventory'
  umask 077
  mkdir -p "$runtime/edge-recovery" "$runtime/protect.d"
  directory=$(mktemp -d "$runtime/edge-recovery/edge-handoff-XXXXXXXX")
  record="$runtime/protect.d/${directory##*/}.json"
  cp -R -- "$snapshot/." "$directory/"
  cp -- "$PREVIOUS_KEY_IDENTITY" "$directory/keys.json"
  previous_image=$(jq -er .imageId "$PREVIOUS_STATE")
  if [[ -n "$worker" ]]; then
    worker_image=$(docker inspect -f '{{.Image}}' "$worker")
    worker_tag=$(docker inspect -f '{{.Config.Image}}' "$worker")
  fi
  network=$(docker network inspect -f '{{.Id}}' oss-hub_default)
  jq -en --slurpfile previous "$PREVIOUS_STATE" --arg backend "$previous_image" \
    --arg worker "$worker_image" --arg workerTag "$worker_tag" --arg network "$network" --arg dir "$directory" \
    --arg candidate "$RELEASE_SHA" --arg secrets "$SECRETS_DIR" --arg legacy "$legacy" --arg compose "$CANDIDATE_COMPOSE" \
    '{previous:$previous[0], images: ([$backend, ("oss-hub-backend:" + $previous[0].tag), $worker, $workerTag] | map(select(length>0)) | unique), workerImage:$worker, workerTag:$workerTag, appNetworkId:$network, bundle:$dir, candidateSha:$candidate, candidateCompose:$compose, legacyNginx:$legacy, secretsDir:$secrets}' > "$directory/record.tmp"
  mv -- "$directory/record.tmp" "$record"
  next=$(mktemp "$runtime/.edge-handoff-active.XXXXXX")
  printf '%s\n' "$record" > "$next"
  mv -f -- "$next" "$runtime/edge-handoff-active"
  printf '%s\n' "$record"
}

serving_certificate() {
  timeout 4 openssl s_client -connect 127.0.0.1:443 -servername "$domain" -verify_hostname "$domain" -verify_return_error </dev/null 2>/dev/null \
    | openssl x509 "$@"
}

check_serving_certificate() {
  local served expected
  expected=$(openssl x509 -in "$certificate" -noout -fingerprint -sha256) || return 1
  served=$(serving_certificate -noout -fingerprint -sha256) || return 1
  [[ "$expected" == "$served" ]] || return 1
  if ! openssl x509 -in "$certificate" -checkend 1209600 -noout >/dev/null; then
    printf 'CERT_EXPIRY_WARNING origin certificate expires within 14 days\n' >&2
  fi
}

health() {
  local samples=${1:-3} index status webhook_response
  local base=(curl -q --noproxy '*' --max-time 3 --silent --show-error --resolve "$domain:443:127.0.0.1")
  check_serving_certificate || return 1
  status=$("${base[@]}" -o /dev/null -w '%{http_code}' "https://$domain/api/v1/health") || return 1
  [[ "$status" == 401 ]] || return 1
  for ((index=0; index<samples; index++)); do
    status=$("${base[@]}" --config "$auth" -o /dev/null -w '%{http_code}' -H 'X-Vercel-Forwarded-For: 192.0.2.1' "https://$domain/api/v1/health") || return 1
    [[ "$status" == 200 ]] || return 1
    if ((index+1 < samples)); then sleep 1.5; fi
  done
  if [[ ${2:-} == webhook ]]; then
    webhook_response=$("${base[@]}" -X POST -w '\n%{http_code}' "https://$domain/hooks/jenkins?token=invalid-edge-health-token") || return 1
    [[ ${webhook_response##*$'\n'} == 404 ]] && jq -se '
      . == [{jobs: null, message: "Did not find any jobs with GenericTrigger configured!\nA token was supplied.\n"}]
    ' >/dev/null 2>&1 <<< "${webhook_response%$'\n'*}" || return 1
  fi
}

transfer() {
  local record=$1 status bundle id service
  python3 -c 'import os,sys; sys.exit(not os.path.samestat(os.fstat(9), os.stat(sys.argv[1])))' "$runtime/locks/edge.lock" || fail 'activation lock not inherited'
  flock -xn 9 || fail 'activation lock not inherited'
  [[ "$record" == "$runtime"/protect.d/edge-handoff-*.json && -f "$record" && ! -L "$record" ]] || fail 'invalid handoff record'
  [[ -f "$runtime/edge-handoff-active" && $(<"$runtime/edge-handoff-active") == "$record" ]] || fail 'stale handoff record'
  bundle=$(jq -er .bundle "$record")
  jq -e --arg previous "$(jq -er .previous.sha "$record")" --arg candidate "$(jq -er .candidateSha "$record")" \
    '.previousSha == $previous and .candidateSha == $candidate' "$runtime/edge-handoff.approved" >/dev/null || fail 'EDGE_DEFINITION_CHANGE_UNAPPROVED'
  compose_args
  date +%s > "$bundle/T0"
  printf 'EDGE_HANDOFF_T0=%s\n' "$(<"$bundle/T0")"
  systemctl stop nginx
  until ports_free; do
    status=$?
    [[ "$status" == 1 ]] || fail 'cannot inspect edge ports'
    sleep 1
  done
  touch "$bundle/compose-started"
  "${compose[@]}" up -d --no-build --no-deps --force-recreate nginx certbot
  for service in nginx certbot; do
    id=$(service_ids --all)
    [[ -n "$id" && "$id" != *$'\n'* ]] || fail "invalid post-transfer $service inventory"
    printf '%s\n' "$id" > "$bundle/$service.id.tmp"
    mv -f -- "$bundle/$service.id.tmp" "$bundle/$service.id"
  done
  until health 3 webhook; do sleep 1; done
  systemctl disable nginx
  date +%s > "$bundle/T1"
  printf 'EDGE_HANDOFF_T1=%s gap_seconds=%s\n' "$(<"$bundle/T1")" "$(( $(<"$bundle/T1") - $(<"$bundle/T0") ))"
}

case ${1:-} in
  --preflight) preflight "${2:?previous SHA required}" ;;
  --protect) protect "${2:?activation snapshot required}" "${3:-}" ;;
  --run)
    record=${2:?recovery record required}
    if timeout --kill-after=1 90 bash "$0" --transfer "$record"; then
      rm -f -- "$runtime/edge-handoff.approved"
      printf 'EDGE_HANDOFF=ok record=%s\n' "$record"
    else
      fail 'EDGE_HANDOFF_FAILED';
    fi ;;
  --transfer) transfer "${2:?recovery record required}" ;;
  --health) health "${2:-3}" "${3:-}" ;;
  --certificate) check_serving_certificate || fail 'invalid or mismatched serving certificate' ;;
  *) fail 'edge-handoff: invalid mode' ;;
esac
