#!/usr/bin/env bash
# Run once as root inside a fresh colima `oss-edge` VM, never on a shared daemon:
#   sudo OSS_HUB_REHEARSAL_HOST=1 bash deploy/edge/linux-rehearsal.sh
# Requires Ubuntu apt, Docker Compose, outbound package/image/plugin downloads.
# Intentionally leaves the Compose stack, probe JSONL and fixtures for inspection.
set -euo pipefail

[[ ${OSS_HUB_REHEARSAL_HOST:-} == 1 && $(uname -s) == Linux && $(hostname) == colima-oss-edge && $EUID == 0 && ! -e /var/lib/jenkins && ! -e /var/lib/oss-hub && ! -e /etc/oss-hub ]] || {
  echo 'Refusing rehearsal outside a fresh, explicitly opted-in colima-oss-edge VM' >&2
  exit 1
}
unset DOCKER_HOST DOCKER_CONTEXT
export DOCKER_HOST=unix:///var/run/docker.sock
[[ -z $(docker ps -aq) ]] || { echo 'Rehearsal requires an empty local Docker daemon' >&2; exit 1; }
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y apache2-utils jq nodejs curl ca-certificates

root=/var/lib/oss-hub
work=$root/rehearsal
edge=$root/edge
runtime=$root/runtime
origin=origin.jnu-oss-hub.com
cert=$edge/letsencrypt/live/$origin
initial_cert=$work/initial-cert
mkdir -p "$work" "$cert" "$initial_cert" "$edge"/{bin,www} "$runtime"/{nginx,locks,cleanup/pending.d} "$root/secrets" "$work/backups/objects"
export OSS_HUB_NGINX_CONF_DIR=$runtime/nginx OSS_HUB_ENV_FILE=$work/compose.env
export SECRETS_DIR=$root/secrets RELEASE_SOURCE=$work/source
export R2_STORAGE_ACCESS_KEY_ID=rehearsal R2_STORAGE_SECRET_ACCESS_KEY=rehearsal
export SUBMISSION_FILE_S3_ACCESS_KEY_ID=$R2_STORAGE_ACCESS_KEY_ID SUBMISSION_FILE_S3_SECRET_ACCESS_KEY=$R2_STORAGE_SECRET_ACCESS_KEY
export GITHUB_COLLECTION_APP_PRIVATE_KEY_SOURCE=$SECRETS_DIR/current/collection.pem GITHUB_OPERATIONS_APP_PRIVATE_KEY_SOURCE=$SECRETS_DIR/current/operations.pem
export NO_PROXY='*' no_proxy='*'
printf '127.0.0.1 %s\n' "$origin" >> /etc/hosts
openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj "/CN=$origin" \
  -addext "subjectAltName=DNS:$origin,DNS:localhost" -keyout "$cert/privkey.pem" -out "$cert/fullchain.pem"
chmod 600 "$cert/privkey.pem"
cp -p "$cert/"*.pem "$initial_cert/"
install -m 644 "$cert/fullchain.pem" /usr/local/share/ca-certificates/oss-hub-rehearsal.crt
update-ca-certificates
mkdir -p "$work/rotated-cert"
openssl req -x509 -newkey rsa:2048 -nodes -days 7 -subj "/CN=$origin" \
  -addext "subjectAltName=DNS:$origin" -keyout "$work/rotated-cert/privkey.pem" -out "$work/rotated-cert/fullchain.pem"
