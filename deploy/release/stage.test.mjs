import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { backendDockerfile, stageBackend } from './stage.mjs';

const image = `ghcr.io/synthetic/backend@sha256:${'a'.repeat(64)}`;

for (const [service, files, last] of [
  [
    'api',
    ['Dockerfile', 'runtime.cjs'],
    'CMD ["node", "--require", "./runtime.cjs", "dist/src/main.js"]',
  ],
  [
    'worker',
    ['Dockerfile', 'runtime.cjs', 'worker.sh'],
    'ENTRYPOINT ["/usr/local/bin/railway-worker"]',
  ],
]) {
  test(`${service} 배포 묶음은 필요한 파일과 고정된 이미지만 담는다`, () => {
    const directory = mkdtempSync(join(tmpdir(), 'stage-'));
    try {
      stageBackend(service, image, directory);
      assert.deepEqual(readdirSync(directory).sort(), files);
      const dockerfile = readFileSync(join(directory, 'Dockerfile'), 'utf8');
      assert.match(dockerfile, new RegExp(`^ARG BASE_IMAGE=${image}$`, 'm'));
      assert.equal(dockerfile.trim().split('\n').at(-1), last);
    } finally {
      rmSync(directory, { recursive: true });
    }
  });
}

test('태그로만 지정한 이미지와 바뀐 Dockerfile 구조는 거부한다', () => {
  const source = readFileSync('deploy/railway/Dockerfile', 'utf8');
  for (const value of [undefined, 'ghcr.io/synthetic/backend:latest'])
    assert.throws(() => backendDockerfile(source, 'api', value), /digest/);
  assert.throws(
    () => backendDockerfile('FROM scratch\n', 'api', image),
    /구조/,
  );
});
