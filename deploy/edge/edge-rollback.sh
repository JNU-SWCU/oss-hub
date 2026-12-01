#!/usr/bin/env bash
set -euo pipefail
set +x
umask 077

script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
runtime=${OSS_HUB_RUNTIME_DIR:-/var/lib/oss-hub/runtime}
: "${OSS_HUB_ENV_FILE:?}" "${R2_STORAGE_ACCESS_KEY_ID:?}" "${R2_STORAGE_SECRET_ACCESS_KEY:?}"
fail() { printf 'FAIL_CLOSED EDGE_ROLLBACK_FAILED %s\n' "$*" >&2; exit 1; }
[[ ${OSS_HUB_JENKINS_HOST_LOCK:-} == 1 ]] || fail 'run through the Jenkins oss-hub-host lock'

mkdir -p "$runtime/locks"
exec 9>>"$runtime/locks/edge.lock"
lock_edge() { flock -w 600 9 || fail 'lock timeout'; }
lock_edge

record=${1:?edge recovery record required}
if [[ "$record" != /* ]]; then record="$runtime/protect.d/${record%.json}.json"; fi
run=${record##*/}
[[ "$run" =~ ^edge-handoff-[A-Za-z0-9]+\.json$ && "$record" == "$runtime/protect.d/$run" && -f "$record" && ! -L "$record" ]] || fail 'invalid recovery record'
[[ $(stat -c '%u:%a' "$record") == 0:600 ]] || fail 'untrusted recovery record'
bundle=$(jq -er .bundle "$record")
[[ "$bundle" == "$runtime/edge-recovery/${run%.json}" && -d "$bundle" && ! -L "$bundle" ]] || fail 'invalid recovery bundle'
active_record() {
  [[ -f "$runtime/edge-handoff-active" && ! -L "$runtime/edge-handoff-active" && $(<"$runtime/edge-handoff-active") == "$record" ]] || fail 'stale recovery record'
}
active_record
phase_file="$bundle/rollback-phase"
phase=staging
if [[ -f "$phase_file" ]]; then phase=$(<"$phase_file"); fi
case "$phase" in
  staging|transferring|host-bound|restored) ;;
  complete) fail 'already rolled back';;
  *) fail 'invalid rollback phase';;
esac
persist() {
  local next
  next=$(mktemp "$bundle/.rollback.XXXXXX") && printf '%s\n' "$2" > "$next" && mv -f -- "$next" "$bundle/$1"
}
set_phase() { persist rollback-phase "$1" && phase=$1; }
tag=$(jq -er .previous.tag "$record")
sha=$(jq -er .previous.sha "$record")
image=$(jq -er .previous.imageId "$record")
previous_compose=$(jq -er .previous.compose "$record")
previous_generation=$(jq -er .previous.generation "$record")
secrets=$(jq -er .secretsDir "$record")
overlay=$(jq -r '.previous.imageOverlay.path // empty' "$record")
export IMAGE_TAG="$tag" OSS_HUB_NGINX_CONF_DIR
OSS_HUB_NGINX_CONF_DIR=$(jq -er .previous.nginx "$record")
export SUBMISSION_FILE_S3_ACCESS_KEY_ID="$R2_STORAGE_ACCESS_KEY_ID" SUBMISSION_FILE_S3_SECRET_ACCESS_KEY="$R2_STORAGE_SECRET_ACCESS_KEY"
export GITHUB_COLLECTION_APP_PRIVATE_KEY_SOURCE="$previous_generation/collection.pem"
export GITHUB_OPERATIONS_APP_PRIVATE_KEY_SOURCE="$previous_generation/operations.pem"
probe="$script_dir/../jenkins/probe-release-state.mjs"
compose=(docker compose -p oss-hub -f "$previous_compose")
if [[ -n "$overlay" ]]; then compose+=(-f "$overlay"); fi
compose+=(--env-file "$OSS_HUB_ENV_FILE")
# shellcheck source=deploy/jenkins/backend-swap.sh
source "$script_dir/../jenkins/backend-swap.sh"

