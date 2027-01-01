import { copyFileSync, cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const SOURCES = [
  'apps/backend',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  '.dockerignore',
];
const WORKER_STAGE = '\nFROM backend AS worker\n';
const BASE = /^ARG BASE_IMAGE=.*\nFROM \$\{BASE_IMAGE\} AS backend$/m;
const VERSION = /^ARG APP_VERSION=dev$/m;

// Railway는 마지막 stage를 배포하므로 API용 Dockerfile에서는 worker stage를 뺀다.
export function backendDockerfile(app, railway, service, tag) {
  const [backend, worker, ...rest] = railway.split(WORKER_STAGE);
  if (!worker || rest.length || !BASE.test(backend) || !VERSION.test(app))
    throw new Error('백엔드 Dockerfile 구조가 바뀌었습니다');
  const stages = service === 'api' ? backend : railway;
  return [
    app.replace(VERSION, `ARG APP_VERSION=${tag}`),
    stages.replace(BASE, 'FROM runtime AS backend'),
  ].join('\n');
}

export function stageBackend(service, tag, directory) {
  for (const path of SOURCES)
    cpSync(path, join(directory, path), { recursive: true });
  for (const file of ['runtime.cjs', 'worker.sh'])
    copyFileSync(join('deploy/railway', file), join(directory, file));
  writeFileSync(
    join(directory, 'Dockerfile'),
    backendDockerfile(
      readFileSync('apps/backend/Dockerfile', 'utf8'),
      readFileSync('deploy/railway/Dockerfile', 'utf8'),
      service,
      tag,
    ),
  );
}
