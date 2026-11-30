#!/usr/bin/env bash
set -euo pipefail
set +x
: "${CANDIDATE_COMPOSE:?}" "${PREVIOUS_STATE:?}" "${PREVIOUS_KEY_IDENTITY:?}" "${STAGED_KEY_GENERATION:?}" "${SECRETS_DIR:?}" "${OSS_HUB_ENV_FILE:?}" "${RELEASE_TAG:?}" "${RELEASE_SHA:?}" "${RELEASE_SOURCE:?}"
controller_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
previous_compose="$(jq -er .compose "$PREVIOUS_STATE")"
previous_generation="$(jq -er .generation "$PREVIOUS_STATE")"
previous_tag="$(jq -er .tag "$PREVIOUS_STATE")"
previous_sha="$(jq -er .sha "$PREVIOUS_STATE")"
previous_id="$(jq -er .imageId "$PREVIOUS_STATE")"
previous_overlay="$(jq -r '.imageOverlay.path // empty' "$PREVIOUS_STATE")"
previous_overlay_hash="$(jq -r '.imageOverlay.hash // empty' "$PREVIOUS_STATE")"
previous_nginx="$(jq -er .nginx "$PREVIOUS_STATE")"
export OSS_HUB_NGINX_CONF_DIR="${OSS_HUB_NGINX_CONF_DIR:-/var/lib/oss-hub/runtime/nginx}"
export SUBMISSION_FILE_S3_ACCESS_KEY_ID="${R2_STORAGE_ACCESS_KEY_ID:?}"
export SUBMISSION_FILE_S3_SECRET_ACCESS_KEY="${R2_STORAGE_SECRET_ACCESS_KEY:?}"
export GITHUB_COLLECTION_APP_PRIVATE_KEY_SOURCE="$SECRETS_DIR/current/collection.pem"
export GITHUB_OPERATIONS_APP_PRIVATE_KEY_SOURCE="$SECRETS_DIR/current/operations.pem"
compose=(docker compose -p oss-hub -f "$CANDIDATE_COMPOSE" --env-file "$OSS_HUB_ENV_FILE")
export IMAGE_TAG="$RELEASE_TAG"
source "$controller_dir/deploy/jenkins/mail-cutover.sh"
source "$controller_dir/deploy/jenkins/backend-swap.sh"
jobs_release=false
mail_cutover=false
if [[ -f "$RELEASE_SOURCE/apps/backend/prisma/migrations/20261123000000_mail_job_cutover/migration.sql" ]]; then jobs_release=true; fi
if "$jobs_release"; then
  case "$(mail_sql -c 'SELECT mode FROM "MailControl" WHERE id=1')" in
    JOBS) ;;
    LEGACY|PAUSED) mail_cutover=true;;
    *) echo 'FAIL_CLOSED unknown mail control mode' >&2; exit 1;;
  esac
fi

