#!/usr/bin/env bash

backend_name() {
  local name
  name="$(docker inspect "$1" | jq -er '.[0].Name | ltrimstr("/")')" || return $?
  [[ "$name" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ ]] || return 1
  printf '%s\n' "$name"
}

write_upstream() {
  local name temp
  name="$(backend_name "$1")" || return $?
  temp="$(mktemp "$OSS_HUB_NGINX_CONF_DIR/.upstream.XXXXXX")" || return $?
  if ! printf 'upstream oss_hub_backend { server %s:4000; }\n' "$name" > "$temp" || ! chmod 644 "$temp" || ! mv -f -- "$temp" "$OSS_HUB_NGINX_CONF_DIR/upstream.conf"; then
    rm -f -- "$temp"
    return 1
  fi
}

nginx_workers() {
  docker exec "$1" sh -ec 'set -o pipefail; ps -o pid,args | while read -r pid command; do case "$command" in "nginx: worker process"*) printf "%s\n" "$pid";; esac; done'
}

upstream_address() {
  docker inspect "$1" | jq -er '.[0].NetworkSettings.Networks | to_entries | map(.value.IPAddress | select(length > 0)) | if length == 1 then .[0] + ":4000" else error("expected one backend address") end'
}

nginx_namespace_curl() {
  local nginx=$1
  shift
  docker run --rm --pull never -i --network "container:$nginx" --entrypoint curl \
    "oss-hub-backend:${IMAGE_TAG:?}" --noproxy '*' "$@"
}

health_through_nginx() {
  local headers
  headers="$(nginx_namespace_curl "$1" --fail --silent --max-time 2 -D - -o /dev/null -H 'Host: localhost' -H 'X-Vercel-Forwarded-For: rollout-probe' http://127.0.0.1:8081/api/v1/health)" || return $?
  printf '%s\n' "$headers" | tr -d '\r' | grep -Fxiq "X-Oss-Hub-Upstream: $2"
}

wait_nginx_health() {
  local nginx=$1 expected=$2 deadline=$((SECONDS + $3))
  while (( SECONDS < deadline )); do
    if health_through_nginx "$nginx" "$expected"; then return 0; fi
    sleep 1
  done
  echo 'FAIL_CLOSED nginx did not serve expected backend' >&2
  return 1
}

reload_and_drain() {
  local nginx=$1 backend=$2 expected old current pid pending deadline
  expected="$(upstream_address "$backend")" || return $?
  docker exec "$nginx" nginx -t || return $?
  old="$(nginx_workers "$nginx")" || return $?
  [[ -n "$old" ]] || return 1
  docker exec "$nginx" nginx -s reload || return $?
  deadline=$((SECONDS + 70))
  while (( SECONDS < deadline )); do
    current="$(nginx_workers "$nginx")" || return $?
    pending=false
    for pid in $old; do
      if [[ $'\n'"$current"$'\n' == *$'\n'"$pid"$'\n'* ]]; then pending=true; fi
    done
    if ! "$pending" && health_through_nginx "$nginx" "$expected"; then return 0; fi
    sleep 1
  done
  echo 'FAIL_CLOSED nginx old workers did not drain or new upstream was not confirmed' >&2
  return 1
}

retire_backend() {
  docker stop -t 30 "$1" || return $?
  wait_stopped "$1" || return $?
  docker rm "$1" || return $?
}

wait_stopped() {
  local state deadline=$((SECONDS + 15))
  while (( SECONDS < deadline )); do
    state="$(docker inspect -f '{{.State.Running}}:{{.State.Pid}}' "$1")" || return $?
    if [[ "$state" == false:0 ]]; then return 0; fi
    sleep 1
  done
  printf 'FAIL_CLOSED container did not stop: %s\n' "$1" >&2
  return 1
}
