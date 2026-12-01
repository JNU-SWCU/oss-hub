#!/usr/bin/env bash
# Run once as root inside a fresh colima `oss-edge` VM, never on a shared daemon:
#   sudo OSS_HUB_REHEARSAL_HOST=1 bash deploy/edge/linux-rehearsal.sh <legacy-git-ref>
# The checkout must contain the working-tree candidate and the legacy Git objects.
# Requires Ubuntu apt, Docker Compose, outbound package/image/plugin downloads.
# Intentionally leaves the rollback state, probe JSONL and fixtures for inspection.
set -euo pipefail

[[ ${OSS_HUB_REHEARSAL_HOST:-} == 1 && $(uname -s) == Linux && $(hostname) == colima-oss-edge && $EUID == 0 && ! -e /var/lib/jenkins && ! -e /var/lib/oss-hub && ! -e /etc/oss-hub ]] || {
  echo 'Refusing rehearsal outside a fresh, explicitly opted-in colima-oss-edge VM' >&2
  exit 1
}
unset DOCKER_HOST DOCKER_CONTEXT
export DOCKER_HOST=unix:///var/run/docker.sock
[[ -z $(docker ps -aq) ]] || { echo 'Rehearsal requires an empty local Docker daemon' >&2; exit 1; }
legacy=${1:?legacy Git ref required}
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
git cat-file -e "$legacy:deploy/host-nginx/oss-hub.conf"
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y nginx apache2-utils jq nodejs conntrack curl ca-certificates

root=/var/lib/oss-hub
work=$root/rehearsal
edge=$root/edge
runtime=$root/runtime
origin=origin.jnu-oss-hub.com
cert=$edge/letsencrypt/live/$origin
host_cert=/etc/letsencrypt/live/$origin
mkdir -p "$work" "$cert" "$host_cert" "$edge"/{bin,www} "$runtime"/{nginx,locks,cleanup/pending.d} "$root/secrets" "$work/backups/objects"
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
cp -p "$cert/"*.pem "$host_cert/"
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
install -m 644 "$edge/oss-hub-origin.htpasswd" /etc/nginx/oss-hub-origin.htpasswd
printf 'user = "rehearsal:rehearsal"\n' > "$edge/origin-health.curl"
chmod 600 "$edge/origin-health.curl"
install -m 755 deploy/edge/reload.sh "$edge/bin/edge-reload"
rm -f /etc/nginx/sites-enabled/default
git show "$legacy:deploy/host-nginx/oss-hub.conf" > /etc/nginx/conf.d/oss-hub.conf
# Ubuntu 24.04 ships nginx 1.24, before the standalone http2 directive.
if [[ $(nginx -v 2>&1) == *nginx/1.24.* ]]; then
  sed -i -e '/^[[:space:]]*http2 on;$/d' -e 's/443 ssl;/443 ssl http2;/' /etc/nginx/conf.d/oss-hub.conf
