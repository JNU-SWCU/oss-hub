#!/usr/bin/env bash
set -euo pipefail

[[ $(uname -s) == Linux && $EUID == 0 && ${CONTROLLER_FIXTURE_HOST:-} == 1 ]] || {
  echo 'Run as root on a disposable Linux Docker host with CONTROLLER_FIXTURE_HOST=1' >&2
  exit 1
}
unset DOCKER_CONTEXT
export DOCKER_HOST=unix:///var/run/docker.sock
repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
cd "$repo"
root=/var/lib/oss-hub-ci
[[ ! -e "$root" && ! -L "$root" ]] || { echo "$root already exists" >&2; exit 1; }
export OSS_HUB_HOST_ROOT=$root CONTROLLER_STATE_DIR=$root/controller-state
export CONTROLLER_UI_PORT=28080 CONTROLLER_BRIDGE_PORT=28081
CONTROLLER_BRIDGE_IP=$(docker network inspect bridge -f '{{(index .IPAM.Config 0).Gateway}}')
export CONTROLLER_BRIDGE_IP
compose=(docker compose --env-file /dev/null -p oss-hub-jenkins-ci -f deploy/jenkins-controller/compose.yml -f deploy/jenkins-controller/fixture/compose.yml)
cleanup() {
  local status=$?
  if (( status )); then "${compose[@]}" logs --tail 55 jenkins >&2 || :; fi
  "${compose[@]}" down --volumes --remove-orphans >/dev/null || :
  if [[ ${created_etc:-0} == 1 ]]; then rmdir /etc/oss-hub || :; fi
  rm -rf -- "$root"
}
mkdir -m 755 "$root"
trap cleanup EXIT
if [[ ! -d /etc/oss-hub ]]; then
  mkdir -m 755 /etc/oss-hub
  created_etc=1
fi
install -d -m 700 "$CONTROLLER_STATE_DIR" "$CONTROLLER_STATE_DIR/secrets"
install -d -m 755 "$root/workspace" "$root/raw"
secret_dir=$CONTROLLER_STATE_DIR/secrets
umask 077
printf 'FIXTURE_DOTENV=preserve-line-endings\n\n' > "$root/raw/env"
for role in collection operations; do openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$root/raw/$role" 2>/dev/null; done
base64 -w0 "$root/raw/env" > "$secret_dir/production_env_b64"
for role in collection operations; do base64 -w0 "$root/raw/$role" > "$secret_dir/${role}_pem_b64"; done
for name in admin_password r2_username r2_password release_webhook_token smtp_username smtp_password; do
  printf 'fixture_%s_%s' "$name" "$(openssl rand -hex 16)" > "$secret_dir/$name"
done
printf mailpit > "$secret_dir/smtp_host"
printf 1025 > "$secret_dir/smtp_port"
printf false > "$secret_dir/smtp_tls"
printf fixture-sender@example.invalid > "$secret_dir/smtp_from"
printf fixture-recipient@example.invalid > "$secret_dir/smtp_recipients"
for f in "$secret_dir"/*; do [[ $(stat -c '%u:%a' "$f") == 0:600 ]]; done
printf 'machine 127.0.0.1 login admin password %s\n' "$(< "$secret_dir/admin_password")" > "$root/netrc"
api=http://127.0.0.1:$CONTROLLER_UI_PORT
request() { curl -fsS --connect-timeout 3 --max-time 20 --netrc-file "$root/netrc" "$@"; }
wait_ready() {
  for ((attempt=0; attempt<120; attempt++)); do
    if curl -fs "$api/login" >/dev/null && request "$api/api/json" > "$root/api.json" 2>/dev/null; then return; fi
    sleep 2
  done
  return 1
}
post() {
  local crumb
  crumb=$(request -c "$root/cookie" "$api/crumbIssuer/api/json" | jq -er '.crumbRequestField + ": " + .crumb')
  request -b "$root/cookie" -H "$crumb" -X POST "$@"
}
inside() { "${compose[@]}" exec -T jenkins "$@"; }
assert_job_sources() {
  local i
  for i in "${!jobs[@]}"; do
    request "$api/job/${jobs[i]}/config.xml" > "$root/job.xml"
    grep -Fq '<url>https://github.com/JNU-SWCU/oss-hub.git</url>' "$root/job.xml" || return
    grep -Fq '<name>*/main</name>' "$root/job.xml" || return
    grep -Fq "<scriptPath>${paths[i]}</scriptPath>" "$root/job.xml" || return
    ! grep -q '<credentialsId>' "$root/job.xml" || return 1
  done
}