verify_keys() {
  local role host_digest mounted_digest expected_digest
  local backend=$1 identity=${2:-}
  for role in collection operations; do
    host_digest="$(sha256sum "$SECRETS_DIR/current/$role.pem")" || return $?
    host_digest="${host_digest%% *}"
    expected_digest="$host_digest"
    if [[ -n "$identity" ]]; then
      expected_digest="$(jq -er --arg role "$role" '.hashes[$role]' "$identity")" || return $?
      [[ "$host_digest" == "$expected_digest" ]] || { echo 'FAIL_CLOSED previous key bytes changed' >&2; return 1; }
    fi
    mounted_digest="$(docker exec "$backend" node -e 'const fs=require("node:fs"),c=require("node:crypto");process.stdout.write(c.createHash("sha256").update(fs.readFileSync(process.argv[1])).digest("hex"))' "/run/secrets/github_${role}_app_private_key")" || return $?
    [[ "$expected_digest" == "$mounted_digest" ]] || { echo 'FAIL_CLOSED mounted key mismatch' >&2; return 1; }
  done
}
switch_keys() {
  local target=$1 next
  next="$(mktemp -d "$SECRETS_DIR/.switch.XXXXXX")" || return $?
  ln -s "$target" "$next/current" || return $?
  mv -Tf "$next/current" "$SECRETS_DIR/current" || return $?
  rmdir "$next" || return $?
  [[ "$(readlink -f "$SECRETS_DIR/current")" == "$target" ]]
}
check_serving() {
  verify_keys "$1" "${2:-}" || return $?
  local public_origin
  public_origin="$(docker exec "$1" printenv FRONTEND_URL)" || return $?
  PUBLIC_ORIGIN="${public_origin%/}" bash "$controller_dir/deploy/jenkins/smoke-release.sh" || return $?
}
service_ids() {
  local service=$1
  shift
  docker ps --quiet --no-trunc "$@" --filter label=com.docker.compose.project=oss-hub --filter "label=com.docker.compose.service=$service" --filter label=com.docker.compose.oneoff=False
}
install_nginx() {
  local source=$1 file name next
  mkdir -p "$OSS_HUB_NGINX_CONF_DIR" || return $?
  for file in "$source"/*.conf; do
    [[ -f "$file" ]] || return 1
    name=${file##*/}
    [[ "$name" != upstream.conf ]] || continue
    next="$(mktemp "$OSS_HUB_NGINX_CONF_DIR/.${name}.XXXXXX")" || return $?
    if ! install -m 644 "$file" "$next" || ! mv -f -- "$next" "$OSS_HUB_NGINX_CONF_DIR/$name"; then
      rm -f -- "$next"
      return 1
    fi
  done
  for file in "$OSS_HUB_NGINX_CONF_DIR"/*.conf; do
    [[ "${file##*/}" != upstream.conf ]] || continue
    [[ -f "$source/${file##*/}" ]] || rm -f -- "$file" || return $?
  done
}
scale_backend() {
  local serving=$1 ids id candidate=
  "${compose[@]}" up -d --no-build --no-deps --no-recreate --scale backend=2 backend >&2 || return $?
  ids="$(service_ids backend)" || return $?
  for id in $ids; do
    if [[ "$id" == "$serving" ]]; then continue; fi
    [[ -z "$candidate" ]] || return 1
    candidate=$id
  done
  [[ -n "$candidate" ]] || return 1
  printf '%s\n' "$candidate"
}

