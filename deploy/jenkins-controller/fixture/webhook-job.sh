#!/usr/bin/env bash
# Emit an isolated job with the real declarative admission logic and no deploy stages.
set -euo pipefail
source_file=${1:?Jenkinsfile path}
printf '<flow-definition><definition class="org.jenkinsci.plugins.workflow.cps.CpsFlowDefinition"><script><![CDATA[\n'
printf "pipeline {\n  agent { label 'oss-hub-production' }\n"
awk '/^  parameters \{/ {copy=1} /^  environment \{/ {copy=0} copy {print}' "$source_file"
printf '  stages {\n'
awk '/^    stage\(.*실행 분류/ {copy=1} /^    stage\(.*latest Release/ {copy=0} copy {print}' "$source_file"
cat <<'GROOVY'
  }
}
void scheduleCleanupIfPending() {
  echo 'FIXTURE_CLEANUP_CONSIDERED'
}
]]></script><sandbox>true</sandbox></definition></flow-definition>
GROOVY
