// 직전 점검 결과와 달라졌을 때만 Slack으로 한 번 알린다. 상태는 GitHub 실행 기록에만 남는다.
// 중단이 확인되면 이 작업과 별개로 실행 자체가 실패하므로, Slack이 멈춰도 GitHub 메일이 남는다.
import { pathToFileURL } from 'node:url';

const TEXT = {
  down: 'OSS Hub 접속 실패: 공개 화면이나 API가 응답하지 않습니다. Railway와 Vercel 상태를 확인하세요.',
  up: 'OSS Hub 접속 회복: 공개 화면과 API가 다시 응답합니다.',
};

export function transition(previous, current) {
  if (current === 'failure') return previous === 'failure' ? null : 'down';
  if (current === 'success') return previous === 'failure' ? 'up' : null;
  throw new Error(`알 수 없는 점검 결과: ${current}`);
}

// 취소된 실행은 서비스 상태를 말해 주지 않으므로 건너뛴다.
export async function previousResult({ api, repository, runId, token }) {
  const url = `${api}/repos/${repository}/actions/workflows/service-check.yml/runs?branch=main&status=completed&per_page=20`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`실행 기록 조회 실패 ${response.status}`);
  const { workflow_runs: runs } = await response.json();
  return runs.find(
    (run) =>
      String(run.id) !== String(runId) &&
      ['success', 'failure'].includes(run.conclusion),
  )?.conclusion;
}

export async function notify(env) {
  if (!env.SLACK_WEBHOOK_URL) return 'NOTIFY=off';
  const previous = await previousResult({
    api: env.GITHUB_API_URL,
    repository: env.GITHUB_REPOSITORY,
    runId: env.GITHUB_RUN_ID,
    token: env.GITHUB_TOKEN,
  });
  const event = transition(previous, env.RESULT);
  if (!event) return 'NOTIFY=unchanged';
  const drill = env.DRILL === 'true' ? '[알림 시험] ' : '';
  const response = await fetch(env.SLACK_WEBHOOK_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: drill + TEXT[event] }),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  // 예외 문구에는 webhook 주소가 들어갈 수 있어 상태만 남긴다.
  if (!response?.ok) {
    throw new Error(`Slack 전송 실패 ${response?.status ?? '연결 안 됨'}`);
  }
  return `NOTIFY=${event}`;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(await notify(process.env));
}
