#!/usr/bin/env bash
# Verify the same INPUT and Docker DNAT boundaries as production, on fixture ports.
set -euo pipefail
root=${1:?fixture root}
controller=${2:?isolated controller container ID}
[[ "$root" == /var/lib/oss-hub-ci && ${CONTROLLER_FIXTURE_HOST:-} == 1 && $EUID == 0 ]]
: "${CONTROLLER_BRIDGE_IP:?}" "${CONTROLLER_BRIDGE_PORT:?}" "${CONTROLLER_UI_PORT:?}"
api=http://127.0.0.1:$CONTROLLER_UI_PORT
job=$api/job/verify-webhook
edge=oss-hub-fixture-edge
app=oss-hub-fixture-app
stranger=oss-hub-fixture-stranger
restore=oss-hub-fixture-restored
external=oss-hub-fixture-external
edge_ip=172.30.254.2
bridge=br-oss-hub-edge
nginx=nginx:1.27-alpine@sha256:65645c7bb6a0661892a8b03b89d0743208a18dd2f3f17a54ef4b76fb8e2f2a10
image=$(docker inspect -f '{{.Image}}' "$controller")
for name in "$edge" "$app" "$stranger"; do
  ! docker network inspect "$name" >/dev/null 2>&1 || exit 1
done
for name in "$edge" "$restore"; do
  ! docker container inspect "$name" >/dev/null 2>&1 || exit 1
done
! ip link show "$bridge" >/dev/null 2>&1 || exit 1
[[ -z $(ip netns list | awk -v name="$external" '$1 == name') ]]
[[ -z $(ip route list exact 198.18.254.0/30) ]]
iptables -w -S DOCKER-USER >/dev/null
input_deny=(-p tcp --dport "$CONTROLLER_BRIDGE_PORT" -j DROP)
input_allow=(-i "$bridge" -s "$edge_ip/32" -p tcp --dport "$CONTROLLER_BRIDGE_PORT" -j ACCEPT)
dnat=(-p tcp -m conntrack --ctorigdst "$CONTROLLER_BRIDGE_IP" --ctorigdstport "$CONTROLLER_BRIDGE_PORT" --ctdir ORIGINAL)
dnat_deny=("${dnat[@]}" -j DROP)
dnat_allow=(-i "$bridge" -s "$edge_ip/32" "${dnat[@]}" -j RETURN)
cleanup() {
  docker logs "$edge" > "$root/edge.log" 2>&1 || :
  docker logs "$restore" > "$root/controller-restored.log" 2>&1 || :
  if [[ -n ${proxy:-} ]]; then kill "$proxy" 2>/dev/null || :; wait "$proxy" 2>/dev/null || :; fi
  docker rm -f "$restore" "$edge" >/dev/null 2>&1 || :
  docker network rm "$edge" "$app" "$stranger" >/dev/null 2>&1 || :
  ip netns del "$external" 2>/dev/null || :
  ip link del oss-fixture-ext 2>/dev/null || :
  iptables -w -D INPUT "${input_allow[@]}" 2>/dev/null || :
  iptables -w -D INPUT "${input_deny[@]}" 2>/dev/null || :
  iptables -w -D DOCKER-USER "${dnat_allow[@]}" 2>/dev/null || :
  iptables -w -D DOCKER-USER "${dnat_deny[@]}" 2>/dev/null || :
}
trap cleanup EXIT
iptables -w -I INPUT "${input_deny[@]}"
iptables -w -I INPUT "${input_allow[@]}"
iptables -w -I DOCKER-USER "${dnat_deny[@]}"
iptables -w -I DOCKER-USER "${dnat_allow[@]}"
docker network create --subnet 172.30.254.0/29 --opt "com.docker.network.bridge.name=$bridge" "$edge" >/dev/null
docker network create "$app" >/dev/null
docker network create "$stranger" >/dev/null
app_id=$(docker network inspect -f '{{.Id}}' "$app")
ip netns add "$external"
ip link add oss-fixture-ext type veth peer name oss-fixture-in
ip link set oss-fixture-in netns "$external"
ip addr add 198.18.254.1/30 dev oss-fixture-ext
ip link set oss-fixture-ext up
ip -n "$external" addr add 198.18.254.2/30 dev oss-fixture-in
ip -n "$external" link set oss-fixture-in up
ip -n "$external" route add "$CONTROLLER_BRIDGE_IP/32" via 198.18.254.1
{
  awk '/^limit_req_zone .* zone=oss_hub_webhook:/ {print; exit}' deploy/nginx/nginx.conf
  printf 'server {\n  listen 8080;\n  location / { return 404; }\n'
  awk '/^    location = \/hooks\/jenkins \{/ {copy=1} copy {print} copy && /^    \}/ {exit}' deploy/nginx/nginx.conf |
    sed "s/:18080\//:$CONTROLLER_BRIDGE_PORT\//"
  printf '}\n'
} > "$root/edge.conf"
chmod 644 "$root/edge.conf"
# Dual-homed exactly as production: the webhook path must egress on the edge bridge.
# The app network is attached at start so nginx's parser sees all network aliases.
docker run -d --name "$edge" --network "name=$edge,ip=$edge_ip,gw-priority=1" --network "$app" \
  --add-host "$(awk '$1 == "proxy_pass" && $2 ~ /generic-webhook-trigger/ {sub(/^http:\/\//,"",$2); sub(/:.*/,"",$2); print $2}' "$root/edge.conf"):host-gateway" \
  --publish 127.0.0.1:28082:8080 --mount "type=bind,source=$root/edge.conf,target=/etc/nginx/conf.d/default.conf,readonly" "$nginx" >/dev/null
