import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';

import { watch } from './watch.mjs';

// 공개 서비스와 Slack 수신기를 함께 대신한다.
const directory = mkdtempSync(join(tmpdir(), 'watch-'));
const state = join(directory, 'down');
let server;
let base;
let failures;
let received;
let slackStatus;

before(async () => {
  server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.method === 'POST') {
      received.push(JSON.parse(body));
      res.writeHead(slackStatus).end();
      return;
    }
    const broken = req.url === '/api/v1/programs' && failures > 0;
    if (broken) failures -= 1;
    res.writeHead(broken ? 502 : 200).end();
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.close();
  rmSync(directory, { recursive: true });
});
beforeEach(() => {
  rmSync(state, { force: true });
  failures = 0;
  received = [];
  slackStatus = 200;
});

const check = (down, webhook = `${base}/secret-path`) => {
  failures = down ? Infinity : 0;
  return watch({ site: base, webhook, state, attempts: 2, delay: 1 }).catch(
    (error) => error.message,
  );
};

test('중단이 이어져도 한 번만 알리고 회복과 재발을 각각 한 번 알린다', async () => {
  const results = [];
  for (const down of [false, true, true, false, false, true])
    results.push(await check(down));

  assert.deepEqual(results, ['ok', 'down', 'still-down', 'up', 'ok', 'down']);
  assert.equal(received.length, 3);
  assert.deepEqual(
    received.map(({ text }) => text),
    ['*OSS Hub 접속 실패*', '*OSS Hub 접속 회복*', '*OSS Hub 접속 실패*'],
  );
  const [failed, recovered] = received.map(({ attachments }) =>
    JSON.stringify(attachments[0].blocks),
  );
  assert.match(failed, /programs\|프로그램 목록 API>\*  응답 코드 502/);
  assert.doesNotMatch(failed, /홈 화면/);
  // 회복 알림은 처음 실패한 시각을 그대로 보여 준다.
  const since = /처음 실패\*\\n([^"]+)/;
  assert.equal(since.exec(recovered)[1], since.exec(failed)[1]);
});

test('한 번 실패했다가 바로 응답하면 알리지 않는다', async () => {
  failures = 1;
  const options = { site: base, webhook: base, state, attempts: 2, delay: 1 };
  assert.equal(await watch(options), 'ok');
  assert.equal(received.length, 0);
});

test('Slack 전송에 실패하면 주소를 남기지 않고 다음 점검에서 다시 보낸다', async () => {
  slackStatus = 500;
  assert.equal(await check(true), 'Slack 전송 실패 500');
  assert.equal(
    await check(true, 'http://127.0.0.1:1/secret-path'),
    'Slack 전송 실패 연결 안 됨',
  );
  slackStatus = 200;
  assert.equal(await check(true), 'down');

  slackStatus = 500;
  assert.equal(await check(false), 'Slack 전송 실패 500');
  slackStatus = 200;
  assert.equal(await check(false), 'up');
});

test('중단 알림을 보내지 못한 채 회복되면 중단이 있었음을 알린다', async () => {
  slackStatus = 500;
  await check(true);
  assert.equal(await check(false), 'Slack 전송 실패 500');
  slackStatus = 200;
  received = [];
  assert.equal(await check(false), 'missed');
  assert.match(JSON.stringify(received[0]), /앞선 점검에서 접속에 실패/);
  assert.equal(await check(false), 'ok');
});
