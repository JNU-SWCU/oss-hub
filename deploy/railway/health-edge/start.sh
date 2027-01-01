#!/bin/sh
set -eu
umask 077
: "${ORIGIN_AUTH_B64:?missing origin credential file}"
printf '%s' "$ORIGIN_AUTH_B64" | base64 -d > /run/oss-hub-origin.htpasswd
unset ORIGIN_AUTH_B64
test -s /run/oss-hub-origin.htpasswd
chown nginx:nginx /run/oss-hub-origin.htpasswd
dns=$(awk '$1=="nameserver" {print $2; exit}' /etc/resolv.conf)
case "$dns" in
  ''|*[!0-9a-fA-F.:]*) exit 1 ;;
  *:*) dns="[$dns]" ;;
esac
case "${UPSTREAM_HOST:?missing upstream host}" in
  *[!0-9a-z.-]*) exit 1 ;;
esac
sed -i "s/DNS_SERVER/$dns/; s/UPSTREAM_HOST/$UPSTREAM_HOST/" /etc/nginx/conf.d/default.conf
case "${TRAFFIC_MODE:-probe}" in
  live) : > /run/traffic.conf ;;
  probe) cat > /run/traffic.conf <<'EOF'
if ($request_method !~ ^(GET|HEAD)$) { return 403; }
if ($uri !~ ^/api/v1/(health|programs|programs/status-counts|auth/session|auth/github)$) { return 404; }
EOF
  ;;
  *) exit 1 ;;
esac
nginx -t
exec nginx -g 'daemon off;'