"${compose[@]}" build
"${compose[@]}" up -d
wait_ready
id=$("${compose[@]}" ps -q jenkins)
inside bash -euc 'for file in /run/secrets/*; do [[ $(stat -c "%u:%a" "$file") == 0:600 ]]; done'
docker inspect "$id" | jq -e --arg gateway "$CONTROLLER_BRIDGE_IP" --arg ui "$CONTROLLER_UI_PORT" --arg bridge "$CONTROLLER_BRIDGE_PORT" '
  .[0].NetworkSettings.Ports["8080/tcp"] | length == 2 and any(.HostIp == "127.0.0.1" and .HostPort == $ui) and any(.HostIp == $gateway and .HostPort == $bridge)' >/dev/null
printf '1 IMAGE_LOGIN=ok (loopback=%s bridge=%s:%s)\n' "$CONTROLLER_UI_PORT" "$CONTROLLER_BRIDGE_IP" "$CONTROLLER_BRIDGE_PORT"
request "$api/whoAmI/api/json" | jq -e '.authenticated == true and .name == "admin"' >/dev/null
wrong=$(curl -sS -o /dev/null -w '%{http_code}' --user admin:wrong "$api/whoAmI/api/json")
[[ $wrong == 401 || $wrong == 403 ]]
[[ $(curl -sS -o /dev/null -w '%{http_code}' "$api/api/json") == 403 ]]
printf '2 ADMIN_AUTH=ok (wrong=%s anonymous=403)\n' "$wrong"
jobs=(oss-hub-release-cd oss-hub-cleanup oss-hub-edge-watch oss-hub-edge-rollback)
paths=(Jenkinsfile Jenkinsfile.cleanup Jenkinsfile.edge-watch Jenkinsfile.edge-rollback)
[[ $(jq '.jobs | length' "$root/api.json") == "${#jobs[@]}" ]]
assert_job_sources
request "$api/pluginManager/api/json?depth=1" | jq -r '.plugins[] | select(.active and .enabled) | .shortName + ":" + .version' | LC_ALL=C sort > "$root/plugins.txt"
diff -u <(LC_ALL=C sort deploy/jenkins-controller/plugins.txt) "$root/plugins.txt"
printf '3 SCM_JOBS=ok (%s)\n' "${jobs[*]}"