point_nginx() {
  local backend=$1 expected remaining
  mkdir -p "$OSS_HUB_NGINX_CONF_DIR" || return $?
  write_upstream "$backend" || return $?
  install_nginx "${CANDIDATE_COMPOSE%/*}/deploy/nginx" || return $?
  if [[ "$previous_nginx" != "$OSS_HUB_NGINX_CONF_DIR" ]] && ! "$nginx_migrated"; then
    nginx_migration_started=true
    migration_start=$SECONDS
    timeout 20 "${compose[@]}" up -d --no-build --force-recreate --no-deps nginx || return $?
    nginx_id="$(service_ids nginx)" || return $?
    expected="$(upstream_address "$backend")" || return $?
    docker exec "$nginx_id" nginx -t || return $?
    remaining=$((20 - SECONDS + migration_start))
    wait_nginx_health "$expected" "$remaining" || return $?
    nginx_migrated=true
    printf 'NGINX_MOUNT_MIGRATION gap_seconds=%s\n' "$((SECONDS - migration_start))"
  else
    reload_and_drain "$nginx_id" "$backend" || return $?
  fi
}
wait_healthy() {
  local backend=$1 deadline=$((SECONDS + 120)) status
  while (( SECONDS < deadline )); do
    status="$(docker inspect "$backend" | jq -er '.[0].State | if .Running then .Health.Status else "stopped" end')" || return $?
    case "$status" in
      healthy) return 0;;
      starting) sleep 1;;
      *) break;;
    esac
  done
  echo 'FAIL_CLOSED new backend did not become healthy' >&2
  return 1
}
restore_previous_files() {
  local path directory
  directory="$(dirname "$previous_compose")/deploy/nginx"
  mkdir -p "$directory" || return $?
  [[ -e "$previous_compose" ]] || cp -- "$snapshot/compose.yml" "$previous_compose" || return $?
  cmp -s "$snapshot/compose.yml" "$previous_compose" || { echo 'FAIL_CLOSED previous compose bytes changed' >&2; return 1; }
  for path in "$snapshot"/release-nginx/*.conf; do
    [[ -e "$directory/${path##*/}" ]] || cp -- "$path" "$directory/${path##*/}" || return $?
  done
  if [[ -n "$previous_overlay" && ! -e "$previous_overlay" ]]; then
    cp -p -- "$snapshot/image-overlay.json" "$previous_overlay" || return $?
  fi
}
rollback_before_stop() {
  local ids id
  if "$upstream_changed"; then
    install_nginx "$snapshot/pinned-nginx" || return $?
    write_upstream "$old_backend" || return $?
    reload_and_drain "$nginx_id" "$old_backend" || return $?
  fi
  ids="$(service_ids backend --all)" || return $?
  for id in $ids; do
    if [[ "$id" == "$old_backend" ]]; then continue; fi
    docker rm -f "$id" || return $?
  done
}
restore_nginx() {
  local backend=$1 expected= ids id created
  if "$nginx_migration_started" && ! "$nginx_migrated"; then
    ids="$(service_ids nginx --all)" || return $?
    for id in $ids; do
      if [[ "$id" == "$original_nginx_id" ]]; then continue; fi
      created="$(docker inspect -f '{{.Created}}' "$id")" || return $?
      if [[ ! "$created" > "$original_nginx_created" ]]; then
        printf 'FAIL_CLOSED unexpected nginx inventory: %s\n' "$id" >&2
        return 1
      fi
    done
    for id in $ids; do
      if [[ "$id" != "$original_nginx_id" ]]; then docker rm -f "$id" || return $?; fi
    done
    if [[ $'\n'"$ids"$'\n' == *$'\n'"$original_nginx_id"$'\n'* ]]; then
      docker stop -t 30 "$original_nginx_id" || return $?
      wait_stopped "$original_nginx_id" || return $?
      docker rm "$original_nginx_id" || return $?
    fi
    OSS_HUB_NGINX_CONF_DIR="$previous_nginx" timeout 20 "${previous_invocation[@]}" up -d --no-build --force-recreate --no-deps nginx || return $?
    nginx_id="$(service_ids nginx)" || return $?
    docker exec "$nginx_id" nginx -t || return $?
    wait_nginx_health '' 20 || return $?
    printf 'NGINX_MOUNT_MIGRATION restored_previous gap_seconds=%s\n' "$((SECONDS - migration_start))"
  elif "$nginx_prepared"; then
    if [[ -f "$snapshot/nginx/upstream.conf" ]]; then
      write_upstream "$backend" || return $?
      expected="$(upstream_address "$backend")" || return $?
    else
      rm -f -- "$OSS_HUB_NGINX_CONF_DIR/upstream.conf" || return $?
    fi
    install_nginx "$snapshot/nginx" || return $?
    docker exec "$nginx_id" nginx -t || return $?
    docker exec "$nginx_id" nginx -s reload || return $?
    wait_nginx_health "$expected" 20 || return $?
  fi
}
recover() {
  local original=$1 recovered_backend= current id
  trap - ERR
  trap '' TERM INT
  printf 'ACTIVATION_FAILED status=%s\n' "$original" >&2
  if (
    if "$mail_cutover" && "$old_stop_started"; then
      mail_pause || exit $?
      mail_stop mail-worker || exit $?
      native="$(mail_sql -c 'SELECT count(*) FROM "MailJob" WHERE "partNo"=0 AND "legacySnapshotStatus" IS NULL')" || exit $?
      if [[ "$native" != 0 ]]; then
        echo 'MAIL_READ_ONLY; native receipts retained; roll forward' >&2
        exit 1
      fi
      "${compose[@]}" rm --stop --force mail-worker || exit $?
    elif "$worker_update_started"; then
      mail_stop mail-worker || exit $?
    fi
    node "$controller_dir/deploy/jenkins/probe-release-state.mjs" "$previous_tag" "$previous_sha" --verify-keys "$PREVIOUS_KEY_IDENTITY" "$previous_generation" || exit $?
    switch_keys "$previous_generation" || exit $?
    restore_previous_files || exit $?
    export IMAGE_TAG="$previous_tag"
    compose=("${previous_invocation[@]}")
    node "$controller_dir/deploy/jenkins/probe-release-state.mjs" "$previous_tag" "$previous_sha" --verify-image "$previous_id" || exit $?
    if [[ -n "$previous_overlay" ]]; then
      canonical_overlay="$(readlink -f "$previous_overlay")" || exit $?
      [[ "$canonical_overlay" == "$previous_overlay" ]] || exit 1
      overlay_digest="$(sha256sum "$previous_overlay")" || exit $?
      [[ "${overlay_digest%% *}" == "$previous_overlay_hash" ]] || { echo 'FAIL_CLOSED previous image overlay bytes changed' >&2; exit 1; }
    fi
    if ! "$old_stop_started"; then
      rollback_before_stop || exit $?
      recovered_backend=$old_backend
    else
      current="$(service_ids backend --all)" || exit $?
      for id in $current; do
        if [[ "$id" == "$old_backend" ]]; then retire_backend "$id" || exit $?; fi
      done
      current="$(service_ids backend)" || exit $?
      if [[ -n "$current" ]]; then
        [[ "$current" != *$'\n'* ]] || exit 1
        recovered_backend="$(scale_backend "$current")" || exit $?
      else
        "${compose[@]}" up -d --no-build --force-recreate --no-deps --wait --wait-timeout 180 backend || exit $?
        recovered_backend="$(service_ids backend)" || exit $?
      fi
      wait_healthy "$recovered_backend" || exit $?
      verify_keys "$recovered_backend" "$PREVIOUS_KEY_IDENTITY" || exit $?
      if "$nginx_prepared" && { ! "$nginx_migration_started" || "$nginx_migrated"; }; then
        install_nginx "$snapshot/pinned-nginx" || exit $?
        write_upstream "$recovered_backend" || exit $?
        reload_and_drain "$nginx_id" "$recovered_backend" || exit $?
      fi
      for id in $current; do
        if [[ "$id" != "$recovered_backend" ]]; then retire_backend "$id" || exit $?; fi
      done
    fi
    restore_nginx "$recovered_backend" || exit $?
    if "$worker_update_started" && ! "$mail_cutover"; then
      if [[ -n "$old_worker" ]]; then
        "${compose[@]}" up -d --no-build --force-recreate --no-deps --wait --wait-timeout 90 mail-worker || exit $?
      else
        local workers worker
        workers="$(service_ids mail-worker --all)" || exit $?
        for worker in $workers; do docker rm "$worker" || exit $?; done
      fi
    fi
    node "$controller_dir/deploy/jenkins/probe-release-state.mjs" "$previous_tag" "$previous_sha" --verify "$PREVIOUS_STATE" "$SECRETS_DIR" >/dev/null || exit $?
    check_serving "$recovered_backend" "$PREVIOUS_KEY_IDENTITY" || exit $?
    if "$mail_cutover" && "$old_stop_started"; then mail_sql -c "UPDATE \"MailControl\" SET mode='LEGACY' WHERE id=1" || exit $?; fi
  ); then
    rm -rf -- "$snapshot"
    printf 'RECOVERY=ok; deployment remains failed\n' >&2
  else
    printf 'RECOVERY_FAILED; preserve candidate, previous configuration, keys and backups for manual recovery; snapshot=%s\n' "$snapshot" >&2
  fi
  exit "$original"
}