chmod 600 "$work/rotated-cert/privkey.pem"
install -m 644 "$work/rotated-cert/fullchain.pem" /usr/local/share/ca-certificates/oss-hub-rehearsal-rotated.crt
update-ca-certificates
cat "$cert/fullchain.pem" "$work/rotated-cert/fullchain.pem" > "$work/probe-ca.pem"
export NODE_EXTRA_CA_CERTS=$work/probe-ca.pem
htpasswd -bcB "$edge/oss-hub-origin.htpasswd" rehearsal rehearsal
chmod 644 "$edge/oss-hub-origin.htpasswd"
printf 'user = "rehearsal:rehearsal"\n' > "$edge/origin-health.curl"
chmod 600 "$edge/origin-health.curl"
install -m 755 deploy/edge/reload.sh "$edge/bin/edge-reload"
cat > "$OSS_HUB_ENV_FILE" <<'EOF'
POSTGRES_USER=rehearsal
POSTGRES_PASSWORD=rehearsal
POSTGRES_DB=rehearsal
DATABASE_URL=postgresql://rehearsal:rehearsal@postgres:5432/rehearsal
SESSION_SECRET=rehearsal
FRONTEND_URL=https://localhost:18443
GITHUB_OAUTH_CLIENT_ID=rehearsal
GITHUB_OAUTH_CLIENT_SECRET=rehearsal
GITHUB_COLLECTION_APP_ID=1
GITHUB_OPERATIONS_APP_ID=2
GITHUB_APP_ORG=rehearsal
SUBMISSION_FILE_STORAGE_MODE=s3
SUBMISSION_FILE_S3_ENDPOINT=https://rehearsal.invalid
SUBMISSION_FILE_S3_REGION=auto
SUBMISSION_FILE_S3_BUCKET=rehearsal
SUBMISSION_FILE_S3_FORCE_PATH_STYLE=true
MAIL_MODE=dry-run
EOF

# Model only backend responses required by the real smoke checks; the request
# still crosses actual nginx (including the multipart upload limit).
mkdir -p "$work/backend"
cat > "$work/backend/server.cjs" <<'EOF'
const http = require('node:http');
http.createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    if (req.url === '/api/v1/health') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ status: 'ok', version: process.env.REHEARSAL_TAG }));
    } else {
      res.writeHead(req.method === 'POST' || req.url === '/api/v1/submission-files/1' ? 401 : 404).end();
    }
  });
}).listen(4000, '0.0.0.0');
EOF
cat > "$work/backend/Dockerfile" <<'EOF'
FROM node:22-bookworm
ARG TAG
ENV REHEARSAL_TAG=$TAG
WORKDIR /app
COPY server.cjs .
CMD ["node", "server.cjs"]
EOF

# Substitute only the external frontend. It forwards real API requests to the
# local TLS origin, and supplies the root page and ingress authentication.
cat > "$work/frontend.cjs" <<'EOF'
const fs = require('node:fs');
const https = require('node:https');
const [origin, certificate, key, failRoot] = process.argv.slice(2);
https.createServer({ cert: fs.readFileSync(certificate), key: fs.readFileSync(key) }, (req, res) => {
  if (req.url === '/') {
    if (fs.existsSync(failRoot)) {
      fs.unlinkSync(failRoot);
      return res.writeHead(418).end('Injected rehearsal smoke failure');
    }
    return res.end('Rehearsal frontend');
  }
  const upstream = https.request(`https://${origin}${req.url}`, {
    method: req.method,
    headers: { ...req.headers, host: origin, authorization: 'Basic ' + Buffer.from('rehearsal:rehearsal').toString('base64'), 'x-vercel-forwarded-for': '192.0.2.2' },
  }, reply => { res.writeHead(reply.statusCode, reply.headers); reply.pipe(res); });
  upstream.on('error', () => res.writeHead(502).end());
  req.pipe(upstream);
}).listen(18443, '::1');
EOF
node "$work/frontend.cjs" "$origin" "$cert/fullchain.pem" "$cert/privkey.pem" "$work/fail-frontend-once" &
frontend_pid=$!
probe_pids=()
trap 'for pid in "${probe_pids[@]}" "$frontend_pid"; do kill "$pid" 2>/dev/null || :; done' EXIT