service_ids() {
  local service=$1
  shift
  docker ps --quiet --no-trunc "$@" --filter label=com.docker.compose.project=oss-hub \
    --filter "label=com.docker.compose.service=$service" --filter label=com.docker.compose.oneoff=False
}

legacy=$(jq -er .legacyNginx "$record")
candidate_compose=$(jq -er .candidateCompose "$record")
candidate_identity() {
  [[ $(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$2") == "$candidate_compose" ]] &&
    [[ ! -f "$bundle/$1.id" || $(<"$bundle/$1.id") == "$2" ]]
}
port_owner() {
  local output line address port owner='' type ports=''
  output=$(ss -H -ltnp '( sport = :80 or sport = :443 )') || return 1
  [[ -n "$output" ]] || { printf 'free\n'; return 0; }
  while read -r _ _ _ address _ line; do
    port=${address##*:}
    case "$line" in
      *'"nginx"'*) type=host;;
      *'"docker-proxy"'*) type=compose;;
      *) return 1;;
    esac
    [[ -z "$owner" || "$owner" == "$type" ]] || return 1
    owner=$type
    ports+=" $port "
  done <<< "$output"
  [[ "$ports" == *' 80 '* && "$ports" == *' 443 '* ]] || return 1
  printf '%s\n' "$owner"
}
validate_edge() {
  local ids id running nginx=''
  ids=$(service_ids nginx --all) || fail 'cannot inspect nginx inventory'
  certbot=$(service_ids certbot --all) || fail 'cannot inspect certbot inventory'
  [[ "$certbot" != *$'\n'* ]] || fail 'ambiguous edge inventory'
  owner=$(port_owner) || fail 'unknown listener on 80/443'
  new_edge=''
  restored_nginx=''
  for id in $ids; do
    if [[ -f "$bundle/compose-started" ]] && candidate_identity nginx "$id"; then
      [[ -z "$new_edge" ]] || fail 'ambiguous candidate nginx inventory'
      new_edge=$id
    elif [[ "$id" == "$legacy" ]] ||
      { [[ -e "$bundle/transfer-attempt" || "$phase" == host-bound || "$phase" == restored ]] &&
        [[ $(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$id") == "$previous_compose${overlay:+,$overlay}" ]]; }; then
      [[ -z "$nginx" ]] || fail 'ambiguous legacy nginx inventory'
      nginx=$id
    else
      fail 'unexpected nginx identity'
    fi
  done
  restored_nginx=$nginx
  [[ -z "$certbot" ]] || { [[ -f "$bundle/compose-started" ]] && candidate_identity certbot "$certbot"; } || fail 'unexpected certbot identity'
  if [[ "$phase" == restored && ( "$owner" == compose || -z "$nginx" ) ]]; then
    fail 'restored listener inventory changed'
  fi
  case "$owner" in
    free)
      if [[ -n "$new_edge" ]]; then
        running=$(service_ids nginx) || fail 'cannot inspect running nginx inventory'
        [[ $'\n'"$running"$'\n' != *$'\n'"$new_edge"$'\n'* ]] || fail 'candidate nginx is running without its public listeners'
      fi;;
    host) systemctl is-active --quiet nginx || fail 'unknown host nginx listener';;
    compose)
      [[ -n "$new_edge" && $(service_ids nginx) == "$new_edge" ]] || fail 'compose listener is not the recorded edge'
      docker inspect -f '{{json .NetworkSettings.Ports}}' "$new_edge" | jq -e '
        any(."80/tcp"[]?; .HostPort == "80") and any(."443/tcp"[]?; .HostPort == "443")
      ' >/dev/null || fail 'recorded edge does not publish 80/443'
      if systemctl is-active --quiet nginx; then fail 'host nginx is also active'; fi;;
  esac
  if [[ ! -f "$bundle/T0" && ( "$nginx" != "$legacy" || "$owner" == compose ) ]]; then fail 'pre-transfer inventory changed'; fi
}
validate_edge

restore_file() {
  local source=$1 destination=$2 next
  if [[ -e "$destination" ]]; then cmp -s "$source" "$destination" || fail "protected file changed: $destination"; return; fi
  next=$(mktemp "${destination%/*}/.edge-restore.XXXXXX")
  cp -p -- "$source" "$next"
  mv -f -- "$next" "$destination"
}

# Fence the pipeline before any mutation and validate the protected inputs.
next=$(mktemp "$runtime/.deploy-hold.XXXXXX")
printf '%s\n' "$record" > "$next"
mv -f -- "$next" "$runtime/deploy-hold"
start_host() {
  timeout 12 systemctl enable --now nginx && [[ $(port_owner) == host ]]
}
restore_nginx_files() {
  local source=$1 path next
  mkdir -p -- "$OSS_HUB_NGINX_CONF_DIR" || return 1
  for path in "$OSS_HUB_NGINX_CONF_DIR/"*.conf; do
    [[ -e "$path" ]] || continue
    [[ -e "$source/${path##*/}" ]] || rm -f -- "$path" || return 1
  done
  for path in "$source/"*.conf; do
    next=$(mktemp "$OSS_HUB_NGINX_CONF_DIR/.edge-restore.XXXXXX") || return 1
    install -m 644 -- "$path" "$next" && mv -f -- "$next" "$OSS_HUB_NGINX_CONF_DIR/${path##*/}" || return 1
  done
}
fallback_to_compose() {
  local ids id config
  trap - EXIT
  trap '' TERM INT
  printf 'EDGE_ROLLBACK_FALLBACK reason=%s\n' "$1" >&2
  # Compose can fail after creating the provisional container. Inspect inventory
  # even when create did not return it to the caller successfully.
  ids=$(service_ids nginx --all) || fail 'cannot inspect provisional legacy nginx'
  for id in $ids; do
    [[ "$id" != "$fallback_edge" ]] || continue
    config=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$id") || fail 'cannot inspect provisional legacy nginx labels'
    [[ "$config" == "$previous_compose${overlay:+,$overlay}" ]] || fail 'unexpected provisional nginx identity'
    timeout 10 docker rm -f "$id" || fail 'cannot remove provisional legacy nginx'
  done
  timeout 10 systemctl disable --now nginx || fail 'cannot stop host nginx for fallback'
  restore_nginx_files "$attempt/nginx" || fail 'cannot restore candidate nginx configuration'
  switch_generation "$(<"$attempt/generation")" || fail 'cannot restore candidate key generation'
  wait_ports_free && timeout 10 docker start "$fallback_edge" && [[ $(port_owner) == compose ]] || fail 'cannot restore recorded compose edge'
  if [[ -f "$bundle/staged-backend" ]]; then
    [[ $(<"$bundle/staged-backend") == "$backend" ]] || fail 'candidate rebound but staged predecessor identity changed'
    timeout 15 docker rm -f "$backend" || fail 'candidate rebound but could not remove staged predecessor'
    rm -f -- "$bundle/staged-backend" || fail 'candidate rebound but could not clear staged predecessor receipt'
  fi
  set_phase staging || fail 'candidate rebound but rollback phase could not be reset'
  wait_serving "${OSS_HUB_EDGE_CERTIFICATE:-$edge/letsencrypt/live/origin.jnu-oss-hub.com/fullchain.pem}" || fail 'candidate authenticated TLS health did not stabilize; deploy-hold remains'
  fail 'listener transfer failed; compose edge restored'
}
transfer_failed() {
  trap '' TERM INT
  if [[ -n ${fallback_edge:-} ]]; then fallback_to_compose 'could not bind host nginx'; fi
  if start_host; then fail 'listener transfer failed; host nginx restored on retry'; fi
  fail 'listener transfer failed; neither listener could be restored'
}
wait_ports_free() {
  local deadline=$((SECONDS + 5)) actual
  while ((SECONDS < deadline)); do
    actual=$(port_owner) || return 1
    [[ "$actual" != free ]] || return 0
    sleep 1
  done
  return 1
}
arm_fallback() {
  trap 'fallback_to_compose "rollback exited before authenticated serving was proven"' EXIT
  trap 'exit 1' TERM INT
}
restore_listener() {
  local actual
  actual=$(port_owner) || fail 'unknown listener before transfer'
  [[ "$actual" == "$owner" ]] || fail 'listener changed before transfer'
  if [[ "$phase" == staging || ! -f "$bundle/rollback-transfer-start" ]]; then
    if [[ ! -f "$bundle/T2" ]]; then persist rollback-transfer-start "$(date +%s)" || return 1; fi
  fi
  set_phase transferring || return 1
  if [[ "$owner" == compose ]]; then arm_fallback; fi
  trap transfer_failed TERM INT
  if { [[ "$owner" != compose ]] || timeout 10 docker stop -t 2 "$new_edge"; } && wait_ports_free && start_host; then
    trap - TERM INT
    return 0
  fi
  transfer_failed
}

# A stopped candidate created by the initial handoff is not a rollback checkpoint.
if [[ "$owner" == free && "$phase" != restored ]] && { [[ -z "$new_edge" ]] || [[ ! -e "$bundle/transfer-attempt" ]]; }; then
  restore_listener
  set_phase host-bound
fi
if [[ "$owner" != compose && -z "$new_edge" && "$phase" != restored ]]; then set_phase host-bound; fi
flock -u 9

node "$probe" "$tag" "$sha" --verify-keys "$bundle/keys.json" "$previous_generation"
node "$probe" "$tag" "$sha" --verify-image "$image"
network=$(jq -er .appNetworkId "$record")
[[ $(docker network inspect -f '{{.Id}}' oss-hub_default) == "$network" ]] || fail 'app network identity changed'
expected_compose_hash=$(jq -er .previous.composeHash "$record")
actual_compose_hash=$(sha256sum "$bundle/compose.yml")
[[ ${actual_compose_hash%% *} == "$expected_compose_hash" ]] || fail 'protected compose bytes changed'
mkdir -p -- "${previous_compose%/*}/deploy/nginx"
restore_file "$bundle/compose.yml" "$previous_compose"
for path in "$bundle/release-nginx/"*.conf; do
  restore_file "$path" "${previous_compose%/*}/deploy/nginx/${path##*/}"
done
if [[ -n "$overlay" ]]; then
  restore_file "$bundle/image-overlay.json" "$overlay"
  actual_overlay_hash=$(sha256sum "$overlay")
  [[ ${actual_overlay_hash%% *} == "$(jq -er .previous.imageOverlay.hash "$record")" ]] || fail 'protected overlay bytes changed'
fi

ids=$(service_ids backend --all)
backend=''
stopped_predecessor=''
count=0
for id in $ids; do
  count=$((count + 1))
  state=$(docker inspect -f '{{.Image}} {{.State.Running}}' "$id")
  case "$state" in
    "$image true"|"$image false")
      [[ -z "$backend" && -z "$stopped_predecessor" ]] || fail 'ambiguous predecessor backend inventory'
      if [[ "$state" == "$image true" ]]; then backend=$id; else stopped_predecessor=$id; fi;;
  esac
done
if [[ -n "$stopped_predecessor" ]]; then
  timeout 30 docker start "$stopped_predecessor"
  backend=$stopped_predecessor
fi
if [[ -z "$backend" ]]; then
  timeout 30 "${compose[@]}" up -d --no-build --no-deps --no-recreate --scale "backend=$((count + 1))" backend
  ids=$(service_ids backend)
  for id in $ids; do
    state=$(docker inspect -f '{{.Image}} {{.State.Running}}' "$id")
    if [[ "$state" == "$image true" ]]; then
      [[ -z "$backend" ]] || fail 'ambiguous predecessor backend inventory'
      backend=$id
    fi
  done
  [[ -n "$backend" ]] && persist staged-backend "$backend"
fi
[[ -n "$backend" && "$backend" != *$'\n'* ]] || fail 'invalid recovered backend inventory'
deadline=$((SECONDS + 150))
while [[ "$phase" != restored ]]; do
  case "$(docker inspect -f '{{.State.Health.Status}}' "$backend")" in
    healthy) break;;
    unhealthy) fail 'predecessor backend did not become healthy';;
    starting) ;;
    *) fail 'predecessor backend has no health status';;
  esac
  ((SECONDS < deadline)) || fail 'predecessor backend did not become healthy'
  sleep 1
