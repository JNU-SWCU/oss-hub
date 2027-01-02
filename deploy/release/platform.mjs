import { execFileSync } from 'node:child_process';
import { SERVICES, SHA } from './scope.mjs';

export const RAILWAY = {
  project: '13ba4db8-6938-41f6-992a-68a7e2cd1163',
  environment: '86f32f8f-d47d-4c25-8cf2-e0b0243ba0ee',
  services: {
    api: 'origin-sg',
    worker: 'mail-worker',
    edge: 'health-edge',
    backup: 'r2-backup',
    watch: 'service-watch',
  },
};
const FINISHED = new Set(['FAILED', 'CRASHED', 'REMOVED', 'SKIPPED']);

export function command(file, args, options = {}) {
  return execFileSync(file, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    maxBuffer: 32 * 1024 * 1024,
    timeout: 60_000,
    ...options,
  }).trim();
}

export const github = (endpoint, ...args) =>
  JSON.parse(command('gh', ['api', endpoint, ...args]));

export function railwayDeployments(service) {
  return JSON.parse(
    command('railway', [
      'deployment',
      'list',
      '--project',
      RAILWAY.project,
      '--environment',
      RAILWAY.environment,
      '--service',
      RAILWAY.services[service],
      '--json',
    ]),
  );
}

// 진행 중인 배포가 있으면 무엇이 활성인지 단정할 수 없다.
export function activeRailwayDeployment(deployments) {
  for (const { id, status } of deployments) {
    if (status === 'SUCCESS') return id;
    if (!FINISHED.has(status))
      throw new Error(`진행 중인 Railway 배포가 있습니다: ${id} ${status}`);
  }
  return null;
}

export async function vercel(path) {
  const url = new URL(path, 'https://api.vercel.com');
  url.searchParams.set('teamId', process.env.VERCEL_ORG_ID);
  const response = await fetch(url, {
    headers: { authorization: `Bearer ${process.env.VERCEL_TOKEN}` },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok)
    throw new Error(`Vercel 조회에 실패했습니다: HTTP ${response.status}`);
  return response.json();
}

export async function readActive() {
  const active = {};
  for (const service of Object.keys(RAILWAY.services))
    active[service] = activeRailwayDeployment(railwayDeployments(service));
  const project = await vercel(`/v9/projects/${process.env.VERCEL_PROJECT_ID}`);
  active.frontend = project.targets?.production?.id ?? null;
  return active;
}

export function latestRecord(deployments, statusesOf) {
  for (const deployment of deployments) {
    if (statusesOf(deployment.id)[0]?.state !== 'success') continue;
    const payload =
      typeof deployment.payload === 'string'
        ? JSON.parse(deployment.payload)
        : deployment.payload;
    if (!SHA.test(deployment.sha) || !payload?.platformId)
      throw new Error(`배포 기록이 손상됐습니다: ${deployment.id}`);
    return { sha: deployment.sha, platformId: payload.platformId };
  }
  return null;
}

export function readRecords(repository) {
  return Object.fromEntries(
    Object.keys(SERVICES).map((service) => [
      service,
      latestRecord(
        github(
          `repos/${repository}/deployments?environment=production-${service}&per_page=100`,
        ),
        (id) => github(`repos/${repository}/deployments/${id}/statuses`),
      ),
    ]),
  );
}

// 플랫폼이 성공한 뒤에만 남긴다. 기록이 빠지면 다음 실행이 활성 배포와의 불일치로 멈춘다.
export function writeRecord(repository, service, sha, platformId) {
  const input = (body) => ({
    input: JSON.stringify(body),
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const created = JSON.parse(
    command(
      'gh',
      ['api', `repos/${repository}/deployments`, '--input', '-'],
      input({
        ref: sha,
        environment: `production-${service}`,
        auto_merge: false,
        required_contexts: [],
        production_environment: true,
        payload: { platformId },
      }),
    ),
  );
  command(
    'gh',
    [
      'api',
      `repos/${repository}/deployments/${created.id}/statuses`,
      '--input',
      '-',
    ],
    input({ state: 'success', auto_inactive: false }),
  );
}