fi
nginx -t
systemctl enable --now nginx
systemctl reload nginx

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
# real state capture and migration guards. Legacy files come from the supplied ref.
git init -q "$RELEASE_SOURCE"
for i in 0 1 2 3 4 5; do
  tag=v0.0.$i
  snapshot=$work/$tag
  mkdir -p "$snapshot/deploy/nginx" "$SECRETS_DIR/$tag" "$RELEASE_SOURCE/deploy/nginx"
  if ((i == 0)); then
    git archive "$legacy" compose.yml deploy/nginx | tar -x -C "$snapshot"
  else
    cp compose.yml "$snapshot/"
    cp deploy/nginx/*.conf "$snapshot/deploy/nginx/"
  fi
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
  --plugin-download-directory /var/jenkins_home/plugins --plugins generic-webhook-trigger lockable-resources workflow-aggregator email-ext filesystem_scm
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
pipeline_job() {
  local name=$1
  {
    printf '<flow-definition plugin="workflow-job"><definition class="org.jenkinsci.plugins.workflow.cps.CpsFlowDefinition" plugin="workflow-cps"><script><![CDATA[\n'
    cat
    printf ']]></script><sandbox>true</sandbox></definition></flow-definition>\n'
  } > "$work/jenkins/$name.xml"
}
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
for job in admitted-activation manual-rollback; do
  pipeline_job "$job" <<EOF
node {
  lock(resource: 'oss-hub-host') {
    timeout(time: 8, unit: 'MINUTES') {
      sh 'touch /rehearsal/$job.admitted; until test -f /rehearsal/$job.status; do sleep 1; done; exit \$(cat /rehearsal/$job.status)'
    }
  }
}
EOF
done
chmod 755 "$work/jenkins"
docker run --rm -v "$jenkins_volume:/var/jenkins_home" -v "$work/jenkins:/fixture:ro" --entrypoint sh "$jenkins_image" \
  -ec 'mkdir -p /var/jenkins_home/jobs/rehearsal; cp /fixture/config.xml /var/jenkins_home/jobs/rehearsal/config.xml
    cp /fixture/email.xml "/var/jenkins_home/hudson.plugins.emailext.ExtendedEmailPublisher.xml"
    mkdir -p /var/jenkins_home/init.groovy.d
    cp /fixture/label.groovy /var/jenkins_home/init.groovy.d/
    for job in watch admitted-activation manual-rollback; do
      mkdir -p "/var/jenkins_home/jobs/$job"
      cp "/fixture/$job.xml" "/var/jenkins_home/jobs/$job/config.xml"
    done'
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
# The legacy production bind is already pinned to the live backend name.
printf 'upstream oss_hub_backend { server oss-hub-backend-1:4000; }\n' > "$OSS_HUB_NGINX_CONF_DIR/upstream.conf"
export IMAGE_TAG=v0.0.0
compose "$work/$IMAGE_TAG/compose.yml" up -d --wait postgres backend nginx
# Pre-fetch pinned edge images before taking the outage measurement.
IMAGE_TAG=v0.0.1 compose "$work/v0.0.1/compose.yml" pull nginx certbot
install -m 644 deploy/jenkins-bridge/*.{service,socket} /etc/systemd/system/
systemctl daemon-reload
systemctl start oss-hub-jenkins-bridge.socket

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

webhook legacy
docker network create rehearsal-non-edge
isolation legacy
state v0.0.0
activation_env 1
jq -n --arg p "$(jq -r .sha "$PREVIOUS_STATE")" --arg c "$RELEASE_SHA" '{previousSha:$p,candidateSha:$c}' > "$runtime/edge-handoff.approved"
chmod 600 "$runtime/edge-handoff.approved"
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
mkdir "$work/initial-fault-bin"
cat > "$work/initial-fault-bin/docker" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if [[ "$1" == compose && " $* " == *' up '* && " $* " == *' --force-recreate nginx certbot ' ]]; then
  /usr/bin/docker "${@:1:$#-2}" --no-start nginx certbot
  id=$(/usr/bin/docker ps -aq --filter label=com.docker.compose.project=oss-hub --filter label=com.docker.compose.service=nginx)
  [[ $(/usr/bin/docker inspect -f '{{.State.Running}}' "$id") == false ]]
  [[ -z $(ss -H -ltn '( sport = :80 or sport = :443 )') ]]
  printf 'INITIAL_HANDOFF_FAULT stopped_candidate=%s listeners=free\n' "$id" >&2
  exit 42
fi
exec /usr/bin/docker "$@"
EOF
chmod +x "$work/initial-fault-bin/docker"
start_probes initial-stopped-candidate v0.0.0
if PATH="$work/initial-fault-bin:$PATH" bash deploy/jenkins/activate-release.sh > "$work/initial-fault.log" 2>&1; then exit 1; fi
cat "$work/initial-fault.log"
grep '^INITIAL_HANDOFF_FAULT ' "$work/initial-fault.log"
grep -q 'RECOVERY=ok' "$work/initial-fault.log"
initial_record=$(<"$runtime/edge-handoff-active")
initial_bundle=$(jq -er .bundle "$initial_record")
[[ $(<"$initial_bundle/rollback-phase") == complete && ! -e "$initial_bundle/transfer-attempt" ]]
sleep 2
stop_probes initial-stopped-candidate v0.0.0 90
node deploy/jenkins/probe-release-state.mjs v0.0.0 "$(<"$work/v0.0.0/sha")" --verify "$PREVIOUS_STATE" "$SECRETS_DIR"
webhook initial-stopped-candidate
rm -- "$runtime/deploy-hold"
start_probes handoff "$RELEASE_TAG"
bash deploy/jenkins/activate-release.sh
sleep 2
stop_probes handoff "$RELEASE_TAG" 90
record=$(<"$runtime/edge-handoff-active")
edge_inventory | tee "$work/edge-baseline"
webhook compose
isolation compose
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
openssl x509 -req -days -1 -in "$work/expired/request.pem" -CA "$host_cert/fullchain.pem" \
  -CAkey "$host_cert/privkey.pem" -CAserial "$work/expired/serial" -CAcreateserial \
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
previous=$(jq -er .previous.tag "$record")
pin=$(jq -er .previous.imageId "$record")
[[ $(docker image inspect -f '{{.Id}}' "oss-hub-backend:$previous") == "$pin" ]]
activation_env 4
# Retention removed the intentionally failed v0.0.4 rehearsal image above.
docker build --quiet --build-arg TAG="$RELEASE_TAG" --label "org.opencontainers.image.version=$RELEASE_TAG" \
  --label "org.opencontainers.image.revision=$RELEASE_SHA" -t "oss-hub-backend:$RELEASE_TAG" "$work/backend"
signal=$work/jenkins-signal
wait_for_file() {
  local attempt
  for ((attempt=0; attempt<30; attempt++)); do
    if [[ -f "$1" ]]; then return; fi
    sleep 1
  done
  printf 'Timed out waiting for %s\n' "$1" >&2
  return 1
}
admitted_queue=$(jenkins_build admitted-activation)
[[ "$admitted_queue" =~ ^[0-9]+$ ]]
wait_for_file "$signal/admitted-activation.admitted"
exec 7>>"$runtime/locks/edge.lock"
flock -x 7
bash deploy/jenkins/activate-release.sh 7>&- > "$work/overlap-activation.log" 2>&1 & activation=$!
for ((attempt=0; attempt<30; attempt++)); do
  if pgrep -P "$activation" -x flock >/dev/null; then break; fi
  kill -0 "$activation"
  sleep 1
done
pgrep -P "$activation" -x flock >/dev/null
[[ $(readlink "$SECRETS_DIR/current") == "$STAGED_KEY_GENERATION" ]]
mapfile -t in_flight_backends < <(docker ps --quiet --filter label=com.docker.compose.project=oss-hub --filter label=com.docker.compose.service=backend)
[[ ${#in_flight_backends[@]} == 2 ]]
printf 'ADMISSION_OVERLAP_IN_FLIGHT generation=%s serving_and_staged_backends=%s\n' "$RELEASE_TAG" "${in_flight_backends[*]}"
rollback_queue=$(jenkins_build manual-rollback)
[[ "$rollback_queue" =~ ^[0-9]+$ ]]
for ((attempt=0; attempt<30; attempt++)); do
  if curl -fs "$jenkins/job/manual-rollback/lastBuild/consoleText" | grep -E 'oss-hub-host.*(not free|waiting for execution)'; then break; fi
  sleep 1
done
curl -fsS "$jenkins/job/manual-rollback/lastBuild/consoleText" | grep -E 'oss-hub-host.*(not free|waiting for execution)'
[[ ! -e "$signal/manual-rollback.admitted" && ! -e "$runtime/deploy-hold" ]]
flock -u 7
exec 7>&-
activation_status=0
wait "$activation" || activation_status=$?
cat "$work/overlap-activation.log"
[[ "$activation_status" == 0 ]]
state "$RELEASE_TAG"
printf '0\n' > "$signal/admitted-activation.status"
admitted_build=$(jenkins_result admitted-activation "$admitted_queue" SUCCESS)
wait_for_file "$signal/manual-rollback.admitted"
export OSS_HUB_JENKINS_HOST_LOCK=1

edge_id=$(docker inspect -f '{{.Id}}' "$nginx_id")
candidate_generation=$(readlink "$SECRETS_DIR/current")
sha256sum "$OSS_HUB_NGINX_CONF_DIR/"*.conf > "$work/before-fallback.sha"
test_docker=$(command -v docker)
mkdir "$work/fault-bin"
cat > "$work/fault-bin/docker" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if [[ "$1" == start && "$2" != "$REHEARSAL_EDGE_ID" && $("$REHEARSAL_DOCKER" inspect -f '{{index .Config.Labels "com.docker.compose.service"}}' "$2") == nginx ]]; then
  systemctl is-active --quiet nginx
  # Temporarily reserve the legacy bind only during its real Docker start.
  node -e 'require("node:net").createServer().listen(8081, "127.0.0.1", () => console.log("ready"))' > "$REHEARSAL_FAULT_READY" &
  child=$!
  trap 'kill "$child"; wait "$child" || :' EXIT
  until grep -qx ready "$REHEARSAL_FAULT_READY"; do kill -0 "$child"; sleep .1; done
  "$REHEARSAL_DOCKER" "$@"
else
  exec "$REHEARSAL_DOCKER" "$@"
fi
EOF
chmod +x "$work/fault-bin/docker"
check_fallback() {
  local phase=$1
  grep -q 'listener transfer failed; compose edge restored' "$work/$phase.log"
  [[ $(docker inspect -f '{{.State.Running}}' "$edge_id") == true ]]
  [[ $(readlink "$SECRETS_DIR/current") == "$candidate_generation" ]]
  sha256sum -c "$work/before-fallback.sha"
  node deploy/jenkins/probe-release-state.mjs "$RELEASE_TAG" "$RELEASE_SHA" --verify "$work/$RELEASE_TAG/state.json" "$SECRETS_DIR"
  sleep 2
  stop_probes "$phase" "$RELEASE_TAG" 90
  printf 'ROLLBACK_FALLBACK_PASS phase=%s edge_id=%s\n' "$phase" "$edge_id"
}
start_probes fallback-start "$RELEASE_TAG"
if PATH="$work/fault-bin:$PATH" REHEARSAL_EDGE_ID="$edge_id" REHEARSAL_DOCKER="$test_docker" REHEARSAL_FAULT_READY="$work/fault-ready" \
  bash deploy/edge/edge-rollback.sh "$record" > "$work/fallback-start.log" 2>&1; then exit 1; fi
cat "$work/fallback-start.log"
grep -q 'address already in use\|port is already allocated' "$work/fallback-start.log"
check_fallback fallback-start
rm -- "$work/fault-bin/docker"
bundle=$(jq -er .bundle "$record")
prior_attempt=$(<"$bundle/transfer-attempt")
rm -- "$runtime/deploy-hold"
activation_env 5
docker build --quiet --build-arg TAG="$RELEASE_TAG" --label "org.opencontainers.image.version=$RELEASE_TAG" \
  --label "org.opencontainers.image.revision=$RELEASE_SHA" -t "oss-hub-backend:$RELEASE_TAG" "$work/backend"
bash deploy/jenkins/activate-release.sh
state "$RELEASE_TAG"
candidate_generation=$(readlink "$SECRETS_DIR/current")
sha256sum "$OSS_HUB_NGINX_CONF_DIR/"*.conf > "$work/later-fallback.sha"
if cmp -s "$work/before-fallback.sha" "$work/later-fallback.sha"; then exit 1; fi
mv "$work/later-fallback.sha" "$work/before-fallback.sha"
cat > "$work/fault-bin/mv" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if [[ ${!#} == */rollback-phase && $(<"${@: -2:1}") == restored ]]; then
  /usr/bin/mv "$@"
  kill -KILL "$PPID"
