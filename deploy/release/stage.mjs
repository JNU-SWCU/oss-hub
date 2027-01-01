import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const SOURCE = 'deploy/railway';
const WORKER_STAGE = '\nFROM backend AS worker\n';
const BASE_ARG = /^ARG BASE_IMAGE=.*$/m;

// Railway는 마지막 stage를 배포하므로 API용 Dockerfile에서는 worker stage를 뺀다.
export function backendDockerfile(source, service, image) {
  if (!/^ghcr\.io\/[a-z0-9._/-]+@sha256:[0-9a-f]{64}$/.test(image ?? ''))
    throw new Error('digest로 고정된 백엔드 이미지가 필요합니다');
  const parts = source.split(WORKER_STAGE);
  if (parts.length !== 2 || !BASE_ARG.test(source))
    throw new Error('deploy/railway/Dockerfile 구조가 바뀌었습니다');
  return (service === 'api' ? parts[0] : source).replace(
    BASE_ARG,
    `ARG BASE_IMAGE=${image}`,
  );
}

export function stageBackend(service, image, directory) {
  writeFileSync(
    join(directory, 'Dockerfile'),
    backendDockerfile(
      readFileSync(join(SOURCE, 'Dockerfile'), 'utf8'),
      service,
      image,
    ),
  );
  const files =
    service === 'worker' ? ['runtime.cjs', 'worker.sh'] : ['runtime.cjs'];
  for (const file of files)
    copyFileSync(join(SOURCE, file), join(directory, file));
}
