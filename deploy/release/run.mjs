#!/usr/bin/env node

import { appendFileSync, cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { stageBackend } from './stage.mjs';
import {
  RAILWAY,
  activeRailwayDeployment,
  command,
  github,
  railwayDeployments,
  readActive,
  readRecords,
  vercel,
  writeRecord,
} from './platform.mjs';
import {
  SERVICES,
  SHA,
  assertReleaseIdentity,
  assertRequiredJobs,
  selectReleaseScope,
} from './scope.mjs';

const {
  GITHUB_REPOSITORY: repository,
  GITHUB_SHA: eventSha,
  RELEASE_TAG: tag,
} = process.env;
const git = (...args) => command('git', args);

// 운영 자격 없이 실행한다.
function verify() {
  git('fetch', '--quiet', '--no-tags', 'origin', `refs/tags/${tag}`);
  const tagSha = git('rev-parse', 'FETCH_HEAD^{commit}');
  const sha = assertReleaseIdentity({
    tag,
    eventSha,
    tagSha,
    headSha: git('rev-parse', 'HEAD'),
  });
  git('fetch', '--quiet', '--no-tags', 'origin', 'main');
  git('merge-base', '--is-ancestor', sha, 'FETCH_HEAD');
  const { workflow_runs: runs } = github(
    `repos/${repository}/actions/workflows/ci.yml/runs?event=push&branch=main&head_sha=${sha}`,
  );
  if (!runs.length) throw new Error(`main 검사 기록이 없습니다: ${sha}`);
  assertRequiredJobs(
    github(`repos/${repository}/actions/runs/${runs[0].id}/jobs?per_page=100`)
      .jobs,
  );
  return sha;
}

async function plan(sha) {
  const latest = github(`repos/${repository}/releases/latest`);
  if (latest.tag_name !== tag)
    throw new Error(`최신 정식 릴리스가 아닙니다: ${latest.tag_name}`);
  const active = await readActive();
  // 실패했을 때 되돌릴 배포를 로그에서 찾을 수 있게 남긴다.
  console.log(`RELEASE_PREVIOUS ${JSON.stringify(active)}`);
  return selectReleaseScope({
    targetSha: sha,
    records: readRecords(repository),
    active,
    initialize: process.env.PRODUCTION_INITIAL_TAG === tag,
    git: {
      isAncestor: (from, to) => {
        try {
          git('merge-base', '--is-ancestor', from, to);
          return true;
        } catch (error) {
          if (error.status === 1) return false;
          throw error;
        }
      },
      changedPaths: (from, to) =>
        git('diff', '--no-renames', '--name-only', '-z', from, to)
          .split('\0')
          .filter(Boolean),
    },
  });
}

async function deployRailway(service, sha) {
  const directory = mkdtempSync(join(tmpdir(), `release-${service}-`));
  try {
    if (service === 'api' || service === 'worker')
      stageBackend(service, tag, directory);
    else
      cpSync(
        `deploy/railway/${service === 'edge' ? 'health-edge' : service}`,
        directory,
        { recursive: true },
      );
    const output = command(
      'railway',
      [
        'up',
        directory,
        '--path-as-root',
        '--project',
        RAILWAY.project,
        '--environment',
        RAILWAY.environment,
        '--service',
        RAILWAY.services[service],
        '--message',
        `${tag} ${sha}`,
        '--detach',
        '--json',
      ],
      { timeout: 300_000 },
    );
    const { deploymentId } = JSON.parse(output.split('\n').at(-1));
    if (!deploymentId) throw new Error('Railway 배포 ID를 받지 못했습니다');
    // 이후 단계가 실패해도 어떤 배포를 요청했는지 로그에 남긴다.
    console.log(`RELEASE_REQUESTED service=${service} id=${deploymentId}`);
    for (let attempt = 0; attempt < 120; attempt += 1) {
      const status = railwayDeployments(service).find(
        ({ id }) => id === deploymentId,
      )?.status;
      if (status === 'SUCCESS') return deploymentId;
      if (['FAILED', 'CRASHED', 'REMOVED', 'SKIPPED'].includes(status))
        throw new Error(`Railway 배포 실패: ${service} ${status}`);
      await sleep(10_000);
    }
    throw new Error(`Railway 배포 시간 초과: ${service} ${deploymentId}`);
  } finally {
    rmSync(directory, { recursive: true });
  }
}

async function deployFrontend() {
  const url = command(
    'npx',
    [
      '--yes',
      'vercel@58',
      'deploy',
      '--prod',
      '--yes',
      '--token',
      process.env.VERCEL_TOKEN,
    ],
    { timeout: 1_200_000 },
  )
    .split('\n')
    .at(-1);
  const { id, readyState } = await vercel(
    `/v13/deployments/${new URL(url).hostname}`,
  );
  if (readyState !== 'READY')
    throw new Error(`Vercel 배포가 준비되지 않았습니다: ${readyState}`);
  const project = await vercel(`/v9/projects/${process.env.VERCEL_PROJECT_ID}`);
  if (project.targets?.production?.id !== id)
    throw new Error(`Vercel 운영 배포가 바뀌지 않았습니다: ${id}`);
  return id;
}

async function checkApi() {
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const response = await fetch('https://jnu-oss-hub.com/api/v1/health', {
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null);
    if (response?.ok && (await response.json()).version === tag) return;
    await sleep(5_000);
  }
  throw new Error(`운영 API 버전이 ${tag}로 바뀌지 않았습니다`);
}

const [action, service, recordSha] = process.argv.slice(2);
if (action === 'verify') {
  const sha = verify();
  appendFileSync(process.env.GITHUB_OUTPUT, `sha=${sha}\n`);
} else if (action === 'plan') {
  const { deploy, migrations } = await plan(process.env.RELEASE_SHA);
  // 직전 백업과 DB 변경 단계가 연결되기 전까지 스키마 변경 릴리스는 배포하지 않는다.
  if (migrations) throw new Error('DB 변경이 포함된 릴리스입니다');
  const lines = Object.entries(deploy).map(([name, on]) => `${name}=${on}`);
  appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`);
  console.log(`RELEASE_SCOPE ${lines.join(' ')}`);
} else if (action === 'deploy' && Object.hasOwn(SERVICES, service)) {
  const sha = process.env.RELEASE_SHA;
  const platformId =
    service === 'frontend'
      ? await deployFrontend()
      : await deployRailway(service, sha);
  if (service === 'api') await checkApi();
  writeRecord(repository, service, sha, platformId);
  console.log(`RELEASE_DEPLOY service=${service} sha=${sha} id=${platformId}`);
} else if (
  action === 'record' &&
  Object.hasOwn(SERVICES, service) &&
  SHA.test(recordSha)
) {
  // 되돌리거나 설정을 바꿔 활성 배포가 달라졌을 때 사람이 확인한 커밋으로 기록을 맞춘다.
  const platformId =
    service === 'frontend'
      ? (await readActive()).frontend
      : activeRailwayDeployment(railwayDeployments(service));
  if (!platformId) throw new Error(`활성 배포가 없습니다: ${service}`);
  writeRecord(repository, service, recordSha, platformId);
  console.log(`RELEASE_RECORD service=${service} id=${platformId}`);
} else {
  throw new Error(
    '사용법: run.mjs verify | plan | deploy <service> | record <service> <sha>',
  );
}
