#!/usr/bin/env bash
set -euo pipefail
umask 077
: "${1:?Pass a custom-format pg_dump archive}"
: "${APP_IMAGE:?Set APP_IMAGE to the verified backend image}"
archive=$1
verify=$(dirname "$0")/backup/verify-snapshot.sql
net="oss-rehearsal-$(openssl rand -hex 8)"
primary="$net-source"
standby="$net-standby"
app="$net-app"
docker network create --internal "$net" >/dev/null
cleanup() {
  for name in "$app" "$standby" "$primary"; do
    if docker container inspect "$name" >/dev/null 2>&1; then docker rm -fv "$name" >/dev/null; fi
  done
  docker network rm "$net" >/dev/null
}
trap cleanup EXIT
export POSTGRES_PASSWORD=$(openssl rand -hex 32)
export PGPASSWORD="$POSTGRES_PASSWORD"
pg=(--network "$net" --log-driver none --tmpfs /var/lib/postgresql/data:rw,size=512m -e POSTGRES_PASSWORD -e POSTGRES_USER=oss_hub -e POSTGRES_DB=oss_hub)
sql() { docker exec -i "$1" psql -XqAt -v ON_ERROR_STOP=1 -U oss_hub -d oss_hub; }
ready() {
  for _ in {1..60}; do
    if docker exec "$1" pg_isready -q -h 127.0.0.1 -U oss_hub; then return; fi
    sleep 0.5
  done
  return 1
}
docker run -d --name "$primary" "${pg[@]}" postgres:17 >/dev/null
ready "$primary"
docker exec -i "$primary" pg_restore -U oss_hub -d oss_hub --no-owner --no-acl -e -1 < "$archive"
before=$(sql "$primary" < "$verify")
[[ $(printf '%s\n' "$before" | wc -l) -eq 45 ]]
subnet=$(docker network inspect -f '{{(index .IPAM.Config 0).Subnet}}' "$net")
docker exec -u postgres "$primary" sh -ec 'printf "host replication oss_hub %s scram-sha-256\n" "$1" >> "$PGDATA/pg_hba.conf"; pg_ctl reload' sh "$subnet"
docker run -d --name "$standby" "${pg[@]}" -e PGPASSWORD -e SOURCE="$primary" -e PGAPPNAME=replica postgres:17 bash -ec '
  chown postgres:postgres "$PGDATA"
  chmod 700 "$PGDATA"
  gosu postgres pg_basebackup -h "$SOURCE" -U oss_hub -D "$PGDATA" -X stream -R -c fast -w 2>/var/log/basebackup.err
  exec docker-entrypoint.sh postgres
' >/dev/null
if ! ready "$standby"; then
  docker cp "$standby:/var/log/basebackup.err" - | tar -xO | grep '^pg_basebackup: error:' >&2
  exit 1
fi
sql "$primary" <<'SQL'
ALTER SYSTEM SET synchronous_standby_names = 'FIRST 1 (*)';
ALTER SYSTEM SET synchronous_commit = 'remote_apply';
SELECT pg_reload_conf();
SQL
for _ in {1..30}; do
  if [[ $(sql "$primary" <<<"SELECT count(*) FROM pg_stat_replication WHERE sync_state='sync' AND state='streaming'") == 1 ]]; then break; fi
  sleep 0.5
done
[[ $(sql "$primary" <<<"SELECT count(*) FROM pg_stat_replication WHERE sync_state='sync' AND state='streaming'") == 1 ]]
[[ $(sql "$primary" <<<'SHOW synchronous_commit') == remote_apply ]]
marker=$(openssl rand -hex 16)
sql "$primary" <<SQL
SET statement_timeout='10s';
BEGIN;
CREATE TABLE public.recovery_probe(marker text NOT NULL);
INSERT INTO public.recovery_probe VALUES ('$marker');
COMMIT;
SQL
docker kill "$primary" >/dev/null
docker rm -v "$primary" >/dev/null
[[ $(sql "$standby" <<<'SELECT pg_promote(true, 30)') == t ]]
[[ $(sql "$standby" <<<'SELECT marker FROM public.recovery_probe') == "$marker" ]]
sql "$standby" <<<'DROP TABLE public.recovery_probe'
[[ $(sql "$standby" < "$verify") == "$before" ]]
echo 'remote_apply: final transaction recovered; 45 comparisons matched'
export DATABASE_URL="postgresql://oss_hub:$POSTGRES_PASSWORD@$standby:5432/oss_hub"
export SESSION_SECRET=$(openssl rand -hex 48)
docker run -d --name "$app" --network "$net" --log-driver none --platform linux/amd64 -e DATABASE_URL -e SESSION_SECRET -e MAIL_MODE=dry-run -e OSS_HUB_MAINTENANCE=1 -e FRONTEND_URL=https://isolated.invalid -e GITHUB_OAUTH_CLIENT_ID=isolated -e GITHUB_OAUTH_CLIENT_SECRET=isolated "$APP_IMAGE" >/dev/null
docker exec "$app" curl --retry 15 --retry-delay 1 --retry-connrefused -fs http://127.0.0.1:4000/api/v1/programs/status-counts
docker exec "$app" node dist/src/cli.js verify-maintenance-state