{
  printf '<flow-definition><definition class="org.jenkinsci.plugins.workflow.cps.CpsFlowDefinition"><script><![CDATA[\n'
  cat deploy/jenkins-controller/fixture/credentials.groovy
  printf '\n]]></script><sandbox>true</sandbox></definition></flow-definition>\n'
} > "$root/credential-job.xml"
post --data-binary "@$root/credential-job.xml" -H 'Content-Type: application/xml' "$api/createItem?name=verify-credentials" >/dev/null
credential_build() {
  local number=$1 result label file sum size
  post "$api/job/verify-credentials/build?delay=0sec" >/dev/null
  for ((attempt=0; attempt<90; attempt++)); do
    result=$(request "$api/job/verify-credentials/$number/api/json" 2>/dev/null | jq -r '.result // empty') || :
    [[ -z $result ]] || break
    sleep 2
  done
  request "$api/job/verify-credentials/$number/consoleText" > "$root/credential-$number.log"
  if [[ $result != SUCCESS ]]; then
    printf 'Credential fixture build %s result: %s\n' "$number" "${result:-timeout}" >&2
    return 1
  fi
  for label in env collection operations r2_username r2_password webhook; do
    case $label in
      env|collection|operations) file=$root/raw/$label ;;
      webhook) file=$secret_dir/release_webhook_token ;;
      *) file=$secret_dir/$label ;;
    esac
    sum=$(sha256sum "$file"); size=$(wc -c < "$file"); size=$((size))
    grep -Fxq "CREDENTIAL $label ${sum%% *} $size" "$root/credential-$number.log"
    printf '   %s: sha256 and %s bytes match\n' "$label" "$size"
  done
}
credential_build 1
bash deploy/jenkins-controller/fixture/webhook-job.sh Jenkinsfile > "$root/webhook-job.xml"
post --data-binary "@$root/webhook-job.xml" -H 'Content-Type: application/xml' "$api/createItem?name=verify-webhook" >/dev/null
webhook_job=$api/job/verify-webhook
webhook_expected_number=0
expect_webhook_build() {
  local event=$1 delivery=$2 number result attempt queue
  ((number = ++webhook_expected_number))
  for ((attempt=0; attempt<45; attempt++)); do
    result=$(request "$webhook_job/$number/api/json" 2>/dev/null | jq -r '.result // empty') || :
    [[ -z $result ]] || break
    sleep 2
  done
  request "$webhook_job/$number/consoleText" > "$root/webhook-$number.log" || return
  [[ $result == SUCCESS ]] || { cat "$root/webhook-$number.log" >&2; return 1; }
  grep -Fq "DEPLOY_EVENT=$event delivery=$delivery " "$root/webhook-$number.log" || return
  if [[ "$event" == VERIFY ]]; then ! grep -q FIXTURE_CLEANUP_CONSIDERED "$root/webhook-$number.log" || return 1; fi
  queue=$(request "$webhook_job/$number/api/json" | jq -er '.queueId | select(. > 0)')
  printf '   delivery=%s event=%s queue=%s build=%s\n' "$delivery" "$event" "$queue" "$number"
}
post "$webhook_job/build?delay=0sec" >/dev/null
expect_webhook_build VERIFY -
post --data 'VERIFY_ONLY=false' "$webhook_job/buildWithParameters?delay=0sec" >/dev/null
expect_webhook_build MANUAL -
for cause in 'new hudson.triggers.TimerTrigger.TimerTriggerCause()' 'new hudson.model.Cause.RemoteCause("127.0.0.1", "fixture")'; do
  post --data-urlencode "script=jenkins.model.Jenkins.get().getItem('verify-webhook').scheduleBuild2(0, new hudson.model.CauseAction($cause))" "$api/scriptText" >/dev/null
  expect_webhook_build VERIFY -
done
grep -Fq LEGACY_TIMER_IGNORED "$root/webhook-3.log"
grep -Fq UNCLASSIFIED_VERIFY "$root/webhook-4.log"
webhook_round() {
  local round=$1 next payload
  next=$((webhook_expected_number + 1))
  webhook() {
    curl -sS --connect-timeout 3 --max-time 20 -o /dev/null -H "token: $1" -H "X-GitHub-Event: $2" \
      -H "X-GitHub-Delivery: $3" -H 'Content-Type: application/json' --data "$4" \
      "http://$CONTROLLER_BRIDGE_IP:$CONTROLLER_BRIDGE_PORT/generic-webhook-trigger/invoke"
  }
  payload='{"ref":"refs/heads/main"}'
  webhook "$(<"$secret_dir/release_webhook_token")" push "$round-main" "$payload"
  expect_webhook_build PREBUILD "$round-main"
  webhook wrong-token push "$round-wrong" "$payload"
  webhook "$(<"$secret_dir/release_webhook_token")" release "$round-action" '{"action":"created","release":{"tag_name":"v0.0.201"}}'
  webhook "$(<"$secret_dir/release_webhook_token")" issues "$round-issues" '{}'
  sleep 7
  request "$api/queue/api/json" | jq -e '.items | all(.task.name != "verify-webhook")' >/dev/null
  request "$webhook_job/api/json" | jq -e --argjson build "$next" '.lastBuild.number == $build and .nextBuildNumber == ($build+1)' >/dev/null
}
webhook_round before-restart
printf 'rotated_fixture_%s' "$(openssl rand -hex 16)" > "$secret_dir/r2_password"
printf 'ROTATED_FIXTURE=new-bytes\n\n' >> "$root/raw/env"
base64 -w0 "$root/raw/env" > "$secret_dir/production_env_b64"
"${compose[@]}" restart jenkins
wait_ready
credential_build 2
assert_job_sources
webhook_round after-restart
printf '9 WEBHOOK_ADMISSION=ok (VERIFY, MANUAL, timer, unclassified, push with queue/build IDs before and after restart; negative deliveries did not queue)\n'
post "$api/configuration-as-code/export" > "$root/casc-export.yaml"
"${compose[@]}" logs --no-color jenkins > "$root/controller.log"
for name in admin_password r2_password release_webhook_token smtp_password production_env_b64 collection_pem_b64 operations_pem_b64; do
  if grep -Fqf "$secret_dir/$name" "$root/casc-export.yaml" "$root/controller.log" "$root/credential-1.log" "$root/credential-2.log"; then
    printf 'Plaintext secret found in fixture output: %s\n' "$name" >&2; exit 1
  fi
