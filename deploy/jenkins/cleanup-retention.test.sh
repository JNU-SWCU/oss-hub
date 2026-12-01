#!/usr/bin/env bash
# Contract tests for cleanup-retention.sh with a fake docker CLI.
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
subject="$script_dir/cleanup-retention.sh"
failures=0

setup() {
  work="$(mktemp -d)"
  mkdir -p "$work/bin" "$work/runtime/cleanup/pending.d" "$work/backups/objects" "$work/uc"
  chmod 700 "$work/uc"
  : > "$work/images"
  printf 'c1 sha256:bbb backend\n' > "$work/containers"
  : > "$work/docker.log"
  cat > "$work/bin/docker" <<EOF
#!/usr/bin/env bash
set -euo pipefail
state="$work"
echo "\$*" >> "\$state/docker.log"
case "\$1" in
  ps)
    [ -e "\$state/fail-ps" ] && exit 1
    case "\$*" in
      *service=backend*) awk '\$3=="backend"{print \$1}' "\$state/containers" ;;
      *) cut -d' ' -f1 "\$state/containers" ;;
    esac ;;
  inspect) grep "^\$4 " "\$state/containers" | cut -d' ' -f2 ;;
  network) [ "\$2" = inspect ] && printf 'fixture-app-network\n' ;;
  images)
    [ -e "\$state/on-images" ] && bash "\$state/on-images"
    case "\${!#}" in oss-hub-prebuilt:*) [ -e "\$state/fail-prebuilt" ] && exit 1 ;; esac
    repo="\${!#}"; repo="\${repo%%:*}"
    awk -F '\t' -v r="\$repo" '\$1==r' "\$state/images" ;;
  image)
    [ "\$2" = rm ] || exit 1
    [ -e "\$state/fail-rm" ] && exit 1
    repo="\${3%%:*}"; tag="\${3#*:}"
    awk -F '\t' -v r="\$repo" -v t="\$tag" '\$1==r && \$2==t {f=1} END {exit !f}' "\$state/images"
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
    BACKUP_RETENTION_N=30 BUILD_CACHE_MAX_SPACE=5GB \
    UC_STATE_ROOT="$work/uc" UC_ISOLATED_HOST=1 UC_REHEARSAL_RECEIPT="$work/rehearsal.json" \
    bash "$subject"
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
  printf 'c1 sha256:bbb backend\n' > "$work/containers"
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
  image v0.7.0 ddd; image v0.8.0 ddd; image v0.9.0 ccc; image v1.0.0 aaa; image v1.1.0 bbb
  printf 'c1 sha256:bbb backend\n' > "$work/containers"
  mkdir -p "$work/snapshot/nginx"
  printf 'fixture nginx\n' > "$work/snapshot/nginx/nginx.conf"
  printf '{"tag":"v0.8.0","imageId":"sha256:ddd","sha":"previous-sha","generation":"previous-generation"}\n' > "$work/previous.json"
  printf 'fixture keys\n' > "$work/keys.json"
  record=$(PATH="$work/bin:$PATH" OSS_HUB_RUNTIME_DIR="$work/runtime" \
    PREVIOUS_STATE="$work/previous.json" PREVIOUS_KEY_IDENTITY="$work/keys.json" RELEASE_SHA=candidate-sha \
    SECRETS_DIR="$work/secrets" CANDIDATE_COMPOSE="$work/candidate/compose.yml" \
    bash "$script_dir/../edge/edge-handoff.sh" --protect "$work/snapshot" '')
  jq -e --arg compose "$work/candidate/compose.yml" '.images == ["oss-hub-backend:v0.8.0", "sha256:ddd"] and .appNetworkId == "fixture-app-network" and .candidateCompose == $compose' "$record" >/dev/null
  pending 101 v1.0.0 s10 aaa v0.9.0 ccc
  pending 102 v1.1.0 s11 bbb v1.0.0 aaa
  cleanup >/dev/null
  has_image v0.8.0
  has_image v0.7.0
  has_image v0.9.0
  has_image v1.0.0
  has_image v1.1.0
  [ "$(pending_count)" = 0 ]
}

stale_pending_without_live_record_deletes_nothing() {
  image v0.9.0 ccc; image v1.0.0 aaa; image v2.0.0 eee; image v1.9.0 ggg
  printf 'c1 sha256:eee backend\n' > "$work/containers"
  pending 90 v1.0.0 s10 aaa v0.9.0 ccc
  refute cleanup >/dev/null 2>&1
  has_image v2.0.0
  has_image v1.9.0
  has_image v0.9.0
  [ "$(pending_count)" = 1 ]
  refute grep -q 'image rm\|buildx' "$work/docker.log"
}

