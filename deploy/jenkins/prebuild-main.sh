#!/usr/bin/env bash
# Build origin/main backend image ahead of the release. The marker is written only
# after the image build and its layer record succeed, so a failed or timed-out build
# is retried for the same SHA.
# usage: prebuild-main.sh <controller_dir>
set -euo pipefail

controller_dir="${1:?controller dir required}"
runtime="${OSS_HUB_RUNTIME_DIR:-/var/lib/oss-hub/runtime}"
build_timeout="${OSS_HUB_PREBUILD_TIMEOUT_SECONDS:-200}"
marker="$runtime/prebuilt-main-sha"
record="$runtime/prebuilt-image"
src="$runtime/prebuild-source"

git -C "$controller_dir" fetch --quiet origin refs/heads/main:refs/remotes/origin/main \
  || printf 'main fetch 실패, 로컬 origin/main으로 판단합니다.\n' >&2
main_sha="$(git -C "$controller_dir" rev-parse refs/remotes/origin/main)"
layers_of() {
  docker image inspect -f '{{json .RootFS.Layers}}' "$1" | sha256sum | cut -d' ' -f1
}
if [ "$(cat "$marker" 2>/dev/null)" = "$main_sha" ] \
  && [ "$(cat "$record" 2>/dev/null)" = "$main_sha $(layers_of "oss-hub-prebuilt:${main_sha}" 2>/dev/null)" ]; then
  printf 'PREBUILT_CURRENT %s\n' "$main_sha"
  exit 0
fi

if [ -L "$src" ] || { [ -e "$src" ] && [ "$(git -C "$src" rev-parse --show-toplevel 2>/dev/null)" != "$src" ]; }; then
  rm -rf "$src"
fi
if [ ! -e "$src" ]; then
  git clone --quiet --no-checkout --no-hardlinks "$controller_dir" "$src"
fi
git -C "$src" fetch --quiet "$controller_dir" "+refs/remotes/origin/main:refs/prebuild/main"
git -C "$src" checkout --quiet --force --detach "$main_sha"
git -C "$src" clean --quiet -ffdx

timeout -k 10 "$build_timeout" docker build --quiet --file "$src/apps/backend/Dockerfile" \
  --tag "oss-hub-prebuilt:${main_sha}" \
  --label "org.opencontainers.image.revision=${main_sha}" "$src" >/dev/null
layers="$(layers_of "oss-hub-prebuilt:${main_sha}")"
printf '%s %s' "$main_sha" "$layers" > "$record.tmp"
mv "$record.tmp" "$record"
printf '%s' "$main_sha" > "$marker.tmp"
mv "$marker.tmp" "$marker"
docker images --format '{{.Repository}}:{{.Tag}}' oss-hub-prebuilt \
  | { grep -v "^oss-hub-prebuilt:${main_sha}$" || true; } \
  | xargs -r docker image rm >/dev/null || true
# Pushes without a release never reach the cleanup job, so drop this build's
# records here too; see cleanup-retention.sh for why the store mount stays.
docker buildx prune --all --force --filter 'type!=exec.cachemount' >/dev/null \
  || printf 'BUILD_CACHE_PRUNE_FAILED\n' >&2
printf 'PREBUILT %s\n' "$main_sha"
