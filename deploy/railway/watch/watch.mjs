// 매시간 공개 화면과 API를 확인하고 중단과 회복을 Slack으로 한 번씩 알린다.
// Railway 전체가 멈추면 이 작업도 멈춘다. 그때는 일일 요약이 오지 않는다.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const PATHS = ['/', '/api/v1/health', '/api/v1/programs'];
const TEXT = {
  down: 'OSS Hub 접속 실패: 공개 화면이나 API가 응답하지 않습니다. Railway와 Vercel 상태를 확인하세요.',
  up: 'OSS Hub 접속 회복: 공개 화면과 API가 다시 응답합니다.',
  missed:
    'OSS Hub 접속 회복: 앞선 점검에서 접속에 실패했지만 알림을 보내지 못했습니다. 지금은 공개 화면과 API가 응답합니다.',
};

async function responds(url, attempts, delay) {
  for (let attempt = 1; ; attempt += 1) {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(20_000),
    }).catch(() => null);
    await response?.body?.cancel();
    if (response?.ok) return true;
    if (attempt === attempts) return false;
    await sleep(delay);
  }
}

export async function watch({
  site,
  webhook,
  state,
  attempts = 5,
  delay = 30_000,
}) {
  const results = await Promise.all(
    PATHS.map((path) => responds(site + path, attempts, delay)),
  );
  const down = results.includes(false);
  const previous = existsSync(state) ? readFileSync(state, 'utf8') : null;
  if (down && previous === 'sent') return 'still-down';
  if (!down && previous === null) return 'ok';
  const event = down ? 'down' : previous === 'sent' ? 'up' : 'missed';
  // 전송에 실패해도 중단 사실이 남아 다음 점검에서 다시 알린다.
  if (down) writeFileSync(state, 'unsent');
  const response = await fetch(webhook, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: TEXT[event] }),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  // 예외 문구에는 webhook 주소가 들어갈 수 있어 상태만 남긴다.
  if (!response?.ok)
    throw new Error(`Slack 전송 실패 ${response?.status ?? '연결 안 됨'}`);
  if (down) writeFileSync(state, 'sent');
  else rmSync(state);
  return event;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await watch({
    site: process.env.WATCH_SITE ?? 'https://jnu-oss-hub.com',
    webhook: process.env.SLACK_WEBHOOK_URL,
    state: '/state/down',
  });
  console.log(`WATCH=${result}`);
}
