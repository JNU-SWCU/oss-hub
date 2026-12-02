#!/usr/bin/env bash
# Live GitHub releases/latest lookup. No cache, no throttle.
# usage: resolve-latest-release.sh [expected_tag]
# stdout: "<tag>" when latest is published (and equals expected_tag when given),
#         "stale <live_tag>" when expected_tag is older than the live latest.
set -euo pipefail

expected="${1:-}"
budget="${OSS_HUB_LATEST_BUDGET_SECONDS:-60}"
interval="${OSS_HUB_LATEST_INTERVAL_SECONDS:-2}"
url="${OSS_HUB_LATEST_URL:-https://api.github.com/repos/JNU-SWCU/oss-hub/releases/latest}"
semver='^v(0|[1-9][0-9]*)[.](0|[1-9][0-9]*)[.](0|[1-9][0-9]*)$'

if [ -n "$expected" ] && ! [[ "$expected" =~ $semver ]]; then
  printf 'FAIL_CLOSED release webhook tag is not vMAJOR.MINOR.PATCH\n' >&2
  exit 1
fi

response="$(mktemp)"
trap 'rm -f "$response"' EXIT
deadline=$((SECONDS + budget))

fetch() {
  local remaining=$((deadline - SECONDS))
  [ "$remaining" -ge 1 ] || remaining=1
  [ "$remaining" -le 15 ] || remaining=15
  curl --fail --silent --show-error --connect-timeout 5 --max-time "$remaining" \
    --header 'Accept: application/vnd.github+json' \
    --header 'X-GitHub-Api-Version: 2022-11-28' \
    "$url" --output "$response" \
    && jq -e --arg re "$semver" '(.tag_name | strings | test($re)) and .draft == false and .prerelease == false' "$response" >/dev/null
}

# true when $1 is a strictly newer SemVer than $2
newer() {
  local a b i
  IFS=. read -r -a a <<<"${1#v}"
  IFS=. read -r -a b <<<"${2#v}"
  for i in 0 1 2; do
    if [ "${a[i]}" -gt "${b[i]}" ]; then return 0; fi
    if [ "${a[i]}" -lt "${b[i]}" ]; then return 1; fi
  done
  return 1
}

while :; do
  if fetch; then
    live="$(jq -r '.tag_name' "$response")"
    if [ -z "$expected" ] || [ "$live" = "$expected" ]; then
      printf '%s' "$live"
      exit 0
    fi
    if newer "$live" "$expected"; then
      printf 'stale %s' "$live"
      exit 0
    fi
  fi
  remaining=$((deadline - SECONDS))
  if [ "$remaining" -le 0 ]; then
    break
  fi
  sleep "$((interval < remaining ? interval : remaining))"
  [ "$SECONDS" -lt "$deadline" ] || break
done

if [ -n "$expected" ]; then
  printf 'releases/latest did not reach %s within %ss\n' "$expected" "$budget" >&2
else
  printf 'releases/latest lookup failed within %ss\n' "$budget" >&2
fi
exit 1
