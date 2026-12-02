node('oss-hub-production') {
  withCredentials([
    file(credentialsId: 'oss-hub-production-env', variable: 'DOTENV'),
    file(credentialsId: 'oss-hub-collection-app-private-key', variable: 'COLLECTION'),
    file(credentialsId: 'oss-hub-operations-app-private-key', variable: 'OPERATIONS'),
    usernamePassword(credentialsId: 'oss-hub-r2-s3-credentials', usernameVariable: 'R2_USER', passwordVariable: 'R2_PASS'),
    string(credentialsId: 'oss-hub-release-webhook-token', variable: 'WEBHOOK')
  ]) {
    sh '''#!/usr/bin/env bash
set -euo pipefail
report() {
  local label=$1 hash bytes
  hash=$(sha256sum "$2"); bytes=$(wc -c < "$2")
  printf 'CREDENTIAL %s %s %s\\n' "$label" "${hash%% *}" "$bytes"
}
report env "$DOTENV"
report collection "$COLLECTION"
report operations "$OPERATIONS"
report_text() {
  local hash bytes
  hash=$(printf '%s' "$2" | sha256sum); bytes=$(printf '%s' "$2" | wc -c)
  printf 'CREDENTIAL %s %s %s\\n' "$1" "${hash%% *}" "$bytes"
}
report_text r2_username "$R2_USER"
report_text r2_password "$R2_PASS"
report_text webhook "$WEBHOOK"
'''
  }
  emailext(subject: 'Controller email-ext fixture', body: 'Delivery fixture', to: '$DEFAULT_RECIPIENTS')
  mail(subject: 'Controller mailer fixture', body: 'Delivery fixture', to: 'fixture-recipient@example.invalid')
}
