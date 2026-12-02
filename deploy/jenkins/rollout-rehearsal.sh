#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$here/backend-swap.sh"
work="$(mktemp -d)"
work="$(cd "$work" && pwd -P)"
project="oss-hub-rehearsal-$$"
export IMAGE_TAG="$project"
export OSS_HUB_NGINX_CONF_DIR="$work/nginx"
export REHEARSAL_GENERATION=A
compose=(docker compose -p "$project" -f "$work/compose.yml")
cleanup() {
  if [[ -n "${load_pid:-}" ]]; then kill "$load_pid" 2>/dev/null || true; wait "$load_pid" 2>/dev/null || true; fi
  "${compose[@]}" down --timeout 2 --remove-orphans >/dev/null 2>&1 || true
  docker image rm "oss-hub-backend:$IMAGE_TAG" >/dev/null 2>&1 || true
  rm -rf -- "$work"
}
trap cleanup EXIT
mkdir "$OSS_HUB_NGINX_CONF_DIR"
cp "$here/../nginx/nginx.conf" "$OSS_HUB_NGINX_CONF_DIR/"
certificate_dir="$work/certs/live/origin.jnu-oss-hub.com"
mkdir -p "$certificate_dir"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=origin.jnu-oss-hub.com' \
  -keyout "$certificate_dir/privkey.pem" -out "$certificate_dir/fullchain.pem" >/dev/null 2>&1
docker build -t "oss-hub-backend:$IMAGE_TAG" - <<'DOCKERFILE'
FROM node:24-alpine
RUN apk add --no-cache curl
DOCKERFILE
cat > "$work/compose.yml" <<'YAML'
services:
  backend:
    image: oss-hub-backend:${IMAGE_TAG}
    command: [node, /app.cjs]
    environment:
      GENERATION: ${REHEARSAL_GENERATION}
    volumes:
      - ./app.cjs:/app.cjs:ro
    healthcheck:
      test: [CMD, node, -e, "fetch('http://127.0.0.1:4000/api/v1/health').then(r => { if (!r.ok) process.exit(1) }).catch(() => process.exit(1))"]
      interval: 1s
      timeout: 2s
      retries: 10
  nginx:
    image: nginx:1.27-alpine
    ports: ['127.0.0.1::8081']
    extra_hosts: ['jenkins-bridge:127.0.0.1']
    volumes:
      - ./nginx:/etc/nginx/conf.d:ro
      - ./certs:/etc/letsencrypt:ro
YAML
cat > "$work/app.cjs" <<'JS'
const http = require('node:http');
const server = http.createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  if (req.url.endsWith('/slow')) await new Promise(resolve => setTimeout(resolve, 3000));
  if (req.method === 'POST' && body !== 'test') res.statusCode = 400;
  res.end(process.env.GENERATION);
});
server.listen(4000, '0.0.0.0');
if (process.env.GENERATION === 'B') process.on('SIGTERM', () => server.close());
JS
cat > "$work/load.cjs" <<'JS'
const fs = require('node:fs');
const [origin, stop] = process.argv.slice(2);
const counts = {};
let failed = 0;
async function lane(kind, index) {
  while (!fs.existsSync(stop)) {
    const method = kind === 'GET' ? 'GET' : 'POST';
    try {
      const response = await fetch(`${origin}/api/v1/${kind === 'slow-POST' ? 'slow' : 'load'}`, {
        method, body: method === 'POST' ? 'test' : undefined,
        headers: { 'X-Vercel-Forwarded-For': `rehearsal-${index}` },
        signal: AbortSignal.timeout(10000),
      });
      const generation = await response.text();
      if (!response.ok || !/^[ABR]$/.test(generation)) throw Error(`${response.status} ${generation}`);
      counts[`${generation}:${kind}`] = (counts[`${generation}:${kind}`] || 0) + 1;
    } catch (error) { failed++; console.error(`${kind}: ${error}`); }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
}
Promise.all(['GET', 'POST', 'slow-POST', 'slow-POST'].map(lane)).then(() => {
  console.log(JSON.stringify({ counts, failed }));
  process.exitCode = failed || [...'ABR'].some(g => ['GET', 'POST', 'slow-POST'].some(k => !counts[`${g}:${k}`])) ? 1 : 0;
});
JS
wait_backend() {
  local id=$1 status deadline=$((SECONDS + 20))
  while (( SECONDS < deadline )); do
    status="$(docker inspect -f '{{.State.Health.Status}}' "$id")" || return $?
    if [[ "$status" == healthy ]]; then return 0; fi
    sleep 1
  done
  return 1
}
"${compose[@]}" up -d --no-deps backend
old="$("${compose[@]}" ps -q backend)"
wait_backend "$old"
write_upstream "$old"
"${compose[@]}" up -d --no-deps nginx
nginx_id="$("${compose[@]}" ps -q nginx)"
origin="http://$("${compose[@]}" port nginx 8081)"
expected="$(upstream_address "$old")"
wait_nginx_health "$nginx_id" "$expected" 20
node "$work/load.cjs" "$origin" "$work/stop" &
load_pid=$!
for generation in B R; do
  sleep 2
  export REHEARSAL_GENERATION="$generation"
  "${compose[@]}" up -d --no-deps --no-recreate --scale backend=2 backend
  ids="$("${compose[@]}" ps -q backend)"
  new=
  for id in $ids; do
    if [[ "$id" != "$old" ]]; then [[ -z "$new" ]]; new=$id; fi
  done
  [[ -n "$new" ]]
  wait_backend "$new"
  write_upstream "$new"
  reload_and_drain "$nginx_id" "$new"
  retire_backend "$old"
  old=$new
done
sleep 4
touch "$work/stop"
wait "$load_pid"
unset load_pid