done
for role in collection operations; do
  expected_key=$(jq -er --arg role "$role" '.hashes[$role]' "$bundle/keys.json")
  mounted_key=$(docker exec "$backend" node -e 'const fs=require("node:fs"),c=require("node:crypto");process.stdout.write(c.createHash("sha256").update(fs.readFileSync(process.argv[1])).digest("hex"))' "/run/secrets/github_${role}_app_private_key")
  [[ "$mounted_key" == "$expected_key" ]] || fail "recovery mounted $role key mismatch"
done

lock_edge
active_record
validate_edge
wait_serving() {
  local deadline=$((SECONDS + 30))
  until OSS_HUB_EDGE_CERTIFICATE=$1 \
      bash "$script_dir/edge-handoff.sh" --health 3; do
    ((SECONDS < deadline)) || return 1
    sleep 1
  done
}
check_restored_serving() {
  wait_serving "${OSS_HUB_HOST_CERTIFICATE:-/etc/letsencrypt/live/origin.jnu-oss-hub.com/fullchain.pem}"
}
switch_generation() {
  local target=$1 next
  if [[ $(readlink "$secrets/current") == "$target" ]]; then return 0; fi
  next=$(mktemp -d "$secrets/.edge-switch.XXXXXX") || return 1
  ln -s -- "$target" "$next/current" && mv -Tf -- "$next/current" "$secrets/current" && rmdir -- "$next"
}
edge=${OSS_HUB_EDGE_DIR:-/var/lib/oss-hub/edge}
if [[ -n "$new_edge" ]] && { [[ "$owner" == compose ]] || [[ -e "$bundle/transfer-attempt" ]]; }; then
  fallback_edge=$new_edge
  if [[ "$owner" == compose ]]; then
    attempt=$(mktemp -d "$bundle/attempt.XXXXXXXX")
    mkdir -- "$attempt/nginx"
    cp -R -- "$OSS_HUB_NGINX_CONF_DIR/." "$attempt/nginx/"
    readlink "$secrets/current" > "$attempt/generation"
    prior_attempt=''
    if [[ -f "$bundle/transfer-attempt" ]]; then prior_attempt=$(<"$bundle/transfer-attempt"); fi
    persist transfer-attempt "${attempt##*/}"
    if [[ "$prior_attempt" =~ ^attempt\.[A-Za-z0-9]+$ ]]; then rm -rf -- "${bundle:?}/${prior_attempt:?}"; fi
    set_phase staging
  else
    attempt_id=$(<"$bundle/transfer-attempt")
    [[ "$attempt_id" =~ ^attempt\.[A-Za-z0-9]+$ ]] || fail 'invalid transfer attempt'
    attempt="$bundle/$attempt_id"
    [[ -d "$attempt/nginx" && -s "$attempt/generation" ]] || fail 'missing transfer attempt snapshot'
  fi
  if [[ "$phase" != restored ]]; then
    # A fresh Compose transfer arms fallback only after the final ownership read.
    if [[ "$owner" != compose ]]; then arm_fallback; fi
  elif [[ "$owner" == free ]]; then
    fallback_to_compose 'resumed legacy public listeners are free'
  elif ! check_restored_serving; then
    fallback_to_compose 'resumed legacy authenticated TLS health deteriorated'
  fi
