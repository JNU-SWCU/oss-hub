#!/usr/bin/env bash
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
fixture=$(mktemp -d "${TMPDIR:-/tmp}/edge-handoff.XXXXXX")
trap 'rm -rf -- "$fixture"' EXIT
export FIXTURE="$fixture" REAL_TIMEOUT
REAL_TIMEOUT=$(command -v timeout)
export REAL_MV
REAL_MV=$(command -v mv)
export OSS_HUB_RUNTIME_DIR="$fixture/runtime" OSS_HUB_EDGE_DIR="$fixture/edge"
export OSS_HUB_ENV_FILE="$fixture/env" CANDIDATE_COMPOSE="$fixture/candidate/compose.yml"
export SECRETS_DIR="$fixture/secrets" PREVIOUS_STATE="$fixture/previous.json" PREVIOUS_KEY_IDENTITY="$fixture/keys.json"
export R2_STORAGE_ACCESS_KEY_ID=fixture R2_STORAGE_SECRET_ACCESS_KEY=fixture RELEASE_SHA=candidate
export OSS_HUB_NGINX_CONF_DIR="$fixture/runtime/nginx"
export RELEASE_SOURCE="$fixture/candidate" PREV_POSTGRES_ID=postgres
export UC_STATE_ROOT="$fixture/uc" UC_ISOLATED_HOST=1
export OSS_HUB_JENKINS_HOST_LOCK=1
mkdir -p "$fixture/bin"
export PATH="$fixture/bin:$PATH"

