import assert from 'node:assert/strict';
import test from 'node:test';
import { activeRailwayDeployment, latestRecord } from './platform.mjs';

const sha = '1'.repeat(40);

test('실패하거나 제거된 배포는 건너뛰고 활성 배포를 찾는다', () => {
  assert.equal(
    activeRailwayDeployment([
      { id: 'c', status: 'FAILED' },
      { id: 'b', status: 'SUCCESS' },
      { id: 'a', status: 'REMOVED' },
    ]),
    'b',
  );
  assert.equal(activeRailwayDeployment([]), null);
});

test('진행 중이거나 모르는 상태가 앞에 있으면 중단한다', () => {
  for (const status of ['BUILDING', 'DEPLOYING', 'QUEUED', 'UNKNOWN'])
    assert.throws(
      () =>
        activeRailwayDeployment([
          { id: 'b', status },
          { id: 'a', status: 'SUCCESS' },
        ]),
      /진행 중/,
    );
});

test('마지막 상태가 성공인 가장 최근 기록만 기준이 된다', () => {
  const states = {
    3: [],
    2: [{ state: 'failure' }],
    1: [{ state: 'success' }],
  };
  const row = (id, platformId) => ({ id, sha, payload: { platformId } });
  assert.deepEqual(
    latestRecord([row(3, 'c'), row(2, 'b'), row(1, 'a')], (id) => states[id]),
    { sha, platformId: 'a' },
  );
  assert.equal(
    latestRecord([], () => []),
    null,
  );
});

test('문자열 payload를 읽고 손상된 성공 기록은 거부한다', () => {
  const ok = () => [{ state: 'success' }];
  assert.deepEqual(
    latestRecord([{ id: 1, sha, payload: '{"platformId":"a"}' }], ok),
    { sha, platformId: 'a' },
  );
  assert.throws(() => latestRecord([{ id: 1, sha, payload: {} }], ok), /손상/);
  assert.throws(
    () => latestRecord([{ id: 1, sha: 'x', payload: { platformId: 'a' } }], ok),
    /손상/,
  );
});