fi
if [[ "$phase" == restored && -n "$new_edge" && -z ${fallback_edge:-} ]]; then
  fail 'missing transfer attempt for retained candidate'
fi
if [[ $(docker inspect -f '{{.State.Health.Status}}' "$backend") != healthy ]]; then
  if [[ "$phase" == restored && -n "$new_edge" ]]; then fallback_to_compose 'resumed predecessor lost readiness'; fi
  fail 'predecessor lost readiness before transfer'
fi
if [[ "$owner" != host ]]; then
  if [[ "$phase" == restored ]]; then
    start_host || fail 'could not restart restored host nginx'
  else
    restore_listener
  fi
fi
if [[ -n ${fallback_edge:-} && "$phase" != restored ]]; then trap 'exit 1' TERM INT; fi
if [[ "$phase" != restored ]]; then
  set_phase host-bound
  restore_nginx_files "$bundle/nginx"
  if [[ -f "$bundle/nginx/upstream.conf" ]]; then write_upstream "$backend"; fi
  if [[ -n "$new_edge" ]]; then
    if [[ -z "$restored_nginx" ]]; then
      # Create a second nginx without starting or replacing the candidate.
      # Preserve both backend replicas while Compose walks nginx dependencies.
      ids=$(service_ids backend --all)
      [[ -n "$ids" ]] || fail 'backend inventory disappeared before legacy nginx creation'
      mapfile -t backend_ids <<< "$ids"
      timeout 30 "${compose[@]}" create --no-build --no-recreate --scale "backend=${#backend_ids[@]}" --scale nginx=2 nginx
      validate_edge
    fi
    [[ -n "$restored_nginx" ]] || fail 'missing provisional legacy nginx'
    timeout 30 docker start "$restored_nginx"
  elif [[ -z $(service_ids nginx) ]]; then
    timeout 30 "${compose[@]}" up -d --no-build --no-deps nginx
  fi
  check_restored_serving || fail 'restored TLS health did not stabilize'
  if [[ -n "$new_edge" && -z ${fallback_edge:-} ]]; then
    docker rm -f "$new_edge"
    new_edge=''
  fi
  if [[ ! -f "$bundle/T2" ]]; then persist T2 "$(date +%s)"; fi
  set_phase restored
  trap - EXIT TERM INT
