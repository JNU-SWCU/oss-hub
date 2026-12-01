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
consumed=()
while IFS= read -r -d '' entry; do
  consumed+=("$entry")
done < <(find "$pending_dir" -maxdepth 1 -type f -name '*.json' -print0 | LC_ALL=C sort -z)

if [ "${#consumed[@]}" -eq 0 ]; then
  printf 'CLEANUP_NOOP\n'
  exit 0
fi

keep_tags=()
keep_ids=()
release_shas=()
prune_cache=true
for entry in "${consumed[@]}"; do
  jq -e '(.tag | strings | length > 0) and (.sha | strings | length > 0) and (.userConsolidation | strings)' "$entry" >/dev/null \
    || { printf 'FAIL_CLOSED cleanup: invalid pending record %s\n' "$entry" >&2; exit 1; }
  while IFS= read -r value; do
    [ -n "$value" ] && keep_tags+=("$value")
  done < <(jq -r '.tag, (.prevTag // "")' "$entry")
  while IFS= read -r value; do
    [ -n "$value" ] && keep_ids+=("$value")
  done < <(jq -r '(.imageId // ""), (.prevImageId // "")' "$entry")
  release_shas+=("$(jq -r '.sha' "$entry")")
  [ "$(jq -r '.userConsolidation' "$entry")" = 'ordinary' ] || prune_cache=false
done

while IFS= read -r container; do
  [ -n "$container" ] && keep_ids+=("$(docker inspect -f '{{.Image}}' "$container")")
done < <(docker ps --all --quiet --filter label=com.docker.compose.project=oss-hub)

if [ -d "$protect_dir" ]; then
  while IFS= read -r -d '' protect; do
    jq -e '.images | arrays' "$protect" >/dev/null \
      || { printf 'FAIL_CLOSED cleanup: invalid protect record %s\n' "$protect" >&2; exit 1; }
    while IFS= read -r value; do
      case "$value" in
        sha256:*) keep_ids+=("$value") ;;
        oss-hub-backend:*) keep_tags+=("${value#oss-hub-backend:}") ;;
        '') ;;
        *) keep_tags+=("$value") ;;
      esac
    done < <(jq -r '.images[] | strings' "$protect")
  done < <(find "$protect_dir" -maxdepth 1 -type f -name '*.json' -print0)
fi

main_prebuilt="$(cut -d' ' -f1 "$runtime/prebuilt-image" 2>/dev/null || true)"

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

inventory="$(mktemp)"
trap 'rm -f "$inventory"' EXIT
docker images --no-trunc --format '{{.Repository}}\t{{.Tag}}\t{{.ID}}' oss-hub-backend > "$inventory"
removed=()
while IFS="$(printf '\t')" read -r repo tag image_id; do
  [ "$repo" = 'oss-hub-backend' ] || continue
  [ -n "$tag" ] && [ "$tag" != '<none>' ] || continue
  kept "$tag" "$image_id" && continue
  docker image rm "${repo}:${tag}" >/dev/null
  removed+=("$tag")
done < "$inventory"

for sha in "${release_shas[@]}"; do
  [ "$sha" = "$main_prebuilt" ] && continue
  docker image rm "oss-hub-prebuilt:${sha}" >/dev/null 2>&1 || true
done

if [ "$prune_cache" = true ]; then
  docker buildx prune --all --force --max-used-space "$cache_cap"
fi
bash "$script_dir/prune-deploy-backups.sh" "$backup_dir" "$retain"
bash "$script_dir/prune-deploy-backups.sh" "$backup_dir/objects" "$retain" --objects

rm -f -- "${consumed[@]}"
printf 'CLEANUP_DONE consumed=%s removed=%s kept=%s\n' "${#consumed[@]}" "${removed[*]:-}" "${keep_tags[*]}"