for ((attempt=0; attempt<20; attempt++)); do
  if curl --max-time 2 -s -o /dev/null http://127.0.0.1:28082/; then break; fi
  [[ $(docker inspect -f '{{.State.Running}}' "$edge") == true ]]
  sleep 1
done
request() { curl -fsS --connect-timeout 3 --max-time 10 --netrc-file "$root/netrc" "$@"; }
bridge_positive() {
  local phase=$1 next result queue attempt
  next=$(request "$job/api/json" | jq -er .nextBuildNumber)
  curl -fsS --max-time 15 -o /dev/null -H 'X-GitHub-Event: push' -H "X-GitHub-Delivery: $phase" \
    -H 'Content-Type: application/json' -H "token: $(<"$root/controller-state/secrets/release_webhook_token")" \
    --data '{"ref":"refs/heads/main"}' http://127.0.0.1:28082/hooks/jenkins
  for ((attempt=0; attempt<45; attempt++)); do
    result=$(request "$job/$next/api/json" 2>/dev/null | jq -r '.result // empty') || :
    [[ -z $result ]] || break
    sleep 2
  done
  [[ "$result" == SUCCESS ]] || return 1
  request "$job/$next/consoleText" > "$root/webhook-$phase.log"
  grep -Fq "DEPLOY_EVENT=PREBUILD delivery=$phase " "$root/webhook-$phase.log"
  queue=$(request "$job/$next/api/json" | jq -er '.queueId | select(. > 0)')
  printf '   %s edge webhook: queue=%s build=%s\n' "$phase" "$queue" "$next"
}
bridge_negative() {
  local network port status
  # Connect only: accepting TCP counts as reachable even if the HTTP status is an error.
  local tcp='timeout 2 bash -c '\''exec 3<>"/dev/tcp/$1/$2"'\'' bash "$@" 2>/dev/null'
  for port in "$CONTROLLER_BRIDGE_PORT" "$CONTROLLER_UI_PORT"; do
    for network in "$app" "$stranger" bridge; do
      status=0
      docker run --rm --network "$network" --entrypoint bash "$image" -c "$tcp" bash "$CONTROLLER_BRIDGE_IP" "$port" || status=$?
      [[ $status == 1 || $status == 124 ]] || { echo "Port $port denial failed on $network (status $status)" >&2; return 1; }
    done
    status=0
    ip netns exec "$external" bash -c "$tcp" bash "$CONTROLLER_BRIDGE_IP" "$port" || status=$?
    [[ $status == 1 || $status == 124 ]] || { echo "Port $port denial failed on external NIC (status $status)" >&2; return 1; }
  done
  [[ $(docker network inspect -f '{{.Id}}' "$app") == "$app_id" ]]
}
bridge_positive container
bridge_negative
printf '11 BRIDGE_ISOLATION=ok (allowed edge; both ports blocked from app, unrelated network, default bridge and external NIC)\n'

# Restore the prior listener topology with a different Jenkins process. The
# snapshot carries the registered job and dummy credentials, not app state.
docker stop "$controller" >/dev/null
cp -a "$root/controller-state/home" "$root/restored-home"
docker run -d --name "$restore" --network host --mount "type=bind,source=$root/restored-home,target=/var/jenkins_home" \
  "$image" --httpListenAddress=127.0.0.1 --httpPort="$CONTROLLER_UI_PORT" >/dev/null
node deploy/jenkins-controller/fixture/bridge-proxy.cjs "$CONTROLLER_BRIDGE_IP" "$CONTROLLER_BRIDGE_PORT" "$CONTROLLER_UI_PORT" &
proxy=$!
for ((attempt=0; attempt<100; attempt++)); do
  if request "$job/api/json" >/dev/null 2>&1; then break; fi
  sleep 2
done
kill -0 "$proxy"
[[ $(docker inspect -f '{{.State.Running}}' "$controller") == false ]]
bridge_positive restored
bridge_negative
printf '12 ROLLBACK_WEBHOOK=ok (edge → host proxy → restored Jenkins process; isolation intact)\n'