cat > "$fixture/bin/fake" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
name=${0##*/}
printf '%s %s\n' "$name" "$*" >>"$FIXTURE/ledger"
case $name in
  docker)
    last=${!#}
    case $1 in
      network)
        case $2 in
          inspect) printf 'fixture-app-network\n';;
          ls) if [[ -f "$FIXTURE/edge-net" ]]; then printf 'oss-hub-edge\n'; fi;;
          rm) rm -f "$FIXTURE/edge-net";;
        esac;;
      compose)
        if [[ " $* " == *' config --hash '* ]]; then
          printf '%s %064d\n' "$last" 1
        elif [[ " $* " == *' config --format json '* ]]; then
          printf '{"services":{"nginx":{"image":"fixture-nginx"}}}\n'
        elif [[ "$last" == certbot ]]; then
          touch "$FIXTURE/edge-net" "$FIXTURE/edge-nginx" "$FIXTURE/certbot"
          rm -f "$FIXTURE/old-nginx"
          if [[ -f "$FIXTURE/fail-up" ]]; then exit 42; fi
        elif [[ "$last" == nginx ]]; then
          touch "$FIXTURE/old-nginx"
          if [[ " $* " == *' create '* ]]; then touch "$FIXTURE/old-stopped"; fi
        elif [[ "$last" == backend && " $* " == *' --no-recreate '* ]]; then
          test -f "$FIXTURE/edge-nginx" && test ! -f "$FIXTURE/edge-stopped"
          rm -f "$FIXTURE/retired"
        else exit 44; fi;;
      ps)
        case $* in
          *service=backend*)
            if [[ -f "$FIXTURE/candidate-backend" ]]; then printf 'candidate-backend\n'; fi
            if [[ ! -f "$FIXTURE/retired" ]]; then printf 'old-backend\n'; fi;;
          *service=nginx*)
            if [[ -f "$FIXTURE/edge-nginx" && ( ! -f "$FIXTURE/edge-stopped" || " $* " == *' --all '* ) ]]; then printf 'new-nginx\n'; fi
            if [[ -f "$FIXTURE/old-nginx" && ( ! -f "$FIXTURE/old-stopped" || " $* " == *' --all '* ) ]]; then printf 'old-nginx\n'; fi;;
          *service=certbot*) if [[ -f "$FIXTURE/certbot" ]]; then printf 'certbot\n'; fi;;
          *service=mail-worker*) :;;
        esac;;
      inspect)
        if [[ "$2" == -f ]]; then
          case $3 in
            '{{.Image}} {{.State.Running}}')
              if [[ "$last" == candidate-backend ]]; then printf 'sha256:new true\n'; else printf 'sha256:old true\n'; fi;;
            '{{.State.Health.Status}}')
              if [[ -f "$FIXTURE/unhealthy" ]]; then printf 'unhealthy\n'; else printf 'healthy\n'; fi;;
            '{{.State.Running}}:{{.State.Pid}}') printf 'false:0\n';;
            *com.docker.compose.project.config_files*)
              if [[ "$last" == old-nginx ]]; then printf '%s\n' "$FIXTURE/old/compose.yml"; else printf '%s\n' "$CANDIDATE_COMPOSE"; fi;;
            '{{.Name}}') printf '/old-backend\n';;
            *com.docker.compose.config-hash*) printf '%064d\n' 2;;
            '{{json .HostConfig.PortBindings}}') printf '{"80/tcp":[{"HostIp":"127.0.0.1","HostPort":"8081"}]}\n';;
            '{{json .NetworkSettings.Ports}}') printf '{"80/tcp":[{"HostPort":"80"}],"443/tcp":[{"HostPort":"443"}]}\n';;
            *) exit 44;;
          esac
        fi;;
      rm)
        case $last in
          new-nginx) rm -f "$FIXTURE/edge-nginx";;
          old-nginx) rm -f "$FIXTURE/old-nginx" "$FIXTURE/old-stopped";;
          certbot) rm -f "$FIXTURE/certbot";;
          candidate-backend) rm -f "$FIXTURE/candidate-backend";;
          old-backend) touch "$FIXTURE/retired";;
          *) exit 44;;
        esac;;
      stop) if [[ "$last" == new-nginx ]]; then touch "$FIXTURE/edge-stopped"; fi;;
      start)
        if [[ "$last" == new-nginx ]]; then rm -f "$FIXTURE/edge-stopped";
        elif [[ "$last" == old-nginx ]]; then
          test -f "$FIXTURE/host-nginx"
          test ! -e "$FIXTURE/fail-legacy-start"
          rm -f "$FIXTURE/old-stopped"
        fi;;
      exec)
        if [[ "$2" == postgres ]]; then printf '[]\n'; exit 0; fi
        role=collection
        if [[ "$last" == *operations* ]]; then role=operations; fi
        digest=$(sha256sum "$SECRETS_DIR/old/$role.pem")
        printf '%s\n' "${digest%% *}";;
      run) [[ "$last" == -t ]];;
      *) exit 44;;
    esac;;
  systemctl)
    case $1 in
      stop) rm -f "$FIXTURE/host-nginx";;
      disable)
        touch "$FIXTURE/host-disabled"
        if [[ " $* " == *' --now '* ]]; then rm -f "$FIXTURE/host-nginx"; fi;;
      enable)
        [[ ! -e "$FIXTURE/fail-host-start" ]] || exit 45
        touch "$FIXTURE/host-nginx"; rm -f "$FIXTURE/host-disabled";;
      is-active)
        case ${!#} in nginx) test -f "$FIXTURE/host-nginx";; oss-hub-jenkins-bridge.socket) :;; *) return_status=3; exit "$return_status";; esac;;
      is-enabled) printf 'disabled\n';;
      show) printf '%s=fixture\n' "${!#}";;
      *) exit 45;;
    esac;;
  ss)
    if [[ -f "$FIXTURE/final-owner-fault" && $(grep -c '^ss -H -ltnp ' "$FIXTURE/ledger") == 3 ]]; then
      touch "$FIXTURE/host-nginx" "$FIXTURE/edge-stopped"
      rm -f "$FIXTURE/host-disabled"
      if [[ $(<"$FIXTURE/final-owner-fault") == error ]]; then exit 49; fi
    fi
    if [[ -f "$FIXTURE/occupied" ]]; then printf 'LISTEN 0 511 0.0.0.0:443 0.0.0.0:*\n';
    elif [[ -f "$FIXTURE/host-nginx" ]]; then listener=nginx
    elif [[ -f "$FIXTURE/edge-nginx" && ! -f "$FIXTURE/edge-stopped" ]]; then listener=docker-proxy; fi
    if [[ -n ${listener:-} ]]; then
      for port in 80 443; do printf 'LISTEN 0 511 0.0.0.0:%s 0.0.0.0:* users:(("%s",pid=1,fd=1))\n' "$port" "$listener"; done
    fi;;
  flock) :;;
  stat)
    case $2 in
      %u) echo 0;;
      %a) case ${!#} in *privkey.pem|*origin-health.curl) echo 600;; *) echo 644;; esac;;
      *) echo 0:600;;
    esac;;
  node)
    case $1 in
      */probe-release-state.mjs)
        if [[ "${4:-}" == --verify && -e "$FIXTURE/fail-finalization" ]]; then exit 46; fi;;
      */check-edge-subnet.mjs) :;;
      */user-consolidation-watchdog-access.mjs) echo "$UC_STATE_ROOT";;
      */user-consolidation-watchdog-state.mjs)
        case $2 in
          manifest) if [[ -f "$FIXTURE/required" ]]; then echo '{}'; else echo null; fi;;
          classify) echo required;;
        esac;;
      *) exit 46;;
    esac;;
  git) [[ "$3" == diff ]];;
  timeout)
    if [[ "$1" == --kill-after=1 && "$2" == 90 ]]; then
      shift 2
      if [[ -f "$FIXTURE/before-marker" ]]; then exit 124; fi
      if [[ -f "$FIXTURE/occupied" || -f "$FIXTURE/invalid-health" ]]; then
        exec "$REAL_TIMEOUT" --kill-after=1 2 "$@"
      fi
      exec "$@"
    fi
    exec "$REAL_TIMEOUT" "$@";;
  openssl)
    case $1 in
      s_client) printf 'fixture\n';;
      x509) if [[ $2 == -noout ]]; then read -r _; fi; printf 'fixture-fingerprint\n';;
      *) exit 47;;
    esac;;
  curl)
    case " $* " in
      *' --config '*)
        if [[ -f "$FIXTURE/invalid-health" || ( -f "$FIXTURE/host-nginx" && -f "$FIXTURE/fail-legacy-serving" ) ||
          ( ! -f "$FIXTURE/host-nginx" && -f "$FIXTURE/fail-candidate-serving" ) ]]; then printf '502'; else printf '200'; fi;;
      *' -X POST '*)
        if [[ -f "$FIXTURE/generic-webhook-404" ]]; then printf '\n404';
        elif [[ -f "$FIXTURE/nginx-webhook-404" ]]; then printf '<html><head><title>404 Not Found</title></head><body><center><h1>404 Not Found</h1></center><hr><center>nginx</center></body></html>\n404';
        else printf '%s\n404' '{"jobs":null,"message":"Did not find any jobs with GenericTrigger configured!\nA token was supplied.\n"}'; fi;;
      *) printf '401';;
    esac;;
  mv)
    if [[ ${!#} == */rollback-phase && -f "$FIXTURE/crash-after-restored" && $(<"${@: -2:1}") == restored ]]; then
      "$REAL_MV" "$@"
      kill -KILL "$PPID"
      exit 0
    fi
    if [[ "$1" == -Tf && $(uname -s) == Darwin ]]; then shift; exec "$REAL_MV" -fh "$@"; fi
    exec "$REAL_MV" "$@";;
  *) exit 48;;
esac
MOCK
chmod +x "$fixture/bin/fake"
for command in docker systemctl ss flock stat node timeout openssl curl mv git; do
  ln -s fake "$fixture/bin/$command"
done

prepare() {
  rm -rf -- "$OSS_HUB_RUNTIME_DIR" "$SECRETS_DIR" "$fixture/snapshot" "$fixture/old"
  rm -f -- "$fixture"/{edge-net,edge-nginx,certbot,old-nginx,old-stopped,host-disabled,occupied,invalid-health,fail-up,before-marker,preflight,required,edge-stopped,retired,candidate-backend,unhealthy,fail-host-start,fail-finalization,fail-legacy-start,fail-legacy-serving}
  rm -f -- "$fixture"/{crash-after-restored,fail-candidate-serving,final-owner-fault}
  mkdir -p "$fixture/snapshot/nginx" "$fixture/snapshot/release-nginx" "$fixture/old" \
    "$SECRETS_DIR/old" "$SECRETS_DIR/new" "$OSS_HUB_NGINX_CONF_DIR" "$OSS_HUB_RUNTIME_DIR/locks"
  local live="$OSS_HUB_EDGE_DIR/letsencrypt/live/origin.jnu-oss-hub.com"
  mkdir -p "$live" "$OSS_HUB_EDGE_DIR/bin" "$OSS_HUB_EDGE_DIR/www" "$fixture/candidate/deploy/nginx" "$UC_STATE_ROOT"
  for asset in "$live/fullchain.pem" "$live/privkey.pem" "$OSS_HUB_EDGE_DIR/bin/edge-reload" \
    "$OSS_HUB_EDGE_DIR/oss-hub-origin.htpasswd" "$OSS_HUB_EDGE_DIR/origin-health.curl"; do
    printf 'fake asset\n' > "$asset"
  done
  chmod +x "$OSS_HUB_EDGE_DIR/bin/edge-reload"
  printf 'nginx fixture\n' > "$fixture/candidate/deploy/nginx/nginx.conf"
  : > "$fixture/ledger"
  touch "$fixture/host-nginx" "$fixture/old-nginx" "$OSS_HUB_ENV_FILE"
  printf 'previous-compose\n' > "$fixture/snapshot/compose.yml"
  printf 'previous-nginx\n' > "$fixture/snapshot/nginx/nginx.conf"
  printf 'previous-nginx\n' > "$fixture/snapshot/release-nginx/nginx.conf"
  printf 'candidate-nginx\n' > "$OSS_HUB_NGINX_CONF_DIR/nginx.conf"
  printf 'fixture old collection\n' > "$SECRETS_DIR/old/collection.pem"
  printf 'fixture old operations\n' > "$SECRETS_DIR/old/operations.pem"
  ln -s "$SECRETS_DIR/new" "$SECRETS_DIR/current"
  local compose_hash collection_key operations_key
  compose_hash=$(sha256sum "$fixture/snapshot/compose.yml")
  collection_key=$(sha256sum "$SECRETS_DIR/old/collection.pem")
  operations_key=$(sha256sum "$SECRETS_DIR/old/operations.pem")
  jq -n --arg compose "$fixture/old/compose.yml" --arg generation "$SECRETS_DIR/old" \
    --arg nginx "$OSS_HUB_NGINX_CONF_DIR" --arg hash "${compose_hash%% *}" \
    '{tag:"v1.0.0",sha:"previous",imageId:"sha256:old",compose:$compose,generation:$generation,nginx:$nginx,composeHash:$hash}' > "$PREVIOUS_STATE"
  jq -n --arg collection "${collection_key%% *}" --arg operations "${operations_key%% *}" '{hashes:{$collection,$operations}}' > "$PREVIOUS_KEY_IDENTITY"
  printf '{"previousSha":"previous","candidateSha":"candidate"}\n' > "$OSS_HUB_RUNTIME_DIR/edge-handoff.approved"
  record=$(bash "$here/edge-handoff.sh" --protect "$fixture/snapshot" '')
  bundle=$(jq -er .bundle "$record")
}

handoff() {
  bash "$here/edge-handoff.sh" --run "$record" 9>>"$OSS_HUB_RUNTIME_DIR/locks/edge.lock"
}

rollback() {
  bash "$here/edge-rollback.sh" "$record"
  [[ -f "$bundle/T2" && -f "$fixture/host-nginx" && -f "$fixture/old-nginx" ]]
  [[ ! -e "$fixture/certbot" && ! -e "$fixture/edge-nginx" && ! -e "$fixture/edge-net" ]]
  [[ $(<"$OSS_HUB_RUNTIME_DIR/deploy-hold") == "$record" ]]
  [[ $(readlink "$SECRETS_DIR/current") == "$SECRETS_DIR/old" ]]
  cmp -s "$fixture/snapshot/nginx/nginx.conf" "$OSS_HUB_NGINX_CONF_DIR/nginx.conf"
  grep -q 'node .* --verify .*previous-state.json' "$fixture/ledger"
}

prepare
handoff
[[ -f "$fixture/certbot" && ! -e "$fixture/host-nginx" && -f "$fixture/host-disabled" && -f "$bundle/T1" ]]
[[ ! -e "$OSS_HUB_RUNTIME_DIR/edge-handoff.approved" ]]
touch "$fixture/retired" "$fixture/candidate-backend"
printf '1\n' > "$bundle/T0"
rollback > "$fixture/output"
grep -Fq "gap_seconds=$(( $(<"$bundle/T2") - $(<"$bundle/rollback-transfer-start") ))" "$fixture/output"
[[ $(<"$bundle/rollback-transfer-start") -gt 1 ]]
awk '/docker inspect -f .*State.Health.Status.* old-backend/{healthy=NR} /docker stop .* new-nginx/{stop=NR} END{exit !(healthy && healthy<stop)}' "$fixture/ledger"
cp "$fixture/ledger" "$fixture/prior-ledger"
if bash "$here/edge-rollback.sh" "$record" > "$fixture/output" 2>&1; then exit 1; fi
grep -q 'already rolled back' "$fixture/output"
diff <(grep '^docker\|^systemctl' "$fixture/prior-ledger") <(grep '^docker\|^systemctl' "$fixture/ledger")
printf 'ok - retired predecessor staged before edge stop; outage starts at rollback; completed rollback is inert\n'

prepare
handoff
touch "$fixture/retired" "$fixture/candidate-backend" "$fixture/unhealthy"
if bash "$here/edge-rollback.sh" "$record" > "$fixture/output" 2>&1; then exit 1; fi
grep -q 'predecessor backend did not become healthy' "$fixture/output"
[[ -e "$fixture/edge-nginx" && ! -e "$fixture/edge-stopped" && -e "$fixture/candidate-backend" && ! -e "$bundle/rollback-transfer-start" ]]
printf 'ok - unhealthy predecessor leaves the edge and serving backend up\n'

for fault in error changed; do
  prepare
  handoff
  : > "$fixture/ledger"
  printf '%s\n' "$fault" > "$fixture/final-owner-fault"
  if bash "$here/edge-rollback.sh" "$record" > "$fixture/output" 2>&1; then exit 1; fi
  grep -Eq 'unknown listener before transfer|listener changed before transfer' "$fixture/output"
  [[ $(grep -c '^ss -H -ltnp ' "$fixture/ledger") == 3 ]]
  [[ -f "$fixture/host-nginx" && ! -e "$fixture/host-disabled" && -f "$fixture/edge-stopped" ]]
  [[ $(readlink "$SECRETS_DIR/current") == "$SECRETS_DIR/new" && $(<"$OSS_HUB_RUNTIME_DIR/deploy-hold") == "$record" ]]
  grep -Fxq candidate-nginx "$OSS_HUB_NGINX_CONF_DIR/nginx.conf"
  if grep -Eq '^(systemctl (stop|disable|enable)|docker (stop|start|rm)) ' "$fixture/ledger"; then exit 1; fi
  printf 'ok - final ownership read %s leaves host listeners, nginx config and key generation alone\n' "$fault"
done

prepare
handoff
touch "$fixture/fail-host-start"
if bash "$here/edge-rollback.sh" "$record" > "$fixture/output" 2>&1; then exit 1; fi
grep -q 'listener transfer failed; compose edge restored' "$fixture/output"
[[ -f "$fixture/edge-nginx" && ! -e "$fixture/edge-stopped" ]]
grep -Fxq 'candidate-nginx' "$OSS_HUB_NGINX_CONF_DIR/nginx.conf"
rm -f "$fixture/fail-host-start"
rollback
printf 'ok - failed transfer restores the same Compose listener and rollback can retry\n'

for failure in fail-legacy-start fail-legacy-serving; do
  prepare
  handoff
  touch "$fixture/$failure" "$fixture/retired" "$fixture/candidate-backend"
  if bash "$here/edge-rollback.sh" "$record" > "$fixture/output" 2>&1; then exit 1; fi
  if ! grep -q 'listener transfer failed; compose edge restored' "$fixture/output"; then
    printf '%s\n%s\n' "$(<"$fixture/output")" "$(<"$fixture/ledger")" >&2
    exit 1
  fi
  [[ -f "$fixture/edge-nginx" && ! -e "$fixture/edge-stopped" && ! -e "$fixture/host-nginx" && ! -e "$fixture/old-nginx" && ! -e "$bundle/T2" ]]
  [[ -f "$fixture/retired" && -f "$fixture/candidate-backend" && ! -e "$bundle/staged-backend" ]]
  [[ $(readlink "$SECRETS_DIR/current") == "$SECRETS_DIR/new" ]]
  grep -Fxq 'candidate-nginx' "$OSS_HUB_NGINX_CONF_DIR/nginx.conf"
  grep -q '^docker start new-nginx' "$fixture/ledger"
  bash "$here/edge-handoff.sh" --health 1
  printf 'ok - %s after host bind restores same edge, config, keys and authenticated health\n' "$failure"
done

prepare
handoff
touch "$fixture/crash-after-restored" "$fixture/retired" "$fixture/candidate-backend"
if bash "$here/edge-rollback.sh" "$record" > "$fixture/output" 2>&1; then exit 1; fi
[[ $(<"$bundle/rollback-phase") == restored && -f "$fixture/edge-stopped" && -f "$bundle/T2" ]]
first_attempt=$(<"$bundle/transfer-attempt")
first_stable=$(<"$bundle/T2")
rm -f "$fixture/crash-after-restored"
touch "$fixture/fail-legacy-serving"
if bash "$here/edge-rollback.sh" "$record" > "$fixture/output" 2>&1; then exit 1; fi
grep -q 'resumed legacy authenticated TLS health deteriorated' "$fixture/output"
grep -q 'listener transfer failed; compose edge restored' "$fixture/output"
[[ $(<"$bundle/transfer-attempt") == "$first_attempt" && $(<"$bundle/T2") == "$first_stable" && ! -e "$fixture/edge-stopped" ]]
printf 'ok - crash after restored rechecks health before deleting candidate and resumes the same snapshot\n'

# Model an ordinary release after an operator clears the hold.
rm -f "$OSS_HUB_RUNTIME_DIR/deploy-hold" "$fixture/fail-legacy-serving"
printf 'later-upstream\n' > "$OSS_HUB_NGINX_CONF_DIR/upstream.conf"
touch "$fixture/fail-legacy-start"
if bash "$here/edge-rollback.sh" "$record" > "$fixture/output" 2>&1; then exit 1; fi
grep -q 'listener transfer failed; compose edge restored' "$fixture/output"
[[ $(<"$bundle/transfer-attempt") != "$first_attempt" && ! -e "$bundle/$first_attempt" ]]
grep -Fxq 'later-upstream' "$OSS_HUB_NGINX_CONF_DIR/upstream.conf"
printf 'ok - fresh rollback snapshots the later upstream, not the prior attempt\n'

prepare
handoff
touch "$fixture/crash-after-restored" "$fixture/retired" "$fixture/candidate-backend"
if bash "$here/edge-rollback.sh" "$record" > "$fixture/output" 2>&1; then exit 1; fi
[[ $(<"$bundle/rollback-phase") == restored && -f "$fixture/edge-stopped" ]]
first_attempt=$(<"$bundle/transfer-attempt")
rm -f "$fixture/crash-after-restored" "$fixture/host-nginx"
touch "$fixture/occupied"
if bash "$here/edge-rollback.sh" "$record" > "$fixture/output" 2>&1; then exit 1; fi
grep -q 'unknown listener on 80/443' "$fixture/output"
rm -f "$fixture/occupied"
if bash "$here/edge-rollback.sh" "$record" > "$fixture/output" 2>&1; then exit 1; fi
grep -q 'resumed legacy public listeners are free' "$fixture/output"
grep -q 'listener transfer failed; compose edge restored' "$fixture/output"
[[ $(<"$bundle/transfer-attempt") == "$first_attempt" && -f "$fixture/edge-nginx" && ! -e "$fixture/edge-stopped" ]]
printf 'ok - restored phase with stopped host falls back only after validating free listeners\n'

prepare
handoff
touch "$fixture/fail-legacy-start" "$fixture/fail-candidate-serving"
if bash "$here/edge-rollback.sh" "$record" > "$fixture/output" 2>&1; then exit 1; fi
grep -q 'candidate authenticated TLS health did not stabilize; deploy-hold remains' "$fixture/output"
if grep -q 'listener transfer failed; compose edge restored' "$fixture/output"; then exit 1; fi
[[ -f "$OSS_HUB_RUNTIME_DIR/deploy-hold" ]]
printf 'ok - fallback cannot claim restoration when candidate authentication fails\n'

prepare
handoff
touch "$fixture/fail-finalization"
if bash "$here/edge-rollback.sh" "$record" > "$fixture/output" 2>&1; then exit 1; fi
[[ -f "$fixture/host-nginx" && $(<"$bundle/rollback-phase") == restored ]]
first_stable=$(<"$bundle/T2")
rm -f "$fixture/fail-finalization"
touch "$fixture/fail-legacy-serving"
if bash "$here/edge-rollback.sh" "$record" > "$fixture/output" 2>&1; then exit 1; fi
grep -q 'restored TLS health deteriorated before completion' "$fixture/output"
[[ $(<"$bundle/rollback-phase") == restored && $(<"$bundle/T2") == "$first_stable" ]]
rm -f "$fixture/fail-legacy-serving"
rollback
[[ $(<"$bundle/T2") == "$first_stable" ]]
[[ $(grep -c '^docker stop .* new-nginx' "$fixture/ledger") == 1 ]]
printf 'ok - retry refuses degraded serving despite T2, then resumes without rewriting it\n'

prepare
if OSS_HUB_JENKINS_HOST_LOCK='' bash "$here/edge-rollback.sh" "$record" > "$fixture/output" 2>&1; then exit 1; fi
grep -q 'run through the Jenkins oss-hub-host lock' "$fixture/output"
[[ ! -e "$OSS_HUB_RUNTIME_DIR/deploy-hold" && ! -e "$OSS_HUB_RUNTIME_DIR/locks/edge-rollback.lock" ]]
printf 'ok - direct rollback is rejected before mutation\n'

prepare
touch "$fixture/before-marker"
if handoff; then exit 1; fi
[[ ! -e "$bundle/T0" && -e "$fixture/host-nginx" ]]
if grep -q 'systemctl stop' "$fixture/ledger"; then exit 1; fi
rollback
if grep -q '^docker \(stop\|rm\|compose .* up\).*nginx' "$fixture/ledger"; then exit 1; fi
[[ ! -e "$bundle/rollback-transfer-start" ]]
printf 'ok - timeout before T0 keeps the old listener and legacy container untouched\n'

prepare
stale=$record
record=$(bash "$here/edge-handoff.sh" --protect "$fixture/snapshot" '')
handoff
cp "$fixture/ledger" "$fixture/prior-ledger"
if bash "$here/edge-rollback.sh" "$stale" > "$fixture/output" 2>&1; then exit 1; fi
grep -q 'stale recovery record' "$fixture/output"
[[ ! -e "$OSS_HUB_RUNTIME_DIR/deploy-hold" ]]
diff <(grep '^docker\|^systemctl' "$fixture/prior-ledger") <(grep '^docker\|^systemctl' "$fixture/ledger")
printf 'ok - previous run record rejected after successful handoff retry\n'

prepare
touch "$fixture/occupied"
if handoff; then exit 1; fi
[[ -f "$bundle/T0" && ! -e "$bundle/T1" ]]
grep -q 'timeout --kill-after=1 90' "$fixture/ledger"
if grep -q 'docker compose .* up' "$fixture/ledger"; then exit 1; fi
rm -f "$fixture/occupied"
rollback
printf 'ok - port wait uses the outage budget and restores the prior listener\n'

prepare
touch "$fixture/fail-up"
if handoff; then exit 1; fi
[[ -f "$fixture/certbot" && ! -e "$bundle/T1" ]]
rollback
printf 'ok - partial Compose start removes the leftover certbot during rollback\n'

prepare
touch "$fixture/fail-up" "$fixture/edge-stopped"
if handoff; then exit 1; fi
[[ -f "$fixture/edge-nginx" && ! -e "$fixture/host-nginx" && ! -e "$bundle/transfer-attempt" ]]
rollback
[[ ! -e "$bundle/transfer-attempt" ]]
if grep -q '^docker start new-nginx' "$fixture/ledger"; then exit 1; fi
printf 'ok - initial failed handoff with stopped candidate and free listeners restores legacy directly\n'

prepare
touch "$fixture/invalid-health"
if handoff; then exit 1; fi
[[ -f "$fixture/edge-nginx" && ! -e "$bundle/T1" ]]
rm -f "$fixture/invalid-health"
rollback
printf 'ok - readiness failure after listener takeover rolls back\n'

prepare
touch "$fixture/preflight" "$fixture/required"
if bash "$here/edge-handoff.sh" --preflight previous > "$fixture/output" 2>&1; then exit 1; fi
grep -q 'USER_CONSOLIDATION_REQUIRES_HOST_EDGE' "$fixture/output"
if grep -q '^systemctl stop\|^docker run' "$fixture/ledger"; then exit 1; fi
rm -f "$fixture/required"
[[ $(bash "$here/edge-handoff.sh" --preflight previous) == handoff ]]
grep -q 'docker run --rm --network none .* nginx -t' "$fixture/ledger"
printf 'ok - exact SHA approval admits only the ordinary D5 state\n'

prepare
bash "$here/edge-handoff.sh" --health 1 webhook
touch "$fixture/generic-webhook-404"
if bash "$here/edge-handoff.sh" --health 1 webhook; then exit 1; fi
rm "$fixture/generic-webhook-404"
touch "$fixture/nginx-webhook-404"
if bash "$here/edge-handoff.sh" --health 1 webhook; then exit 1; fi
printf 'ok - real plugin rejection without X-Jenkins passes, unrelated HTTP 404 fails\n'

printf '21 edge handoff and rollback contract tests passed\n'
