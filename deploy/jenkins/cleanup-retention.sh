#!/usr/bin/env bash
# Image and backup retention, run by the oss-hub-cleanup job after a release activates.
# It consumes only pending records written by the release build. Without pending
# records it deletes nothing (CLEANUP_NOOP), so duplicate or manual runs are safe.
set -euo pipefail

runtime="${OSS_HUB_RUNTIME_DIR:-/var/lib/oss-hub/runtime}"
backup_dir="${BACKUP_DIR:?BACKUP_DIR is required}"
retain="${BACKUP_RETENTION_N:?BACKUP_RETENTION_N is required}"
cache_cap="${BUILD_CACHE_MAX_SPACE:?BUILD_CACHE_MAX_SPACE is required}"
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
pending_dir="$runtime/cleanup/pending.d"
protect_dir="$runtime/protect.d"

mkdir -p "$pending_dir"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# Every inventory is written to a file by a checked command first, so a failed
# find/jq/docker call aborts before anything is deleted.
list_json() {
  find "$1" -maxdepth 1 -type f -name '*.json' -print0 > "$work/list.raw"
  LC_ALL=C sort -z "$work/list.raw" > "$2"
}

list_json "$pending_dir" "$work/pending"
consumed=()
while IFS= read -r -d '' entry; do
  consumed+=("$entry")
done < "$work/pending"

if [ "${#consumed[@]}" -eq 0 ]; then
  printf 'CLEANUP_NOOP\n'
  exit 0
fi

# An unresolved user-consolidation run may still need its exact candidate or previous
# image for forward or backward recovery, so nothing is deleted until it is terminal.
if ! bash "$script_dir/user-consolidation-migrate.sh" --guard >/dev/null; then
  printf 'FAIL_CLOSED cleanup: user consolidation migration is unresolved; pending records kept\n' >&2
  exit 1
fi

keep_tags=()
keep_ids=()
record_ids=()
release_shas=()
prune_cache=true

read_lines() {
  local value
  while IFS= read -r value; do
    [ -n "$value" ] && printf '%s\n' "$value"
  done < "$1"
}

for entry in "${consumed[@]}"; do
  jq -er '
    select((.tag | strings | length > 0) and (.sha | strings | length > 0) and (.userConsolidation | strings))
    | .tag, .sha, .userConsolidation, (.prevTag // ""), (.imageId // ""), (.prevImageId // "")
  ' "$entry" > "$work/record" \
    || { printf 'FAIL_CLOSED cleanup: invalid pending record %s\n' "$entry" >&2; exit 1; }
  [ "$(wc -l < "$work/record")" -eq 6 ] \
    || { printf 'FAIL_CLOSED cleanup: invalid pending record %s\n' "$entry" >&2; exit 1; }
  {
    read -r tag
    read -r sha
    read -r uc
    read -r prev_tag
    read -r image_id
    read -r prev_image_id
  } < "$work/record"
  keep_tags+=("$tag")
  [ -z "$prev_tag" ] || keep_tags+=("$prev_tag")
  [ -z "$image_id" ] || { keep_ids+=("$image_id"); record_ids+=("$image_id"); }
  [ -z "$prev_image_id" ] || keep_ids+=("$prev_image_id")
  release_shas+=("$sha")
  [ "$uc" = 'ordinary' ] || prune_cache=false
done

# The live backend's rollback image is known only from the record of the release that
# activated it. Without that record nothing proves which older image is the rollback.
# Exactly one canonical (non one-off) backend must be running for that proof to hold.
docker ps --quiet --filter label=com.docker.compose.project=oss-hub \
  --filter label=com.docker.compose.service=backend \
  --filter label=com.docker.compose.oneoff=False > "$work/live"
live_matched=false
if [ "$(grep -c . "$work/live")" -eq 1 ]; then
  docker inspect -f '{{.Image}}' "$(grep . "$work/live")" > "$work/live-image"
  live_id="$(cat "$work/live-image")"
  for k in "${record_ids[@]}"; do
    [ "$k" = "$live_id" ] && live_matched=true
  done
fi
if [ "$live_matched" != true ]; then
  printf 'FAIL_CLOSED cleanup: no pending record matches the live backend image; pending records kept\n' >&2
  exit 1
fi

docker ps --all --quiet --filter label=com.docker.compose.project=oss-hub > "$work/containers"
while IFS= read -r container; do
  [ -n "$container" ] || continue
  docker inspect -f '{{.Image}}' "$container" > "$work/container-image"
  keep_ids+=("$(cat "$work/container-image")")
done < "$work/containers"

if [ -e "$protect_dir" ]; then
  list_json "$protect_dir" "$work/protect"
  while IFS= read -r -d '' protect; do
    jq -er '.images | arrays | .[] | strings' "$protect" > "$work/protect-images" \
      || { printf 'FAIL_CLOSED cleanup: invalid protect record %s\n' "$protect" >&2; exit 1; }
    while IFS= read -r value; do
      case "$value" in
        sha256:*) keep_ids+=("$value") ;;
        oss-hub-backend:*) keep_tags+=("${value#oss-hub-backend:}") ;;
        *) keep_tags+=("$value") ;;
      esac
    done < <(read_lines "$work/protect-images")
  done < "$work/protect"
