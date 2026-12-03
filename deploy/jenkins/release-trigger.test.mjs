import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  mkdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../..');
const jenkinsfile = readFileSync(join(root, 'Jenkinsfile'), 'utf8');
const cleanupJenkinsfile = readFileSync(
  join(root, 'Jenkinsfile.cleanup'),
  'utf8',
);

function sandbox(t) {
  const dir = mkdtempSync(join(tmpdir(), 'release-trigger-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'bin'));
  return dir;
}

function run(dir, script, args, env = {}) {
  return spawnSync('bash', [join(here, script), ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
      ...env,
    },
  });
}

// fake curl: each call answers with the next line of $FIXTURE/latest (a tag or "fail")
function fakeCurl(dir, answers) {
  writeFileSync(join(dir, 'latest'), `${answers.join('\n')}\n`);
  writeFileSync(
    join(dir, 'bin/curl'),
    `#!/usr/bin/env bash
set -euo pipefail
count_file="${dir}/curl-count"
n=$(( $(cat "$count_file" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "$count_file"
answer="$(sed -n "\${n}p" "${dir}/latest")"
[ -n "$answer" ] || answer="$(tail -n 1 "${dir}/latest")"
[ "$answer" != fail ] || exit 22
out=""
while [ $# -gt 0 ]; do [ "$1" = --output ] && out="$2"; shift; done
printf '{"tag_name":"%s","draft":false,"prerelease":false}' "$answer" > "$out"
`,
    { mode: 0o755 },
  );
  return () => Number(readFileSync(join(dir, 'curl-count'), 'utf8'));
}

const fast = {
  OSS_HUB_LATEST_INTERVAL_SECONDS: '0',
  OSS_HUB_LATEST_BUDGET_SECONDS: '3',
};

test('latest lookup without an expected tag returns the live tag on every run', (t) => {
  const dir = sandbox(t);
  fakeCurl(dir, ['v1.0.0', 'v1.1.0']);
  const first = run(dir, 'resolve-latest-release.sh', [], fast);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.stdout, 'v1.0.0');
  const second = run(dir, 'resolve-latest-release.sh', [], fast);
  assert.equal(second.stdout, 'v1.1.0');
});

test('release webhook retries until releases/latest reaches the payload tag', (t) => {
  const dir = sandbox(t);
  const calls = fakeCurl(dir, ['v1.0.0', 'fail', 'v1.1.0']);
  const r = run(dir, 'resolve-latest-release.sh', ['v1.1.0'], fast);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'v1.1.0');
  assert.equal(calls(), 3);
});

test('release webhook older than releases/latest is a stale event', (t) => {
  const dir = sandbox(t);
  fakeCurl(dir, ['v1.10.0']);
  const r = run(dir, 'resolve-latest-release.sh', ['v1.9.3'], fast);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'stale v1.10.0');
});

test('release webhook fails when releases/latest never reaches the payload tag within budget', (t) => {
  const dir = sandbox(t);
  fakeCurl(dir, ['v1.0.0']);
  const r = run(dir, 'resolve-latest-release.sh', ['v1.1.0'], {
    OSS_HUB_LATEST_INTERVAL_SECONDS: '1',
    OSS_HUB_LATEST_BUDGET_SECONDS: '2',
  });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /did not reach v1\.1\.0/);
});

test('release webhook rejects a malformed payload tag', (t) => {
  const dir = sandbox(t);
  fakeCurl(dir, ['v1.0.0']);
  const r = run(dir, 'resolve-latest-release.sh', ['v1.0'], fast);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /FAIL_CLOSED/);
});