# Fixture trees (no commits) provide independent git SHA identities for the
# real state capture.
git init -q "$RELEASE_SOURCE"
for i in 0 1 2 3 4; do
  tag=v0.0.$i
  snapshot=$work/$tag
  mkdir -p "$snapshot/deploy/nginx" "$SECRETS_DIR/$tag" "$RELEASE_SOURCE/deploy/nginx"
  cp compose.yml "$snapshot/"
  cp deploy/nginx/*.conf "$snapshot/deploy/nginx/"
  rm -f "$RELEASE_SOURCE/deploy/nginx/"*.conf
  cp "$snapshot/compose.yml" "$RELEASE_SOURCE/"
  cp "$snapshot/deploy/nginx/"*.conf "$RELEASE_SOURCE/deploy/nginx/"
  printf '%s\n' "$tag" > "$RELEASE_SOURCE/rehearsal-release"
  git -C "$RELEASE_SOURCE" add -A
  git -C "$RELEASE_SOURCE" write-tree > "$snapshot/sha"
  docker build --quiet --build-arg TAG="$tag" --label "org.opencontainers.image.version=$tag" \
    --label "org.opencontainers.image.revision=$(<"$snapshot/sha")" -t "oss-hub-backend:$tag" "$work/backend"
  for role in collection operations; do printf 'dummy %s %s\n' "$tag" "$role" > "$SECRETS_DIR/$tag/$role.pem"; done
done

jenkins_image=jenkins/jenkins:lts-jdk21
jenkins_volume=$(docker volume create)
docker run --rm -v "$jenkins_volume:/var/jenkins_home" --entrypoint jenkins-plugin-cli "$jenkins_image" \
  --plugin-download-directory /var/jenkins_home/plugins --plugins generic-webhook-trigger workflow-aggregator email-ext filesystem_scm
docker run -d --name rehearsal-mailpit --network host axllent/mailpit:v1.27.4 \
  --listen 127.0.0.1:8025 --smtp 127.0.0.1:1025
mkdir -p "$work/jenkins" "$work/jenkins-signal"
chmod 755 "$root" "$work"
chown 1000:1000 "$work/jenkins-signal"
cat > "$work/jenkins/config.xml" <<'EOF'
<project>
  <description>Disposable Linux edge rehearsal</description>
  <actions/><keepDependencies>false</keepDependencies><properties/><scm class="hudson.scm.NullSCM"/>
  <canRoam>true</canRoam><disabled>false</disabled><blockBuildWhenDownstreamBuilding>false</blockBuildWhenDownstreamBuilding>
  <blockBuildWhenUpstreamBuilding>false</blockBuildWhenUpstreamBuilding>
  <triggers><org.jenkinsci.plugins.gwt.GenericTrigger><spec/><genericVariables/><genericRequestVariables/>
  <genericHeaderVariables/><token>rehearsal-token</token><causeString>Rehearsal webhook</causeString></org.jenkinsci.plugins.gwt.GenericTrigger></triggers>
  <concurrentBuild>false</concurrentBuild><builders><hudson.tasks.Shell><command>echo rehearsal</command></hudson.tasks.Shell></builders>
  <publishers/><buildWrappers/>
</project>
EOF
cat > "$work/jenkins/email.xml" <<'EOF'
<hudson.plugins.emailext.ExtendedEmailPublisherDescriptor>
  <mailAccount><smtpHost>127.0.0.1</smtpHost><smtpPort>1025</smtpPort></mailAccount>
  <recipientList>edge-watch@example.invalid</recipientList>
</hudson.plugins.emailext.ExtendedEmailPublisherDescriptor>
EOF
mkdir -p "$work/watch-source/deploy/edge" "$work/watch-workspace"
chmod 755 "$work/watch-source" "$work/watch-source/deploy" "$work/watch-source/deploy/edge"
chown 1000:1000 "$work/watch-workspace"
install -m 644 Jenkinsfile.edge-watch "$work/watch-source/"
install -m 755 deploy/edge/edge-watch.sh "$work/watch-source/deploy/edge/"
# Use local file SCM only inside this disposable, loopback-bound controller.
cat > "$work/jenkins/watch.xml" <<'EOF'
<flow-definition plugin="workflow-job">
  <definition class="org.jenkinsci.plugins.workflow.cps.CpsScmFlowDefinition" plugin="workflow-cps">
    <scm class="hudson.plugins.filesystem_scm.FSSCM" plugin="filesystem_scm"><path>/watch-source</path></scm>
    <scriptPath>Jenkinsfile.edge-watch</scriptPath>
    <lightweight>false</lightweight>
  </definition>
</flow-definition>
EOF
cat > "$work/jenkins/label.groovy" <<'EOF'
jenkins.model.Jenkins.get().setLabelString('oss-hub-production')
EOF
chmod 755 "$work/jenkins"
docker run --rm -v "$jenkins_volume:/var/jenkins_home" -v "$work/jenkins:/fixture:ro" --entrypoint sh "$jenkins_image" \
  -ec 'mkdir -p /var/jenkins_home/jobs/rehearsal; cp /fixture/config.xml /var/jenkins_home/jobs/rehearsal/config.xml
    cp /fixture/email.xml "/var/jenkins_home/hudson.plugins.emailext.ExtendedEmailPublisher.xml"
    mkdir -p /var/jenkins_home/init.groovy.d
    cp /fixture/label.groovy /var/jenkins_home/init.groovy.d/
    mkdir -p /var/jenkins_home/jobs/watch
    cp /fixture/watch.xml /var/jenkins_home/jobs/watch/config.xml'
docker run -d --name rehearsal-jenkins --network host -v "$jenkins_volume:/var/jenkins_home" \
  -v "$work/jenkins-signal:/rehearsal" \
  -v "$work/watch-source:/watch-source:ro" -v "$work/watch-workspace:/var/lib/oss-hub" \
  -e EDGE_WATCH_RENEW_FAILED=/rehearsal/renew.failed -e EDGE_WATCH_LAST_OK=/rehearsal/last-ok \
  -e JAVA_OPTS=-Djenkins.install.runSetupWizard=false "$jenkins_image" --httpListenAddress=127.0.0.1
for ((attempt=0; attempt<90; attempt++)); do
  if curl -fsS http://127.0.0.1:8080/job/rehearsal/api/json > /dev/null; then break; fi
  sleep 1
done
curl -fsS http://127.0.0.1:8080/job/rehearsal/api/json | jq -e '.name == "rehearsal"'
jenkins=http://127.0.0.1:8080
jenkins_build() {
  local job=$1 crumb cookie=$work/jenkins-cookie
  local headers=()
  if crumb=$(curl -fsS -c "$cookie" "$jenkins/crumbIssuer/api/json"); then
    headers=(-b "$cookie" -H "$(jq -r '.crumbRequestField + ": " + .crumb' <<< "$crumb")")
  fi
  curl -fsS "${headers[@]}" -X POST -D - -o /dev/null "$jenkins/job/$job/build" |
    tr -d '\r' | awk 'tolower($1)=="location:" {sub("/$", "", $2); sub(".*/", "", $2); print $2}'
}
jenkins_result() {
  local job=$1 queue=$2 expected=$3 attempt build
  for ((attempt=0; attempt<30; attempt++)); do
    if build=$(curl -fs "$jenkins/job/$job/lastBuild/api/json" |
        jq -er --argjson queue "$queue" --arg result "$expected" 'select(.queueId == $queue and .result == $result) | .number'); then
      printf '%s\n' "$build"
      return
    fi
    sleep 1
  done
  curl -fsS "$jenkins/job/$job/lastBuild/consoleText" >&2 || :
  return 1
}
compose() { docker compose -p oss-hub -f "$1" --env-file "$OSS_HUB_ENV_FILE" "${@:2}"; }
ln -s "$SECRETS_DIR/v0.0.0" "$SECRETS_DIR/current"
cp "$work/v0.0.0/deploy/nginx/"*.conf "$OSS_HUB_NGINX_CONF_DIR/"
printf 'upstream oss_hub_backend { server oss-hub-backend-1:4000; }\n' > "$OSS_HUB_NGINX_CONF_DIR/upstream.conf"
export IMAGE_TAG=v0.0.0
install -m 644 deploy/jenkins-bridge/*.{service,socket} /etc/systemd/system/
systemctl daemon-reload
systemctl start oss-hub-jenkins-bridge.socket
node deploy/edge/check-edge-subnet.mjs
compose "$work/$IMAGE_TAG/compose.yml" up -d --wait postgres backend nginx certbot

url=https://$origin
health=/api/v1/health
probe_header='X-Vercel-Forwarded-For: 192.0.2.1'
webhook() {
  local name=$1 queue previous build
  previous=$(curl -fsS http://127.0.0.1:8080/job/rehearsal/api/json | jq -r '.lastBuild.number // 0')
  queue=$(curl -fsS -H 'X-GitHub-Event: push' -H "X-GitHub-Delivery: rehearsal-$name" \
    -H 'Content-Type: application/json' -d '{"ref":"refs/heads/main"}' "$url/hooks/jenkins?token=rehearsal-token" |
    tee "$work/webhook-$name.json" | jq -er '.jobs.rehearsal.id')
  for ((attempt=0; attempt<30; attempt++)); do
    if build=$(curl -fs http://127.0.0.1:8080/job/rehearsal/lastBuild/api/json | jq -er --argjson q "$queue" --argjson p "$previous" 'select(.queueId == $q and .number > $p and .result == "SUCCESS") | .number'); then
      printf 'WEBHOOK_PASS phase=%s queue_id=%s build_id=%s\n' "$name" "$queue" "$build"
      return
    fi
    sleep 1
  done
  echo "WEBHOOK_FAIL phase=$name queue_id=$queue" >&2
  return 1
}
start_probes() {
  local phase=$1 version=$2
  OSS_HUB_PROBE_BASIC_AUTH=rehearsal:rehearsal node deploy/checks/health-probe.mjs \
    --url "$url$health" --header "$probe_header" --out "$work/$phase-public.jsonl" --expect-version "$version" &
  probe_pids=("$!")
  node deploy/checks/health-probe.mjs --url "http://127.0.0.1:8081$health" --header "$probe_header" \
    --out "$work/$phase-internal.jsonl" --expect-version "$version" &
  probe_pids+=("$!")
  sleep 2
}
stop_probes() {
  local phase=$1 version=$2 max_gap=$3 pid route
  for pid in "${probe_pids[@]}"; do kill -TERM "$pid"; done
  for pid in "${probe_pids[@]}"; do wait "$pid" || :; done
  probe_pids=()
  for route in public internal; do
    jq -se --arg phase "$phase" --arg route "$route" --arg version "$version" --argjson max "$max_gap" '
      sort_by(.seq) as $samples | [$samples[] | select(.ok | not)] as $failures |
      {phase:$phase, route:$route, total:length, failures:($failures|length),
       first: $samples[0], last: $samples[-1],
       outageUpperBoundSeconds: ([range(1; ($samples|length)) as $i | select($samples[$i].ok) |
         $i - ([range(0;$i) as $j | select($samples[$j].ok) | $j] | last // 0) |
         select(. > 1) * 0.5] | max // 0)} |
      if .total > 4 and .first.ok and .last.ok and .last.version == $version and
        (if $max == 0 then .failures == 0 else .outageUpperBoundSeconds < $max end) then . else ., false end
    ' "$work/$phase-$route.jsonl"
  done
}

state() {
  local tag=$1
  node deploy/jenkins/probe-release-state.mjs "$tag" "$(<"$work/$tag/sha")" \
    --capture "$RELEASE_SOURCE" "$SECRETS_DIR" "$work/$tag/keys.json" > "$work/$tag/state.json"
}
activation_env() {
  local i=$1
  export RELEASE_TAG=v0.0.$i PREVIOUS_STATE=$work/v0.0.$((i - 1))/state.json
  export PREVIOUS_KEY_IDENTITY=${PREVIOUS_STATE%/*}/keys.json STAGED_KEY_GENERATION=$SECRETS_DIR/$RELEASE_TAG
  export CANDIDATE_COMPOSE=$work/$RELEASE_TAG/compose.yml RELEASE_SHA
  RELEASE_SHA=$(<"$work/$RELEASE_TAG/sha")
}
edge_inventory() {
  local service id
  for service in nginx certbot; do
    id=$(docker ps -aq --no-trunc --filter label=com.docker.compose.project=oss-hub --filter "label=com.docker.compose.service=$service")
    docker inspect -f '{{.Id}} {{index .Config.Labels "com.docker.compose.config-hash"}}' "$id"
    IMAGE_TAG=$RELEASE_TAG compose "$CANDIDATE_COMPOSE" config --hash "$service"
  done
}
stable_bind_inventory() {
  sha256sum "$OSS_HUB_NGINX_CONF_DIR/"*.conf
  stat -c '%y %n' "$OSS_HUB_NGINX_CONF_DIR/"*.conf
  docker ps -q --no-trunc --filter label=com.docker.compose.project=oss-hub --filter label=com.docker.compose.service=nginx
}
isolation() {
  local phase=$1 network
  curl -fsS http://127.0.0.1:8080/job/rehearsal/api/json > /dev/null
  for network in bridge oss-hub_default rehearsal-non-edge; do
    docker run --rm --network "$network" "oss-hub-backend:$IMAGE_TAG" sh -ec '
      for port in 18080 8080; do
        rc=0
        curl -sS --max-time 2 -o /dev/null "http://172.17.0.1:$port/login" || rc=$?
        case "$rc" in 7|28) ;; *) exit 9;; esac
      done
    '
    printf 'ISOLATION_PASS phase=%s network=%s ports=18080,8080\n' "$phase" "$network"
  done
}

docker network create rehearsal-non-edge
webhook compose
isolation compose
state v0.0.0
activation_env 1
stable_bind_inventory > "$work/preflight.before"
bash deploy/jenkins/activate-release.sh --preflight
mkdir -p "$work/invalid/deploy/nginx"
cp "$CANDIDATE_COMPOSE" "$work/invalid/compose.yml"
cp "${CANDIDATE_COMPOSE%/*}/deploy/nginx/"*.conf "$work/invalid/deploy/nginx/"
printf 'invalid_directive;\n' >> "$work/invalid/deploy/nginx/nginx.conf"
if CANDIDATE_COMPOSE=$work/invalid/compose.yml bash deploy/jenkins/activate-release.sh --preflight > "$work/preflight.invalid" 2>&1; then
  echo 'Invalid nginx config passed preflight' >&2
  exit 1
fi
grep 'EDGE_NGINX_PRECHECK_FAILED' "$work/preflight.invalid"
stable_bind_inventory > "$work/preflight.after"
cmp "$work/preflight.before" "$work/preflight.after"
echo 'PREFLIGHT_ISOLATION_PASS content+mtime+container'
edge_inventory | tee "$work/edge-baseline"
bash deploy/jenkins/activate-release.sh
state "$RELEASE_TAG"

nginx_id=$(docker ps -q --filter label=com.docker.compose.project=oss-hub --filter label=com.docker.compose.service=nginx)
serving_fingerprint() {
  timeout 5 openssl s_client -connect 127.0.0.1:443 -servername "$origin" -verify_return_error </dev/null 2>/dev/null |
    openssl x509 -noout -fingerprint -sha256
}
cert_before=$(serving_fingerprint)
install -m 644 "$work/rotated-cert/fullchain.pem" "$cert/.fullchain.next"
install -m 600 "$work/rotated-cert/privkey.pem" "$cert/.privkey.next"
mv -f "$cert/.fullchain.next" "$cert/fullchain.pem"
mv -f "$cert/.privkey.next" "$cert/privkey.pem"
docker exec "$nginx_id" /usr/local/bin/edge-reload
cert_after=$(serving_fingerprint)
[[ "$cert_before" != "$cert_after" && "$cert_after" == "$(openssl x509 -in "$cert/fullchain.pem" -noout -fingerprint -sha256)" ]]
printf 'CERT_ROTATION_PASS before=%s after=%s\n' "$cert_before" "$cert_after"
install -m 644 "$runtime/locks/last-ok" "$work/jenkins-signal/last-ok"
test ! -e "$edge/letsencrypt/renew.failed"
watch_queue=$(jenkins_build watch)
watch_build=$(jenkins_result watch "$watch_queue" FAILURE)
curl -fsS "$jenkins/job/watch/$watch_build/consoleText" > "$work/watch.log"
[[ $(grep '^EDGE_WATCH_ALERT ' "$work/watch.log") == 'EDGE_WATCH_ALERT served certificate expires within 21 days' ]]
grep -F "EDGE_CERT " "$work/watch.log" | grep -F "${cert_after#*=}"
grep '^EDGE_WATCH_ALERT ' "$work/watch.log"
for ((attempt=0; attempt<20; attempt++)); do
  if mail_id=$(curl -fsS http://127.0.0.1:8025/api/v1/messages |
      jq -er --arg suffix " #$watch_build" '.messages[] | select((.Subject | startswith("[oss-hub] edge ") and endswith($suffix)) and any(.To[]; .Address == "edge-watch@example.invalid")) | .ID'); then break; fi
  sleep 1
done
test -n "$mail_id"
curl -fsS "http://127.0.0.1:8025/api/v1/message/$mail_id" | jq -e --arg build "$watch_build" '.Text | contains("EDGE_WATCH_ALERT") and contains("Job: watch #" + $build)' >/dev/null
printf 'EMAIL_EXT_PASS queue_id=%s build_id=%s message_id=%s\n' "$watch_queue" "$watch_build" "$mail_id"
docker inspect --format '{{.Name}} {{json .Mounts}}' "$nginx_id" "$(docker ps -q --filter label=com.docker.compose.service=certbot)"
CHECK_EDGE_CERTIFICATE=1 PUBLIC_ORIGIN=https://localhost:18443 bash deploy/jenkins/smoke-release.sh > "$work/smoke-short.log" 2>&1
grep 'CERT_EXPIRY_WARNING' "$work/smoke-short.log"
grep 'RELEASE_SMOKE=ok' "$work/smoke-short.log"
mkdir "$work/expired"
openssl req -new -newkey rsa:2048 -nodes -subj "/CN=$origin" \
  -keyout "$work/expired/privkey.pem" -out "$work/expired/request.pem"
printf 'subjectAltName=DNS:%s\n' "$origin" > "$work/expired/extensions"
openssl x509 -req -days -1 -in "$work/expired/request.pem" -CA "$initial_cert/fullchain.pem" \
  -CAkey "$initial_cert/privkey.pem" -CAserial "$work/expired/serial" -CAcreateserial \
  -extfile "$work/expired/extensions" -out "$work/expired/fullchain.pem"
load_fixture_cert() {
  install -m 644 "$1/fullchain.pem" "$cert/.fullchain.next"
  install -m 600 "$1/privkey.pem" "$cert/.privkey.next"
  mv -f "$cert/.fullchain.next" "$cert/fullchain.pem"
  mv -f "$cert/.privkey.next" "$cert/privkey.pem"
  docker exec "$nginx_id" nginx -s reload
}
load_fixture_cert "$work/expired"
expired_fp=$(openssl x509 -in "$work/expired/fullchain.pem" -noout -fingerprint -sha256)
for ((attempt=0; attempt<15; attempt++)); do
  actual_fp=$(timeout 5 openssl s_client -connect 127.0.0.1:443 -servername "$origin" </dev/null 2>/dev/null |
    openssl x509 -noout -fingerprint -sha256) || continue
  if [[ "$actual_fp" == "$expired_fp" ]]; then break; fi
  sleep 1
done
[[ "$actual_fp" == "$expired_fp" ]]
if CHECK_EDGE_CERTIFICATE=1 PUBLIC_ORIGIN=https://localhost:18443 bash deploy/jenkins/smoke-release.sh > "$work/smoke-expired.log" 2>&1; then
  echo 'Expired serving certificate passed smoke' >&2
  exit 1
fi
grep 'invalid or mismatched serving certificate' "$work/smoke-expired.log"
load_fixture_cert "$work/rotated-cert"
for ((attempt=0; attempt<15; attempt++)); do
  if [[ $(serving_fingerprint) == "$cert_after" ]]; then break; fi
  sleep 1
done
[[ $(serving_fingerprint) == "$cert_after" ]]
printf 'CERT_SMOKE_PASS short_days=7 expired_fingerprint=%s\n' "$expired_fp"

for i in 2 3; do
  activation_env "$i"
  phase=ordinary-$i
  start_probes "$phase" "$RELEASE_TAG"
  # Hold the same inode, start both contenders, confirm the reload marker has
  # not advanced while locked, then let both real code paths finish.
  exec 7>>"$runtime/locks/edge.lock"
  flock -x 7
  rm -f "$runtime/locks/last-ok"
  bash deploy/jenkins/activate-release.sh 7>&- > "$work/$phase-activation.log" 2>&1 & activation=$!
  for ((attempt=0; attempt<30; attempt++)); do
    if pgrep -P "$activation" -x flock > /dev/null; then break; fi
    kill -0 "$activation"
    sleep 1
  done
  pgrep -P "$activation" -x flock > /dev/null
  docker exec "$nginx_id" /usr/local/bin/edge-reload 7>&- & reload=$!
  sleep 2
  kill -0 "$reload" "$activation"
  test ! -e "$runtime/locks/last-ok"
  flock -u 7
  exec 7>&-
  activation_status=0
  wait "$activation" || activation_status=$?
  cat "$work/$phase-activation.log"
  [[ "$activation_status" == 0 ]]
  grep -q 'CERT_EXPIRY_WARNING' "$work/$phase-activation.log"
  wait "$reload"
  test -s "$runtime/locks/last-ok"
  printf 'LOCK_CONTENTION_PASS phase=%s\n' "$phase"
  sleep 2
  stop_probes "$phase" "$RELEASE_TAG" 0
  edge_inventory | tee "$work/$phase-inventory"
  cmp "$work/edge-baseline" "$work/$phase-inventory"
  state "$RELEASE_TAG"
done

activation_env 4
touch "$work/fail-frontend-once"
recovery_status=0
bash deploy/jenkins/activate-release.sh > "$work/short-cert-recovery.log" 2>&1 || recovery_status=$?
cat "$work/short-cert-recovery.log"
[[ "$recovery_status" == 1 && ! -e "$work/fail-frontend-once" ]]
grep -q 'actual=418' "$work/short-cert-recovery.log"
grep -q 'RECOVERY=ok' "$work/short-cert-recovery.log"
[[ $(grep -c 'CERT_EXPIRY_WARNING' "$work/short-cert-recovery.log") == 2 ]]
node deploy/jenkins/probe-release-state.mjs v0.0.3 "$(<"$work/v0.0.3/sha")" --verify "$PREVIOUS_STATE" "$SECRETS_DIR"
echo 'SHORT_CERT_RECOVERY_PASS'
activation_env 3

jq -n --arg tag "$RELEASE_TAG" --arg sha "$RELEASE_SHA" --arg id "$(jq -r .imageId "$work/$RELEASE_TAG/state.json")" \
  --arg previous "$(jq -r .tag "$PREVIOUS_STATE")" --arg old_id "$(jq -r .imageId "$PREVIOUS_STATE")" \
  '{tag:$tag,sha:$sha,imageId:$id,prevTag:$previous,prevImageId:$old_id,userConsolidation:"ordinary"}' > "$runtime/cleanup/pending.d/$RELEASE_TAG.json"
BACKUP_DIR=$work/backups BACKUP_RETENTION_N=2 BUILD_CACHE_MAX_SPACE=10GB bash deploy/jenkins/cleanup-retention.sh
previous=$(jq -er .tag "$PREVIOUS_STATE")
pin=$(jq -er .imageId "$PREVIOUS_STATE")
[[ $(docker image inspect -f '{{.Id}}' "oss-hub-backend:$previous") == "$pin" ]]
if docker image inspect oss-hub-backend:v0.0.4 >/dev/null 2>&1; then
  echo 'Failed release image survived cleanup' >&2
  exit 1
fi
printf 'REHEARSAL_PASS evidence=%s\n' "$work"