[[ -f "$CANDIDATE_COMPOSE" && -d "$STAGED_KEY_GENERATION" && -L "$SECRETS_DIR/current" ]]
node "$controller_dir/deploy/jenkins/probe-release-state.mjs" "$previous_tag" "$previous_sha" --verify "$PREVIOUS_STATE" "$SECRETS_DIR" >/dev/null
node "$controller_dir/deploy/jenkins/probe-release-state.mjs" "$previous_tag" "$previous_sha" --verify-keys "$PREVIOUS_KEY_IDENTITY" "$previous_generation"
old_backend="$(service_ids backend)"
old_worker="$(service_ids mail-worker)"
[[ -n "$old_backend" && "$old_backend" != *$'\n'* ]]
verify_keys "$old_backend" "$PREVIOUS_KEY_IDENTITY"
snapshot="$(mktemp -d "$(dirname "$PREVIOUS_STATE")/.activation.XXXXXX")"
cp -- "$previous_compose" "$snapshot/compose.yml"
cp -R -- "$previous_nginx" "$snapshot/nginx"
cp -R -- "${previous_compose%/*}/deploy/nginx" "$snapshot/release-nginx"
if [[ -n "$previous_overlay" ]]; then cp -p -- "$previous_overlay" "$snapshot/image-overlay.json"; fi
previous_invocation=(docker compose -p oss-hub -f "$previous_compose")
if [[ -n "$previous_overlay" ]]; then previous_invocation+=(-f "$previous_overlay"); fi
previous_invocation+=(--env-file "$OSS_HUB_ENV_FILE")
nginx_id="$(service_ids nginx --all)"
[[ -n "$nginx_id" && "$nginx_id" != *$'\n'* ]]
original_nginx_id=$nginx_id
original_nginx_created="$(docker inspect -f '{{.Created}}' "$original_nginx_id")"
[[ -n "$original_nginx_created" ]]
old_stop_started=false
worker_update_started=false
nginx_prepared=false
nginx_migration_started=false
nginx_migrated=false
upstream_changed=false
trap 'recover "$?"' ERR
trap 'recover 143' TERM
trap 'recover 130' INT
if [[ ! -f "$snapshot/nginx/upstream.conf" || "$previous_nginx" != "$OSS_HUB_NGINX_CONF_DIR" ]]; then
  nginx_prepared=true
  point_nginx "$old_backend"