function prebuildRepo(t) {
  const dir = sandbox(t);
  const origin = join(dir, 'origin');
  const controller = join(dir, 'controller');
  const git = (cwd, ...args) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  mkdirSync(join(origin, 'apps/backend'), { recursive: true });
  writeFileSync(join(origin, 'apps/backend/Dockerfile'), 'FROM scratch\n');
  git(origin, 'init', '--quiet', '--initial-branch=main');
  git(
    origin,
    '-c',
    'user.email=t@example.test',
    '-c',
    'user.name=t',
    'add',
    '.',
  );
  git(
    origin,
    '-c',
    'user.email=t@example.test',
    '-c',
    'user.name=t',
    'commit',
    '--quiet',
    '-m',
    'init',
  );
  git(dir, 'clone', '--quiet', origin, controller);
  mkdirSync(join(dir, 'runtime'));
  writeFileSync(
    join(dir, 'bin/docker'),
    `#!/usr/bin/env bash
echo "$*" >> "${dir}/docker.log"
case "$1" in
  build) [ -e "${dir}/fail-build" ] && exit 1; exit 0 ;;
  image) [ "$2" = inspect ] || exit 0; [ -e "${dir}/no-image" ] && exit 1; echo '["sha256:layer"]'; exit 0 ;;
  images) exit 0 ;;
  buildx) exit 0 ;;
esac
`,
    { mode: 0o755 },
  );
  const sha = git(origin, 'rev-parse', 'HEAD');
  return { dir, controller, sha, runtime: join(dir, 'runtime') };
}

test('prebuild marker is written only after a successful build, so a failed build retries the same SHA', (t) => {
  const f = prebuildRepo(t);
  const env = { OSS_HUB_RUNTIME_DIR: f.runtime };
  writeFileSync(join(f.dir, 'fail-build'), '');
  const failed = run(f.dir, 'prebuild-main.sh', [f.controller], env);
  assert.notEqual(failed.status, 0);
  assert.equal(existsSync(join(f.runtime, 'prebuilt-main-sha')), false);
  assert.equal(existsSync(join(f.runtime, 'prebuilt-image')), false);

  rmSync(join(f.dir, 'fail-build'));
  const built = run(f.dir, 'prebuild-main.sh', [f.controller], env);
  assert.equal(built.status, 0, built.stderr);
  assert.equal(
    readFileSync(join(f.runtime, 'prebuilt-main-sha'), 'utf8'),
    f.sha,
  );
  assert.match(
    readFileSync(join(f.runtime, 'prebuilt-image'), 'utf8'),
    new RegExp(`^${f.sha} [0-9a-f]{64}$`),
  );

  const again = run(f.dir, 'prebuild-main.sh', [f.controller], env);
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /PREBUILT_CURRENT/);
  const builds = readFileSync(join(f.dir, 'docker.log'), 'utf8')
    .split('\n')
    .filter((l) => l.startsWith('build '));
  assert.equal(builds.length, 2);
  const prunes = readFileSync(join(f.dir, 'docker.log'), 'utf8')
    .split('\n')
    .filter((l) => l.startsWith('buildx prune'));
  assert.deepEqual(prunes, [
    'buildx prune --all --force --filter type!=exec.cachemount',
  ]);

  writeFileSync(join(f.dir, 'no-image'), '');
  const missing = run(f.dir, 'prebuild-main.sh', [f.controller], env);
  assert.notEqual(missing.status, 0);
  assert.doesNotMatch(missing.stdout, /PREBUILT_CURRENT/);
  const rebuilt = readFileSync(join(f.dir, 'docker.log'), 'utf8')
    .split('\n')
    .filter((l) => l.startsWith('build '));
  assert.equal(rebuilt.length, 3);
});

function stageBody(name) {
  const start = jenkinsfile.indexOf(`stage('${name}')`);
  assert.ok(start >= 0, name);
  const next = jenkinsfile.indexOf("\n    stage('", start + 1);
  return jenkinsfile.slice(start, next < 0 ? undefined : next);
}