else
  exec /usr/bin/mv "$@"
fi
EOF
chmod +x "$work/fault-bin/mv"
start_probes fallback-resumed "$RELEASE_TAG"
crash_status=0
PATH="$work/fault-bin:$PATH" bash deploy/edge/edge-rollback.sh "$record" > "$work/rollback-crash.log" 2>&1 || crash_status=$?
[[ "$crash_status" == 137 && $(<"$bundle/rollback-phase") == restored ]]
[[ $(docker inspect -f '{{.State.Running}}' "$edge_id") == false ]]
current_attempt=$(<"$bundle/transfer-attempt")
[[ "$current_attempt" != "$prior_attempt" && ! -e "$bundle/$prior_attempt" ]]
first_t2=$(<"$bundle/T2")
cp /etc/nginx/conf.d/oss-hub.conf "$work/host-nginx.conf"
sed -i 's/127\.0\.0\.1:8081/127.0.0.1:65534/g' /etc/nginx/conf.d/oss-hub.conf
cmp -s /etc/nginx/conf.d/oss-hub.conf "$work/host-nginx.conf" && exit 1
systemctl reload nginx
if bash deploy/edge/edge-rollback.sh "$record" > "$work/fallback-resumed.log" 2>&1; then exit 1; fi
grep -q 'resumed legacy authenticated TLS health deteriorated' "$work/fallback-resumed.log"
[[ $(<"$bundle/transfer-attempt") == "$current_attempt" && $(<"$bundle/T2") == "$first_t2" ]]
check_fallback fallback-resumed
printf 'ROLLBACK_RETRY_SNAPSHOT_PASS old_attempt=%s resumed_attempt=%s later_tag=%s first_t2=%s\n' "$prior_attempt" "$current_attempt" "$RELEASE_TAG" "$first_t2"
cp "$work/host-nginx.conf" /etc/nginx/conf.d/oss-hub.conf
start_probes fallback-free "$RELEASE_TAG"
crash_status=0
PATH="$work/fault-bin:$PATH" bash deploy/edge/edge-rollback.sh "$record" > "$work/rollback-crash-free.log" 2>&1 || crash_status=$?
[[ "$crash_status" == 137 && $(<"$bundle/rollback-phase") == restored ]]
free_attempt=$(<"$bundle/transfer-attempt")
systemctl stop nginx
[[ -z $(ss -H -ltn '( sport = :80 or sport = :443 )') ]]
if bash deploy/edge/edge-rollback.sh "$record" > "$work/fallback-free.log" 2>&1; then exit 1; fi
grep 'resumed legacy public listeners are free' "$work/fallback-free.log"
[[ $(<"$bundle/transfer-attempt") == "$free_attempt" && $(<"$bundle/T2") == "$first_t2" ]]
check_fallback fallback-free
sed -i 's/127\.0\.0\.1:8081/127.0.0.1:65534/g' /etc/nginx/conf.d/oss-hub.conf
start_probes fallback-serving "$RELEASE_TAG"
if bash deploy/edge/edge-rollback.sh "$record" > "$work/fallback-serving.log" 2>&1; then exit 1; fi
cp "$work/host-nginx.conf" /etc/nginx/conf.d/oss-hub.conf
cat "$work/fallback-serving.log"
grep -q 'restored TLS health did not stabilize' "$work/fallback-serving.log"
check_fallback fallback-serving
start_probes rollback "$previous"
bash deploy/edge/edge-rollback.sh "$record"
sleep 2
stop_probes rollback "$previous" 90
systemctl is-active nginx
test -f "$runtime/deploy-hold"
node deploy/jenkins/probe-release-state.mjs "$previous" "$(<"$work/$previous/sha")" \
  --verify "$work/$previous/state.json" "$SECRETS_DIR"
printf '0\n' > "$signal/manual-rollback.status"
rollback_build=$(jenkins_result manual-rollback "$rollback_queue" SUCCESS)
printf 'ADMISSION_OVERLAP_PASS activation_queue_id=%s activation_build_id=%s rollback_queue_id=%s rollback_build_id=%s\n' \
  "$admitted_queue" "$admitted_build" "$rollback_queue" "$rollback_build"
ss -ltnp '( sport = :80 or sport = :443 )'
printf 'ROLLBACK_PIN=%s tag=%s\n' "$pin" "$previous"
webhook rollback
isolation rollback
printf 'REHEARSAL_PASS evidence=%s\n' "$work"
