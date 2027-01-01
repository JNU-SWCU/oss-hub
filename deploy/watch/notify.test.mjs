import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { after, before, beforeEach, test } from 'node:test';

import { notify } from './notify.mjs';

// 실행 기록 API와 Slack 수신기를 함께 대신한다.
let server;
let base;
let runs;
let received;
let slackStatus;

before(async () => {
  server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.method === 'POST') {
      received.push(JSON.parse(body).text);
      res.writeHead(slackStatus).end();
      return;
    }
    res.end(JSON.stringify({ workflow_runs: runs }));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
beforeEach(() => {
  runs = [];
  received = [];
  slackStatus = 200;
});

// 점검을 한 번 실행하고 그 결과를 기록에 남긴다.
async function check(result, extra = {}) {
  const id = runs.length + 1;
  const outcome = await notify({
    GITHUB_API_URL: base,
    GITHUB_REPOSITORY: 'synthetic/repo',
    GITHUB_RUN_ID: String(id),
    GITHUB_TOKEN: 'synthetic',
    SLACK_WEBHOOK_URL: `${base}/secret-path`,
    RESULT: result,
    ...extra,
  }).catch((error) => error.message);
  runs.unshift({ id, conclusion: result });
  return outcome;
}

test('중단이 이어져도 한 번만 알리고 회복과 재발을 각각 한 번 알린다', async () => {
  const results = ['success', 'failure', 'failure', 'failure', 'success'];
  for (const result of [...results, 'success', 'failure']) await check(result);

  assert.equal(received.length, 3);
  assert.match(received[0], /접속 실패/);
  assert.match(received[1], /접속 회복/);
  assert.match(received[2], /접속 실패/);
});

test('첫 점검부터 실패하면 알린다', async () => {
  assert.equal(await check('failure'), 'NOTIFY=down');
});

test('취소된 실행은 직전 상태로 보지 않는다', async () => {
  await check('failure');
  runs.unshift({ id: 99, conclusion: 'cancelled' });
  assert.equal(await check('failure'), 'NOTIFY=unchanged');
});

test('Slack이 실패하면 webhook 주소 없이 오류를 남긴다', async () => {
  slackStatus = 500;
  const message = await check('failure');
  assert.equal(message, 'Slack 전송 실패 500');

  const closed = await check('success', {
    SLACK_WEBHOOK_URL: 'http://127.0.0.1:1/secret-path',
  });
  assert.equal(closed, 'Slack 전송 실패 연결 안 됨');
});

test('webhook이 없으면 보내지 않는다', async () => {
  assert.equal(await check('failure', { SLACK_WEBHOOK_URL: '' }), 'NOTIFY=off');
  assert.equal(received.length, 0);
});

test('알림 시험은 문구로 구분한다', async () => {
  await check('failure', { DRILL: 'true' });
  assert.match(received[0], /^\[알림 시험\]/);
});