failed_prebuilt_inventory_deletes_nothing() {
  image v0.9.0 ccc; image v1.1.0 bbb
  pending 101 v1.1.0 s11 bbb '' ''
  touch "$work/fail-prebuilt"
  refute cleanup >/dev/null 2>&1
  has_image v0.9.0
  [ "$(pending_count)" = 1 ]
  refute grep -q 'image rm\|buildx' "$work/docker.log"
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

unresolved_migration_deletes_nothing() {
  image v0.9.0 ccc; image v1.1.0 bbb
  pending 101 v1.1.0 s11 bbb '' ''
  mkdir -p "$work/uc/run-1"
  printf '{"phase":"MIGRATING"}\n' > "$work/uc/run-1/receipt.json"
  ln -s "$work/uc/run-1" "$work/uc/active"
  refute cleanup >/dev/null 2>&1
  has_image v0.9.0
  [ "$(pending_count)" = 1 ]
  refute grep -q 'image rm\|buildx' "$work/docker.log"
}

staged_rehearsal_images_are_kept() {
  image v0.9.0 ccc; image v1.2.0 fff; image v1.1.0 bbb
  pending 101 v1.1.0 s11 bbb '' ''
  printf '{"candidateImageId":"sha256:fff","previousImageId":"sha256:ccc"}\n' > "$work/rehearsal.json"
  cleanup >/dev/null
  has_image v1.2.0
  has_image v0.9.0
}

failed_container_inventory_deletes_nothing() {
  image v0.9.0 ccc; image v1.1.0 bbb
  pending 101 v1.1.0 s11 bbb '' ''
  touch "$work/fail-ps"
  refute cleanup >/dev/null 2>&1
  has_image v0.9.0
  [ "$(pending_count)" = 1 ]
}

invalid_protect_record_deletes_nothing() {
  image v0.9.0 ccc; image v1.1.0 bbb
  pending 101 v1.1.0 s11 bbb '' ''
  mkdir -p "$work/runtime/protect.d"
  printf 'not json' > "$work/runtime/protect.d/x.json"
  refute cleanup >/dev/null 2>&1
  has_image v0.9.0
  [ "$(pending_count)" = 1 ]
}

two_live_backends_delete_nothing() {
  image v0.9.0 ccc; image v1.1.0 bbb; image v1.0.0 aaa
  printf 'c1 sha256:bbb backend\nc2 sha256:aaa backend\n' > "$work/containers"
  pending 101 v1.1.0 s11 bbb '' ''
  refute cleanup >/dev/null 2>&1
  has_image v0.9.0
  [ "$(pending_count)" = 1 ]
}

shared_sha_prebuilt_is_removed_once() {
  image v1.1.0 bbb
  printf 'oss-hub-prebuilt\ts11\tsha256:ppp\n' >> "$work/images"
  pending 101 v1.1.0 s11 bbb '' ''
  pending 102 v1.1.0 s11 bbb '' ''
  cleanup | grep -q CLEANUP_DONE
  [ "$(grep -c 'image rm oss-hub-prebuilt:s11' "$work/docker.log")" = 1 ]
  [ "$(pending_count)" = 0 ]
}

check 'two live backends delete nothing' two_live_backends_delete_nothing
check 'a prebuilt tag shared by two records is removed once' shared_sha_prebuilt_is_removed_once
check 'a failed container inventory deletes nothing' failed_container_inventory_deletes_nothing
check 'an invalid protect record deletes nothing' invalid_protect_record_deletes_nothing
check 'an unresolved user consolidation migration deletes nothing and keeps records' unresolved_migration_deletes_nothing
check 'the staged rehearsal candidate and previous images are kept' staged_rehearsal_images_are_kept
check 'no pending record deletes nothing (CLEANUP_NOOP)' no_pending_deletes_nothing
check 'release cleanup consumes the record and a second run keeps the previous image' release_consumes_and_second_run_keeps_previous
check 'two releases keep current, previous and protect.d images' two_releases_keep_current_previous_and_protected
check 'a stale record without the live release record deletes nothing' stale_pending_without_live_record_deletes_nothing
check 'a failed prebuilt inventory deletes nothing' failed_prebuilt_inventory_deletes_nothing
check 'a failed cleanup keeps its record and a rerun succeeds' failure_keeps_pending_and_rerun_succeeds
check 'a record created during the run is preserved' new_pending_during_run_is_preserved
check 'user consolidation required skips build cache prune' required_consolidation_skips_build_cache_prune
check 'an invalid record fails closed' invalid_pending_fails_closed

[ "$failures" -eq 0 ]
