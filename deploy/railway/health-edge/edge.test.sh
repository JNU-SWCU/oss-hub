#!/usr/bin/env bash
# 외부와 차단된 Docker 네트워크에서 원본 보호와 요청 제한을 확인한다. 운영에는 요청을 보내지 않는다.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"
id="edge-test-$$"
image="$id"
host=origin-sg.jnu-oss-hub.com
auth=edge:synthetic-password

cleanup() {
  docker rm -f "$id-edge" "$id-api" > /dev/null 2>&1 || true
  docker network rm "$id" > /dev/null 2>&1 || true
  docker image rm "$image" > /dev/null 2>&1 || true
}
trap cleanup EXIT

docker build --quiet --tag "$image" . > /dev/null
docker network create --internal "$id" > /dev/null
docker run -d --name "$id-api" --network "$id" --network-alias api.test \
  node:24-alpine node -e '
    require("node:http").createServer((req, res) => {
      let bytes = 0;
      req.on("data", (chunk) => (bytes += chunk.length));
      req.on("end", () => {
        res.setHeader("x-powered-by", "synthetic");
        res.end(JSON.stringify({ method: req.method, url: req.url, bytes, headers: req.headers }));
      });
    }).listen(4000);
  ' > /dev/null

start_edge() {
  docker rm -f "$id-edge" > /dev/null 2>&1 || true
  docker run -d --name "$id-edge" --network "$id" \
    --env UPSTREAM_HOST=api.test --env TRAFFIC_MODE="$1" \
    --env ORIGIN_AUTH_B64="$(printf 'edge:{PLAIN}synthetic-password\n' | base64)" \
    "$image" > /dev/null
  for _ in $(seq 30); do
    if [[ "$(status /api/v1/health)" == 200 ]]; then return; fi
    sleep 0.5
  done
  docker logs "$id-edge" >&2
  exit 1
}
run() { docker exec -i "$id-edge" curl --silent --max-time 10 --header "Host: ${HOST_HEADER:-$host}" "$@"; }
status() { run --output /dev/null --write-out '%{http_code}' "${@:2}" "http://127.0.0.1:8080$1" || true; }
expect() {
  local name=$1 expected=$2 actual=$3
  if [[ "$actual" != "$expected" ]]; then
    echo "실패: $name expected=$expected actual=$actual" >&2
    exit 1
  fi
  echo "통과: $name ($actual)"
}
# 같은 주소에서 동시에 보낸 요청의 상태 코드별 개수
burst() {
  local path=$1 count=$2 ip=$3
  run --parallel --parallel-immediate --parallel-max 300 --output /dev/null --write-out '%{http_code}\n' \
    --user "$auth" --header "X-Vercel-Forwarded-For: $ip" "http://127.0.0.1:8080$path?[1-$count]"
}
count() { grep -c "^$1$" || true; }

start_edge live
trusted=(--user "$auth" --header 'X-Vercel-Forwarded-For: 192.0.2.1')

expect '신뢰 헤더가 있어도 인증이 없으면 거부' 401 "$(status /api/v1/programs --header 'X-Vercel-Forwarded-For: 192.0.2.1')"
expect '인증이 틀리면 거부' 401 "$(status /api/v1/programs --user edge:wrong --header 'X-Vercel-Forwarded-For: 192.0.2.1')"
expect '인증해도 신뢰 헤더가 없으면 거부' 403 "$(status /api/v1/programs --user "$auth")"
expect '인증과 신뢰 헤더가 모두 없으면 거부' 403 "$(status /api/v1/programs)"
expect '기본 호스트의 업무 경로는 없음' 404 "$(HOST_HEADER=other.test status /api/v1/programs)"
expect '정상 경유' 200 "$(status /api/v1/programs "${trusted[@]}")"
expect 'API 밖의 경로는 없음' 404 "$(status /metrics "${trusted[@]}")"

for method in POST PATCH DELETE; do
  expect "$method 전달" 200 "$(status /api/v1/applications "${trusted[@]}" --request "$method")"
done
expect '허용하지 않은 메서드 거부' 403 "$(status /api/v1/applications "${trusted[@]}" --request PUT)"
expect '5MB 첨부 전달' 5242880 "$(head -c 5242880 /dev/zero | run "${trusted[@]}" --data-binary @- http://127.0.0.1:8080/api/v1/files | sed -E 's/.*"bytes":([0-9]+).*/\1/')"
expect '제한을 넘는 첨부 거부' 413 "$(head -c 7340032 /dev/zero | status /api/v1/files "${trusted[@]}" --data-binary @-)"

echoed="$(run "${trusted[@]}" --header 'X-Forwarded-For: 203.0.113.9' --include http://127.0.0.1:8080/api/v1/programs)"
for leaked in authorization x-vercel-forwarded-for x-forwarded-for x-powered-by 'nginx/'; do
  if grep -qi "$leaked" <<< "$echoed"; then
    echo "실패: $leaked 가 남아 있음" >&2
    exit 1
  fi
done
echo '통과: 원본 인증과 주소 헤더를 넘기지 않고 서버 버전을 숨김'

result="$(burst /api/v1/programs 20 192.0.2.10)"
expect '같은 주소의 정상 동시 요청 20개' 20 "$(count 200 <<< "$result")"
result="$(burst /api/v1/programs 210 192.0.2.13)"
expect '같은 주소에서 30명이 동시에 프로그램 화면 열기' 210 "$(count 200 <<< "$result")"
result="$(burst /api/v1/programs 600 192.0.2.11)"
limited="$(count 429 <<< "$result")"
if ((limited < 1)); then echo '실패: 버스트가 제한되지 않음' >&2; exit 1; fi
echo "통과: 버스트 600개 중 $limited개 제한"
expect '다른 주소는 영향 없음' 200 "$(status /api/v1/programs --user "$auth" --header 'X-Vercel-Forwarded-For: 192.0.2.12')"
sleep 4
expect '제한 뒤 회복' 200 "$(status /api/v1/programs --user "$auth" --header 'X-Vercel-Forwarded-For: 192.0.2.11')"

# 로그인 한 번은 시작과 콜백, 요청 두 번이다.
result="$(burst /api/v1/auth/github 60 192.0.2.20)"
expect '같은 주소에서 30명이 동시에 로그인' 60 "$(count 200 <<< "$result")"
result="$(burst /api/v1/auth/github 40 192.0.2.20)"
limited="$(count 429 <<< "$result")"
if ((limited < 30)); then echo "실패: 로그인 반복 요청이 제한되지 않음 ($limited)" >&2; exit 1; fi
echo "통과: 이어진 로그인 요청 40개 중 $limited개 제한"

start_edge probe
expect '점검 모드의 읽기' 200 "$(status /api/v1/programs "${trusted[@]}")"
expect '점검 모드의 쓰기 거부' 403 "$(status /api/v1/applications "${trusted[@]}" --request POST)"
echo 'EDGE_TEST=ok'
