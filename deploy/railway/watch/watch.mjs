// 매시간 공개 화면과 API를 확인하고 중단과 회복을 Slack으로 한 번씩 알린다.
// Railway 전체가 멈추면 이 작업도 멈춘다. 그때는 일일 요약이 오지 않는다.
import {
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const PLACES = {
  '/': '홈 화면',
  '/api/v1/health': 'API 상태',
  '/api/v1/programs': '프로그램 목록 API',
};
const CONSOLE = [
  `<https://railway.com/project/${process.env.RAILWAY_PROJECT_ID ?? ''}|Railway 프로젝트>`,
  '<https://vercel.com/dashboard|Vercel 대시보드>',
].join(' · ');

const clock = (time) =>
  new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(time));

// 첫 줄은 알림 미리보기에도 보이므로 결과를 먼저 쓴다. 색 막대로 중단과 회복을 구분한다.
function message(event, { site, failures, since, now }) {
  const down = event === 'down';
  const body = down
    ? failures
        .map(
          ({ path, reason }) => `*<${site}${path}|${PLACES[path]}>*  ${reason}`,
        )
        .join('\n')
    : `<${site}|공개 화면>과 API가 다시 응답합니다.` +
      (event === 'missed'
        ? '\n앞선 점검에서 접속에 실패했지만 그때 알림을 보내지 못했습니다.'
        : '');
  const fields = [`*처음 실패*\n${clock(since)}`];
  if (!down) fields.push(`*회복 확인*\n${clock(now)}`);
  return {
    text: `*OSS Hub 접속 ${down ? '실패' : '회복'}*`,
    unfurl_links: false,
    attachments: [
      {
        color: down ? '#D92D20' : '#079455',
        blocks: [
          { type: 'section', text: { type: 'mrkdwn', text: body } },
          {
            type: 'section',
            fields: fields.map((text) => ({ type: 'mrkdwn', text })),
          },
          ...(down
            ? [
                {
                  type: 'context',
                  elements: [{ type: 'mrkdwn', text: CONSOLE }],
                },
              ]
            : []),
        ],
      },
    ],
  };
}

// 응답하면 null, 아니면 이유를 돌려준다.
async function failure(url, attempts, delay) {
  for (let attempt = 1; ; attempt += 1) {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(20_000),
    }).catch(() => null);
    await response?.body?.cancel();
    if (response?.ok) return null;
    if (attempt === attempts)
      return response ? `응답 코드 ${response.status}` : '응답 없음';
    await sleep(delay);
  }
}

// 쓰다가 멈춰도 읽을 수 없는 파일이 남지 않게 통째로 바꾼다.
function save(state, value) {
  writeFileSync(`${state}.next`, JSON.stringify(value));
  renameSync(`${state}.next`, state);
}

export async function watch({
  site,
  webhook,
  state,
  attempts = 5,
  delay = 30_000,
}) {
  const now = Date.now();
  const results = await Promise.all(
    Object.keys(PLACES).map(async (path) => ({
      path,
      reason: await failure(site + path, attempts, delay),
    })),
  );
  const failures = results.filter(({ reason }) => reason);
  const down = failures.length > 0;
  const [previous, since = now] = existsSync(state)
    ? JSON.parse(readFileSync(state, 'utf8'))
    : [null];
  if (down && previous === 'sent') return 'still-down';
  if (!down && previous === null) return 'ok';
  const event = down ? 'down' : previous === 'sent' ? 'up' : 'missed';
  // 전송에 실패해도 중단 사실이 남아 다음 점검에서 다시 알린다.
  if (down) save(state, ['unsent', since]);
  const response = await fetch(webhook, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(message(event, { site, failures, since, now })),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  // 예외 문구에는 webhook 주소가 들어갈 수 있어 상태만 남긴다.
  if (!response?.ok)
    throw new Error(`Slack 전송 실패 ${response?.status ?? '연결 안 됨'}`);
  if (down) save(state, ['sent', since]);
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
