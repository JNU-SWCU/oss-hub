import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SERVICES,
  assertReleaseIdentity,
  assertRequiredJobs,
  selectReleaseScope,
} from './scope.mjs';

const oldSha = '1'.repeat(40);
const targetSha = '2'.repeat(40);
const newerSha = '3'.repeat(40);
const order = [oldSha, targetSha, newerSha];
const names = Object.keys(SERVICES);
const each = (value) =>
  Object.fromEntries(names.map((name) => [name, value(name)]));

function select(
  paths,
  { records = {}, active = {}, git = {}, initialize } = {},
) {
  return selectReleaseScope({
    targetSha,
    records: {
      ...each((name) => ({ sha: oldSha, platformId: `${name}-1` })),
      ...records,
    },
    active: { ...each((name) => `${name}-1`), ...active },
    initialize,
    git: {
      isAncestor: (from, to) => order.indexOf(from) <= order.indexOf(to),
      changedPaths: () => paths,
      ...git,
    },
  });
}
const selected = (result) => names.filter((name) => result.deploy[name]);

for (const [path, expected] of [
  ['apps/backend/src/main.ts', ['api', 'worker']],
  ['.dockerignore', ['api', 'worker']],
  ['deploy/railway/runtime.cjs', ['api', 'worker']],
  ['deploy/railway/Dockerfile', ['api', 'worker']],
  ['deploy/railway/worker.sh', ['worker']],
  ['deploy/release/stage.mjs', ['api', 'worker']],
  ['deploy/railway/health-edge/edge.test.sh', []],
  ['deploy/railway/health-edge/nginx.conf', ['edge']],
  ['deploy/railway/backup/backup.py', ['backup']],
  ['deploy/railway/watch/watch.mjs', ['watch']],
  ['deploy/railway/watch/watch.test.mjs', []],
  ['apps/frontend/src/app/page.tsx', ['frontend']],
  ['pnpm-lock.yaml', ['api', 'worker', 'frontend']],
  ['package.json', ['api', 'worker', 'frontend']],
  ['docs/onboarding.md', []],
  ['deploy/railway/rehearse-failover.sh', []],
  ['apps/frontend-legacy/page.tsx', []],
  ['nested/package.json', []],
]) {
  test(`배포 범위: ${path}`, () => {
    const result = select([path]);
    assert.deepEqual(selected(result), expected);
    assert.equal(result.migrations, false);
  });
}

test('마이그레이션 변경은 따로 표시한다', () => {
  const result = select([
    'apps/backend/prisma/migrations/20270102000000_x/migration.sql',
  ]);
  assert.equal(result.migrations, true);
  assert.deepEqual(selected(result), ['api', 'worker']);
});

test('일부만 성공한 릴리스를 다시 실행하면 끝난 서비스는 제외한다', () => {
  const result = select(['apps/backend/src/main.ts'], {
    records: { api: { sha: targetSha, platformId: 'api-2' } },
    active: { api: 'api-2' },
  });
  assert.deepEqual(selected(result), ['worker']);
});

test('기준이 없거나 활성 배포와 다르면 중단한다', () => {
  assert.throws(
    () => select([], { records: { edge: null } }),
    /기준이 없습니다/,
  );
  assert.throws(
    () => select([], { active: { worker: 'worker-9' } }),
    /활성 배포가 다릅니다: worker/,
  );
  assert.throws(
    () => select([], { active: { worker: null } }),
    /활성 배포가 다릅니다: worker/,
  );
});

test('승인된 첫 배포는 기준이 없는 서비스만 추가하고 다시 실행하면 제외한다', () => {
  const missing = { edge: null, backup: null, watch: null, frontend: null };
  const first = select(['apps/backend/src/main.ts'], {
    records: missing,
    initialize: true,
  });
  assert.deepEqual(selected(first), names);

  const retry = select(['apps/backend/src/main.ts'], {
    records: {
      ...missing,
      ...Object.fromEntries(
        ['api', 'worker', 'edge'].map((name) => [
          name,
          { sha: targetSha, platformId: `${name}-2` },
        ]),
      ),
    },
    active: { api: 'api-2', worker: 'worker-2', edge: 'edge-2' },
    initialize: true,
  });
  assert.deepEqual(selected(retry), ['backup', 'watch', 'frontend']);
});

test('승인된 첫 배포도 API 기준, 활성 배포, 기존 기록은 확인한다', () => {
  for (const [change, error] of [
    [{ records: { api: null } }, /기준이 없습니다: api/],
    [
      { records: { edge: null }, active: { edge: null } },
      /기준이 없습니다: edge/,
    ],
    [{ active: { worker: 'worker-9' } }, /활성 배포가 다릅니다: worker/],
    [
      { records: { worker: { sha: newerSha, platformId: 'worker-1' } } },
      /오래됐거나/,
    ],
  ])
    assert.throws(() => select([], { ...change, initialize: true }), error);
});

test('오래된 릴리스와 이력 비교 실패는 중단한다', () => {
  assert.throws(
    () =>
      select([], { records: { api: { sha: newerSha, platformId: 'api-1' } } }),
    /오래됐거나/,
  );
  const fail = () => {
    throw new Error('missing object');
  };
  assert.throws(() => select([], { git: { isAncestor: fail } }), /missing/);
  assert.throws(() => select([], { git: { changedPaths: fail } }), /missing/);
});

test('발행 이벤트, 태그, HEAD가 모두 같은 커밋이어야 한다', () => {
  const same = {
    tag: 'v1.2.3',
    eventSha: targetSha,
    tagSha: targetSha,
    headSha: targetSha,
  };
  assert.equal(assertReleaseIdentity(same), targetSha);
  for (const change of [
    { eventSha: oldSha },
    { tagSha: oldSha },
    { headSha: oldSha },
    { eventSha: undefined },
    { tag: 'v1.2' },
    { tag: 'v1.2.3-rc.1' },
  ])
    assert.throws(() => assertReleaseIdentity({ ...same, ...change }));
});

test('ci와 verify가 모두 성공해야 한다', () => {
  const ok = [
    { name: 'ci', conclusion: 'success' },
    { name: 'verify', conclusion: 'success' },
  ];
  assertRequiredJobs(ok);
  assert.throws(() => assertRequiredJobs(ok.slice(0, 1)), /verify/);
  for (const conclusion of ['failure', 'skipped', 'cancelled', null])
    assert.throws(
      () => assertRequiredJobs([ok[0], { name: 'verify', conclusion }]),
      /verify/,
    );
});