fi

# The operator-staged rehearsal names the next required-migration candidate and its
# previous image; both must survive until that release consumes them.
rehearsal="${UC_REHEARSAL_RECEIPT:-/etc/oss-hub/user-consolidation-rehearsal.json}"
if [ -e "$rehearsal" ]; then
  jq -er '(.candidateImageId // ""), (.previousImageId // "")' "$rehearsal" > "$work/rehearsal" \
    || { printf 'FAIL_CLOSED cleanup: unreadable rehearsal receipt\n' >&2; exit 1; }
  while IFS= read -r value; do
    keep_ids+=("$value")
  done < <(read_lines "$work/rehearsal")
fi

main_prebuilt=''
if [ -e "$runtime/prebuilt-image" ]; then
  main_prebuilt="$(cut -d' ' -f1 "$runtime/prebuilt-image")"
fi

kept() {
  local tag=$1 id=${2#sha256:} k
  for k in "${keep_tags[@]}"; do
    [ "$k" = "$tag" ] && return 0
  done
  for k in "${keep_ids[@]}"; do
    k=${k#sha256:}
    [ -n "$k" ] || continue
    case "$id" in "$k"*) return 0 ;; esac
    case "$k" in "$id"*) return 0 ;; esac
  done
  return 1
}

# A consumed release's prebuilt tag is removed unless it is still the latest main
# prebuild or its image is protected. Its inventory is taken before any removal.
prebuilt_rm=()
for sha in "${release_shas[@]}"; do
  [ "$sha" = "$main_prebuilt" ] && continue
  docker images --no-trunc --format '{{.ID}}' "oss-hub-prebuilt:${sha}" > "$work/prebuilt"
  prebuilt_id="$(cat "$work/prebuilt")"
  [ -n "$prebuilt_id" ] || continue
  kept "" "$prebuilt_id" && continue
  case " ${prebuilt_rm[*]} " in *" oss-hub-prebuilt:${sha} "*) continue ;; esac
  prebuilt_rm+=("oss-hub-prebuilt:${sha}")
done

docker images --no-trunc --format '{{.Repository}}\t{{.Tag}}\t{{.ID}}' oss-hub-backend > "$work/images"
removed=()
while IFS="$(printf '\t')" read -r repo tag image_id; do
  [ "$repo" = 'oss-hub-backend' ] || continue
  [ -n "$tag" ] && [ "$tag" != '<none>' ] || continue
  kept "$tag" "$image_id" && continue
  docker image rm "${repo}:${tag}" >/dev/null
  removed+=("$tag")
done < "$work/images"

for ref in "${prebuilt_rm[@]}"; do
  docker image rm "$ref" >/dev/null
done

if [ "$prune_cache" = true ]; then
  docker buildx prune --all --force --max-used-space "$cache_cap"
fi
bash "$script_dir/prune-deploy-backups.sh" "$backup_dir" "$retain"
bash "$script_dir/prune-deploy-backups.sh" "$backup_dir/objects" "$retain" --objects

rm -f -- "${consumed[@]}"
printf 'CLEANUP_DONE consumed=%s removed=%s kept=%s\n' "${#consumed[@]}" "${removed[*]:-}" "${keep_tags[*]}"