fi
switch_generation "$previous_generation"
if [[ -n "$new_edge" ]]; then docker rm -f "$new_edge"; fi
flock -u 9
if [[ -n "$certbot" ]]; then docker rm -f "$certbot"; fi
if [[ -f "$bundle/compose-started" ]]; then
  edge_network=$(docker network ls --filter name='^oss-hub-edge$' --format '{{.Name}}')
  if [[ "$edge_network" == oss-hub-edge ]]; then docker network rm oss-hub-edge; fi
fi
ids=$(service_ids backend --all)
for id in $ids; do
  if [[ "$id" != "$backend" ]]; then retire_backend "$id"; fi
done
worker_image=$(jq -er .workerImage "$record")
if [[ -n "$worker_image" ]]; then
  worker_tag=$(jq -er .workerTag "$record")
  [[ $(docker image inspect -f '{{.Id}}' "$worker_tag") == "$worker_image" ]] || fail 'protected mail-worker pin changed'
  timeout 100 "${compose[@]}" up -d --no-build --no-deps --wait --wait-timeout 90 mail-worker
else
  ids=$(service_ids mail-worker --all)
  for id in $ids; do docker rm -f "$id"; done
fi

jq -e .previous "$record" > "$bundle/previous-state.json"
node "$probe" "$tag" "$sha" --verify "$bundle/previous-state.json" "$secrets" >/dev/null
[[ $(docker network inspect -f '{{.Id}}' oss-hub_default) == "$network" ]] || fail 'app network identity changed during rollback'
check_restored_serving || fail 'restored TLS health deteriorated before completion'
set_phase complete
if [[ -f "$bundle/rollback-transfer-start" ]]; then
  printf 'EDGE_ROLLBACK_T2=%s gap_seconds=%s\n' "$(<"$bundle/T2")" "$(( $(<"$bundle/T2") - $(<"$bundle/rollback-transfer-start") ))"
fi
printf 'EDGE_ROLLBACK=ok record=%s; verify the restored webhook queue/build ID before lifting deploy-hold\n' "$record"
