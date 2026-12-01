#!/usr/bin/env bash
# Contract tests for cleanup-retention.sh with a fake docker CLI.
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
subject="$script_dir/cleanup-retention.sh"
failures=0

setup() {
  work="$(mktemp -d)"
  mkdir -p "$work/bin" "$work/runtime/cleanup/pending.d" "$work/backups/objects"
  : > "$work/images"
  : > "$work/containers"
  : > "$work/docker.log"
  cat > "$work/bin/docker" <<EOF
#!/usr/bin/env bash
set -euo pipefail
state="$work"
echo "\$*" >> "\$state/docker.log"
case "\$1" in
  ps) cut -d' ' -f1 "\$state/containers" ;;
  inspect) grep "^\$4 " "\$state/containers" | cut -d' ' -f2 ;;
  images)
    [ -e "\$state/on-images" ] && bash "\$state/on-images"
    awk -F '\t' '\$1=="oss-hub-backend"' "\$state/images" ;;
  image)
    [ "\$2" = rm ] || exit 1
    [ -e "\$state/fail-rm" ] && exit 1
    repo="\${3%%:*}"; tag="\${3#*:}"
    awk -F '\t' -v r="\$repo" -v t="\$tag" '!(\$1==r && \$2==t)' "\$state/images" > "\$state/images.tmp"
    mv "\$state/images.tmp" "\$state/images" ;;
  buildx) ;;
  *) exit 1 ;;
esac
EOF
  chmod +x "$work/bin/docker"
}

teardown() { rm -rf "$work"; }

image() { printf 'oss-hub-backend\t%s\tsha256:%s\n' "$1" "$2" >> "$work/images"; }
pending() {
  printf '{"tag":"%s","sha":"%s","imageId":"sha256:%s","prevTag":"%s","prevSha":"p","prevImageId":"sha256:%s","userConsolidation":"ordinary","build":"%s"}\n' \
    "$2" "$3" "$4" "$5" "$6" "$1" > "$work/runtime/cleanup/pending.d/$1.json"
}
refute() { if "$@"; then return 1; fi; }
has_image() { grep -q "	$1	" "$work/images"; }
pending_count() { find "$work/runtime/cleanup/pending.d" -name '*.json' | wc -l | tr -d ' '; }

cleanup() {
  PATH="$work/bin:$PATH" OSS_HUB_RUNTIME_DIR="$work/runtime" BACKUP_DIR="$work/backups" \
    BACKUP_RETENTION_N=30 BUILD_CACHE_MAX_SPACE=5GB bash "$subject"
}

check() {
  local name=$1
  shift
  setup
  local rc
  set +e
  ( set -e; "$@" ) > "$work/out" 2>&1
  rc=$?
  set -e
  if [ "$rc" -eq 0 ]; then
    printf 'ok - %s\n' "$name"
  else
    printf 'not ok - %s\n' "$name"
    sed 's/^/# /' "$work/out"
    failures=$((failures + 1))
  fi
  teardown
}

no_pending_deletes_nothing() {
  image v1.0.0 aaa; image v1.1.0 bbb; image v0.9.0 ccc
  out="$(cleanup)"
  [ "$out" = CLEANUP_NOOP ]
  has_image v0.9.0
  has_image v1.0.0
  has_image v1.1.0
  refute grep -q 'image rm\|buildx' "$work/docker.log"
}

release_consumes_and_second_run_keeps_previous() {
  image v0.9.0 ccc; image v1.0.0 aaa; image v1.1.0 bbb
  printf 'c1 sha256:bbb\n' > "$work/containers"
  pending 101 v1.1.0 s11 bbb v1.0.0 aaa
  cleanup | grep -q 'CLEANUP_DONE consumed=1'
  refute has_image v0.9.0
  has_image v1.0.0
  has_image v1.1.0
  [ "$(pending_count)" = 0 ]
  grep -q 'buildx prune --all --force --max-used-space 5GB' "$work/docker.log"
  [ "$(cleanup)" = CLEANUP_NOOP ]
  has_image v1.0.0
  has_image v1.1.0
}

two_releases_keep_current_previous_and_protected() {
  image v0.8.0 ddd; image v0.9.0 ccc; image v1.0.0 aaa; image v1.1.0 bbb
  printf 'c1 sha256:bbb\n' > "$work/containers"
  mkdir -p "$work/runtime/protect.d"
  printf '{"images":["oss-hub-backend:v0.8.0"]}\n' > "$work/runtime/protect.d/edge-handoff-1.json"
  pending 101 v1.0.0 s10 aaa v0.9.0 ccc
  pending 102 v1.1.0 s11 bbb v1.0.0 aaa
  cleanup >/dev/null
  has_image v0.8.0
  has_image v0.9.0
  has_image v1.0.0
  has_image v1.1.0
  [ "$(pending_count)" = 0 ]
}

stale_pending_never_removes_running_image() {
  image v1.0.0 aaa; image v2.0.0 eee
  printf 'c1 sha256:eee\n' > "$work/containers"
  pending 90 v1.0.0 s10 aaa '' ''
  cleanup >/dev/null
  has_image v2.0.0
  has_image v1.0.0
}

failure_keeps_pending_and_rerun_succeeds() {
  image v0.9.0 ccc; image v1.1.0 bbb
  pending 101 v1.1.0 s11 bbb '' ''
  touch "$work/fail-rm"
  refute cleanup >/dev/null 2>&1
  [ "$(pending_count)" = 1 ]
  rm "$work/fail-rm"
  cleanup | grep -q CLEANUP_DONE
  refute has_image v0.9.0
  [ "$(pending_count)" = 0 ]
}

new_pending_during_run_is_preserved() {
  image v0.9.0 ccc; image v1.1.0 bbb
  pending 101 v1.1.0 s11 bbb '' ''
  printf 'printf %s > %q\nrm -f %q\n' '{"tag":"v1.2.0","sha":"s12","userConsolidation":"ordinary"}' \
    "$work/runtime/cleanup/pending.d/102.json" "$work/on-images" > "$work/on-images"
  cleanup >/dev/null
  [ ! -e "$work/runtime/cleanup/pending.d/101.json" ]
  [ -e "$work/runtime/cleanup/pending.d/102.json" ]
}

required_consolidation_skips_build_cache_prune() {
  image v1.1.0 bbb
  pending 101 v1.1.0 s11 bbb '' ''
  sed -i.bak 's/"ordinary"/"required"/' "$work/runtime/cleanup/pending.d/101.json"
  rm -f "$work/runtime/cleanup/pending.d/101.json.bak"
  cleanup >/dev/null
  refute grep -q buildx "$work/docker.log"
}

invalid_pending_fails_closed() {
  image v0.9.0 ccc
  printf '{"tag":""}\n' > "$work/runtime/cleanup/pending.d/1.json"
  refute cleanup >/dev/null 2>&1
  has_image v0.9.0
}

check 'no pending record deletes nothing (CLEANUP_NOOP)' no_pending_deletes_nothing
check 'release cleanup consumes the record and a second run keeps the previous image' release_consumes_and_second_run_keeps_previous
check 'two releases keep current, previous and protect.d images' two_releases_keep_current_previous_and_protected
check 'a stale record never removes the running image' stale_pending_never_removes_running_image
check 'a failed cleanup keeps its record and a rerun succeeds' failure_keeps_pending_and_rerun_succeeds
check 'a record created during the run is preserved' new_pending_during_run_is_preserved
check 'user consolidation required skips build cache prune' required_consolidation_skips_build_cache_prune
check 'an invalid record fails closed' invalid_pending_fails_closed

[ "$failures" -eq 0 ]