done
for name in r2_username smtp_username; do
  if grep -Fqf "$secret_dir/$name" "$root/controller.log" "$root/credential-1.log" "$root/credential-2.log"; then
    printf 'Plaintext account identifier found in logs: %s\n' "$name" >&2; exit 1
  fi
done
printf '10 CASC_RESTART=ok (jobs stable; passwords, token and file payloads absent from raw export and logs; account IDs masked in logs)\n'
printf '4 CREDENTIAL_BINDINGS=ok (five IDs, exact bytes, 0600, rotated file and password after restart)\n'
request "$api/computer/api/json?depth=1" | jq -e '.computer | length == 1 and .[0].numExecutors == 1 and any(.[0].assignedLabels[]; .name == "oss-hub-production") and .[0].offline == false' >/dev/null
printf '5 BUILT_IN_NODE=ok (oss-hub-production, 1 executor)\n'
inside bash -euc 'docker version --format "Docker client {{.Client.Version}}, daemon {{.Server.Version}}"; docker compose version; docker buildx version; node --version; jq --version; git --version; curl --version | sed -n "1p"; openssl version; flock --version; timeout --version | sed -n "1p"; bash --version | sed -n "1p"; stat -c "%a" /etc/machine-id; find /tmp -maxdepth 0 -mmin +0 >/dev/null; t=$(mktemp); rm "$t"; docker ps -q >/dev/null'
printf '6 HOST_TOOLS=ok\n'
inside bash -euc 'for file in "$1/raw/env" "$1/raw/collection" "$1/raw/operations"; do
  test "$(realpath "$file")" = "$file"
  same=$(docker run --rm --mount "type=bind,source=$file,target=/fixture,readonly" --entrypoint sha256sum "$2" /fixture)
  test "${same%% *}" = "$(sha256sum "$file" | cut -d" " -f1)"
done' bash "$root" "$(docker inspect -f '{{.Image}}' "$("${compose[@]}" ps -q jenkins)")"
node deploy/jenkins-controller/mount-inventory.mjs
printf '7 SAME_PATH_SIBLING=ok (dotenv and both PEMs)\n'
install -d -m 755 "$root/repo"
cp -R Jenkinsfile compose.yml deploy "$root/repo/"
inside bash "$root/repo/deploy/jenkins-controller/fixture/cd-contract.sh" "$root"

for ((attempt=0; attempt<20; attempt++)); do
  curl -fsS http://127.0.0.1:28025/api/v1/messages > "$root/mail.json"
  if jq -e '[.messages[] | select(any(.To[]; .Address == "fixture-recipient@example.invalid")) | .Subject] | index("Controller email-ext fixture") != null and index("Controller mailer fixture") != null' "$root/mail.json" >/dev/null; then break; fi
  sleep 1
done
jq -e '[.messages[] | select(any(.To[]; .Address == "fixture-recipient@example.invalid")) | .Subject] | index("Controller email-ext fixture") != null and index("Controller mailer fixture") != null' "$root/mail.json" >/dev/null
printf 'MAILPIT_DELIVERY=ok (mailer and email-ext, default recipient verified)\n'
bash deploy/jenkins-controller/fixture/bridge-rehearsal.sh "$root" "$id"
