#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
: "${BASE_IMAGE:?Set BASE_IMAGE to the verified local backend tag}"
: "${EXPECTED_IMAGE_ID:?Set EXPECTED_IMAGE_ID to the verified production image ID}"
[[ $(docker image inspect "$BASE_IMAGE" --format '{{.Id}}') == "$EXPECTED_IMAGE_ID" ]]
tag="oss-worker-test-$$"
volume=$(docker volume create)
probe=$(mktemp -d)
cleanup() {
  if docker container inspect "$tag" >/dev/null 2>&1; then docker rm -f "$tag" >/dev/null; fi
  docker volume rm "$volume" >/dev/null
  docker image rm "$tag" >/dev/null
  rm -f "$probe/cli.js"
  rmdir "$probe"
}
trap cleanup EXIT
chmod 755 "$probe"
cat > "$probe/cli.js" <<'JS'
const fs = require('node:fs');
const assert = require('node:assert/strict');
assert.equal(process.getuid(), 1000);
assert.equal(process.argv[2], 'mail-worker');
assert.equal(process.env.SG_CONFIG, undefined);
assert.equal(new URL(process.env.DATABASE_URL).username, 'sg_runtime');
const owner = `${process.env.RAILWAY_ENVIRONMENT_ID}:${process.env.RAILWAY_SERVICE_ID}`;
const id = require('node:crypto').createHash('sha256').update(owner).digest('hex').slice(0,32);
assert.equal(fs.readFileSync('/run/oss-hub-machine-id','utf8').trim(),id);
const lock = fs.statSync('/var/lock/oss-hub-mail/sender.lock');
assert.equal(fs.fstatSync(9).ino, lock.ino);
assert.equal(fs.fstatSync(9).dev, lock.dev);
assert.match(fs.readFileSync('/proc/self/fdinfo/9','utf8'),/^lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\b/m);
fs.writeFileSync('/run/oss-hub-mail/ready','1');
if (process.env.HOLD) setInterval(()=>{}, 1000);
JS
chmod 644 "$probe/cli.js"
docker build --network none --platform linux/amd64 --build-arg BASE_IMAGE="$BASE_IMAGE" -t "$tag" .
base=(--platform linux/amd64 --network none -v "$probe/cli.js:/app/dist/src/cli.js:ro"
  -e RAILWAY_SERVICE_NAME=mail-worker -e RAILWAY_REPLICA_REGION=asia-southeast1-eqsg3a
  -e OSS_HUB_MAINTENANCE=0 -e MAIL_MODE=send -e DATABASE_HOST=database.invalid
  -e 'SG_CONFIG={"DATABASE_URL":"postgresql://sg_runtime@database.invalid/oss_hub_123456"}')
mount=(-v "$volume:/var/lock/oss-hub-mail")
identity=(-e RAILWAY_SERVICE_ID=9dd147ba-7d39-45a1-b3e6-4ac8c9a20a14 -e RAILWAY_ENVIRONMENT_ID=3d793a15-729f-4e91-b8fa-cba75026aa85)
reject() {
  local result
  if result=$(docker run --rm "${base[@]}" "${@:2}" "$tag" 2>&1); then exit 1; fi
  [[ $result == *"$1"* ]] || { echo "$result"; exit 1; }
}
reject 'missing lock volume' "${identity[@]}"
reject 'invalid Railway identity' "${mount[@]}"
reject 'AssertionError' "${mount[@]}" "${identity[@]}" -e MAIL_MODE=dry-run
[[ $(docker run --rm "${base[@]}" "${mount[@]}" "${identity[@]}" -e OSS_HUB_MAINTENANCE=1 "$tag") == 'worker fenced' ]]
docker run -d --name "$tag" "${base[@]}" "${mount[@]}" "${identity[@]}" -e HOLD=1 "$tag"
for _ in {1..20}; do docker exec "$tag" test -f /run/oss-hub-mail/ready && break; sleep .5; done
docker exec "$tag" test -f /run/oss-hub-mail/ready || { docker logs "$tag"; exit 1; }
reject 'sender already locked' "${mount[@]}" "${identity[@]}"
docker rm -f "$tag"
docker run --rm "${base[@]}" "${mount[@]}" "${identity[@]}" "$tag"
reject 'volume identity mismatch' "${mount[@]}" "${identity[@]}" -e RAILWAY_ENVIRONMENT_ID=15589620-6bda-4902-b7a9-7c5cdb5c0410
echo 'worker interlock checks passed'