fi
cp -R -- "$OSS_HUB_NGINX_CONF_DIR" "$snapshot/pinned-nginx"
if "$mail_cutover"; then
  old_stop_started=true
  mail_pause
  mail_stop mail-worker
  mail_stop backend
  switch_keys "$STAGED_KEY_GENERATION"
  "${compose[@]}" up -d --no-build --force-recreate --no-deps --wait --wait-timeout 180 backend
  new_backend="$(service_ids backend)"
  verify_keys "$new_backend"
  nginx_prepared=true
  point_nginx "$new_backend"
else
  switch_keys "$STAGED_KEY_GENERATION"
  new_backend="$(scale_backend "$old_backend")"
  wait_healthy "$new_backend"
  verify_keys "$new_backend"
  nginx_prepared=true
  upstream_changed=true
  point_nginx "$new_backend"
  old_stop_started=true
  retire_backend "$old_backend"
fi
check_serving "$new_backend"
if "$jobs_release"; then
  if "$mail_cutover"; then mail_activate; fi
  worker_update_started=true
  mail_stop mail-worker
  "${compose[@]}" up -d --no-build --force-recreate --no-deps --wait --wait-timeout 90 mail-worker
fi
node "$controller_dir/deploy/jenkins/probe-release-state.mjs" "$RELEASE_TAG" "$RELEASE_SHA" --capture "$RELEASE_SOURCE" "$SECRETS_DIR" | jq -e --arg tag "$RELEASE_TAG" --arg sha "$RELEASE_SHA" --arg compose "$CANDIDATE_COMPOSE" --arg generation "$STAGED_KEY_GENERATION" '.decision == "noop" and .tag == $tag and .sha == $sha and .compose == $compose and .generation == $generation' >/dev/null
trap - ERR TERM INT
rm -rf -- "$snapshot"
printf 'ACTIVATION=ok\n'