test('Jenkinsfile has no timer, release cache or throttle', () => {
  assert.doesNotMatch(jenkinsfile, /cron\(/);
  assert.doesNotMatch(
    jenkinsfile,
    /latest\.json|cache_dir|RELEASE_FRESHNESS|preflight-alert/,
  );
  assert.match(jenkinsfile, /resolve-latest-release\.sh" "\$EXPECTED_TAG"/);
});

test('webhook filter accepts only published releases and main pushes', () => {
  assert.match(
    jenkinsfile,
    /regexpFilterExpression: '\^\(release none published\|push refs\/heads\/main none\)\$'/,
  );
  assert.match(jenkinsfile, /key: 'X-GitHub-Delivery'/);
  assert.match(
    jenkinsfile,
    /key: 'WEBHOOK_RELEASE_TAG', value: '\$\.release\.tag_name'/,
  );
});

test('backup stage creates the private backup root before writing', () => {
  const body = stageBody('실행 중 PostgreSQL과 managed storage 백업');
  const create = body.indexOf('install -d -m 0700 "$BACKUP_DIR"');
  assert.ok(create >= 0);
  assert.ok(create < body.indexOf('mktemp'));
});

test('controller seed declares the same parameters and triggers as the Jenkinsfiles', () => {
  // JCasC rewrites each job on every controller start, so a trigger that only
  // the Jenkinsfile declares disappears until the next build.
  const casc = readFileSync(
    join(root, 'deploy/jenkins-controller/casc/jenkins.yaml'),
    'utf8',
  );
  const trigger = jenkinsfile.match(/GenericTrigger\((.*)\)\n/)[1];
  const variables = [
    ...trigger.matchAll(
      /\[key: '([^']+)', value: '([^']+)', defaultValue: '([^']*)'\]/g,
    ),
  ];
  assert.equal(variables.length, 3);
  for (const [, key, value, fallback] of variables) {
    assert.ok(
      casc.includes(
        `genericVariable { key('${key}'); value('${value}'); defaultValue('${fallback}') }`,
      ),
      key,
    );
  }
  const headers = [
    ...trigger.matchAll(/\[key: '([^']+)', regexpFilter: '([^']*)'\]/g),
  ];
  assert.equal(headers.length, 2);
  for (const [, key, filter] of headers) {
    assert.ok(
      casc.includes(
        `genericHeaderVariable { key('${key}'); regexpFilter('${filter}') }`,
      ),
      key,
    );
  }
  assert.equal(
    casc.match(/genericVariable \{/g).length +
      casc.match(/genericHeaderVariable \{/g).length,
    variables.length + headers.length,
  );
  for (const name of [
    'regexpFilterText',
    'regexpFilterExpression',
    'tokenCredentialId',
    'causeString',
  ]) {
    const value = trigger.match(new RegExp(`${name}: '([^']*)'`))[1];
    assert.ok(casc.includes(`${name}('${value}')`), name);
  }
  const flags = [...trigger.matchAll(/(\w+): (true|false)/g)];
  assert.equal(flags.length, 3);
  for (const [, name, value] of flags) {
    assert.ok(casc.includes(`${name}(${value})`), name);
  }
  const [, param, fallback, description] = jenkinsfile.match(
    /booleanParam\(name: '([^']+)', defaultValue: (true|false), description: '([^']*)'\)/,
  );
  assert.ok(
    casc.includes(`booleanParam('${param}', ${fallback}, '${description}')`),
  );
  const edgeWatch = readFileSync(join(root, 'Jenkinsfile.edge-watch'), 'utf8');
  const [, spec] = edgeWatch.match(/cron\('([^']+)'\)/);
  assert.ok(casc.includes(`cron { spec('${spec}') }`));
  assert.doesNotMatch(cleanupJenkinsfile, /triggers \{/);
  assert.ok(casc.includes('disableConcurrentBuilds { abortPrevious(false) }'));
  for (const [name, file, source] of [
    ['oss-hub-release-cd', 'Jenkinsfile', jenkinsfile],
    ['oss-hub-cleanup', 'Jenkinsfile.cleanup', cleanupJenkinsfile],
    ['oss-hub-edge-watch', 'Jenkinsfile.edge-watch', edgeWatch],
  ]) {
    assert.match(source, /disableConcurrentBuilds\(\)/, name);
    const [, keep] = source.match(
      /buildDiscarder\(logRotator\(numToKeepStr: '(\d+)'\)\)/,
    );
    assert.ok(casc.includes(`'${name}': ['${file}', '${keep}']`), name);
  }
});

test('classification defaults to VERIFY and MANUAL needs a user cause and a Boolean false', () => {
  assert.match(
    jenkinsfile,
    /booleanParam\(name: 'VERIFY_ONLY', defaultValue: true/,
  );
  const body = stageBody('실행 분류');
  assert.match(
    body,
    /def soleCause = currentBuild\.getBuildCauses\(\)\.size\(\) == 1/,
  );
  assert.match(
    body,
    /def webhook = soleCause && currentBuild\.getBuildCauses\('org\.jenkinsci\.plugins\.gwt\.GenericCause'\)\.size\(\) == 1/,
  );
  assert.match(
    body,
    /def user = soleCause && currentBuild\.getBuildCauses\('hudson\.model\.Cause\$UserIdCause'\)\.size\(\) == 1/,
  );
  assert.match(
    body,
    /user && verifyOnly instanceof Boolean && verifyOnly == false/,
  );
  assert.match(body, /webhook && webhookEvent == 'release none published'/);
  assert.match(
    body,
    /webhook && webhookEvent == 'push refs\/heads\/main none'/,
  );
  assert.match(body, /\} else \{\n\s+env\.DEPLOY_EVENT = 'VERIFY'/);
  assert.match(body, /LEGACY_TIMER_IGNORED/);
  assert.match(body, /UNCLASSIFIED_VERIFY/);
  assert.doesNotMatch(
    jenkinsfile,
    /VERIFY_ONLY\s*==\s*'false'|VERIFY_ONLY\s*!=\s*'true'|'false'\s*==\s*params/,
  );
  assert.match(body, /env\.DEPLOY_NOOP = 'true'/);
});

test('VERIFY never deploys, prebuilds or schedules cleanup', () => {
  const state = stageBody('credential 없는 실행 상태 판단');
  assert.match(
    state,
    /if \(fields\[0\] == 'noop' \|\| env\.DEPLOY_EVENT == 'VERIFY'\) \{\n\s+return/,
  );
  assert.ok(
    state.indexOf("env.DEPLOY_NOOP = 'false'") >
      state.indexOf("env.DEPLOY_EVENT == 'VERIFY'"),
  );
  assert.match(
    stageBody('main 이미지 미리 빌드'),
    /env\.DEPLOY_NOOP == 'true' && env\.DEPLOY_EVENT != 'VERIFY' && env\.RELEASE_STALE != 'true' && env\.RELEASE_BACKOFF != 'true'/,
  );
  assert.match(
    stageBody('실행 분류'),
    /if \(env\.DEPLOY_EVENT != 'VERIFY'\) \{\n\s+scheduleCleanupIfPending\(\)/,
  );
  assert.match(
    stageBody('latest Release 검증 및 exact SHA 해석'),
    /env\.DEPLOY_EVENT != 'PREBUILD'/,
  );
});

test('backoff applies only to webhook releases and stale events never deploy', () => {
  const state = stageBody('credential 없는 실행 상태 판단');
  assert.match(
    state,
    /if \(env\.DEPLOY_EVENT == 'RELEASE'\) \{\n\s+def backoff/,
  );
  assert.match(state, /currentBuild\.result = 'UNSTABLE'/);
  assert.match(state, /env\.RELEASE_STALE != 'true'/);
  assert.match(
    stageBody('latest Release 검증 및 exact SHA 해석'),
    /stale-event/,
  );
});

test('release path no longer prunes; cleanup is recorded before it is scheduled', () => {
  assert.doesNotMatch(
    jenkinsfile,
    /buildx prune|prune-deploy-backups|docker image rm "\$\{repo\}/,
  );
  const schedule = stageBody('배포 후 정리 예약');
  assert.ok(
    schedule.indexOf('mv "$record.tmp" "$record"') <
      schedule.indexOf('scheduleCleanup()'),
  );
  assert.ok(
    jenkinsfile.indexOf("stage('배포 후 정리 예약')") >
      jenkinsfile.indexOf("stage('활성화와 실패 복구')"),
  );
  assert.match(jenkinsfile, /build\(job: 'oss-hub-cleanup', wait: false\)/);
  assert.match(
    jenkinsfile,
    /catch \(err\) \{\n\s+echo "CLEANUP_SCHEDULE_FAILED/,
  );
});

test('release and cleanup jobs share the waiting host lock', () => {
  assert.match(jenkinsfile, /options \{[^}]*lock\('oss-hub-host'\)/);
  assert.match(cleanupJenkinsfile, /options \{[^}]*lock\('oss-hub-host'\)/);
  assert.match(
    cleanupJenkinsfile,
    /bash deploy\/jenkins\/cleanup-retention\.sh/,
  );
  assert.doesNotMatch(cleanupJenkinsfile, /triggers/);
});

test('edge-watch is a daily alert job outside the deploy lock', () => {
  const watch = readFileSync(
    new URL('../../Jenkinsfile.edge-watch', import.meta.url),
    'utf8',
  );
  assert.match(watch, /cron\('H 6 \* \* \*'\)/);
  assert.match(watch, /bash deploy\/edge\/edge-watch\.sh/);
  assert.match(watch, /emailext\(/);
  assert.doesNotMatch(watch, /lock\(|activate-release|docker /);
});
